import type { FitAddon } from "@xterm/addon-fit"
import type { ISearchResultChangeEvent, SearchAddon } from "@xterm/addon-search"
import type { IBufferRange, Terminal } from "@xterm/xterm"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import { bumpDetectedPortPaneEpoch, clearDetectedPortsForTerminal } from "../../services/detected-ports"
import type { captureTerminalCommands } from "../../services/terminal-command-capture"
import { formatErrorDetails } from "../../services/diagnostics"
import {
  clearTerminalTabState, type TerminalOutputRange, terminalReceipt, type TerminalOperation, removePtySession,
  observeTerminalCommand, ownsTerminalInput, type TerminalLaunch, type TerminalTabRuntimeState, resizePtySession, setTerminalPaneActiveCommand, setTerminalPaneTitle,
  quoteDirectoryForShell, setTerminalTabState, terminalProfileIconName, type PtySessionInfo, type TerminalProfileInfo,
} from "../../services/pty"
import type { StreamHandle } from "../../services/host-transport"
import { AppLog } from "../../utils/log"
import { resolveTerminalTheme } from "../../services/theme"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { t } from "../../utils/i18n"
import type { TerminalCommandBlock } from "../../utils/terminal-shell-integration"
import {
  DEFAULT_TERMINAL_FONT_SIZE, sharedTerminalFontSize, setSharedTerminalFontSize, type TerminalPaneProps,
} from "./model"
import { createTerminalInput } from "./input"
import { createTerminalSearch } from "./search"

export function createLaunchInput(options: Parameters<typeof createTerminalInput>[0]) {
  let pendingDirectory = ""
  const input = createTerminalInput({
    ...options,
    running: () => !pendingDirectory && options.running(),
  })
  return {
    enqueueInput: input.enqueueInput,
    resetInput: input.resetInput,
    flushPendingInput: input.flushPendingInput,
    beginLaunch(directory?: string) {
      pendingDirectory = directory?.trim() ?? ""
    },
    prepareDirectory(icon?: TerminalProfileInfo["icon"]) {
      if (pendingDirectory) {
        input.prependInput(`${quoteDirectoryForShell(pendingDirectory, icon)}\r`)
        pendingDirectory = ""
      }
      input.flushPendingInput()
    },
  }
}

export function createPaneState(
  props: TerminalPaneProps,
  retrySession: () => Promise<TerminalLaunch | undefined>,
) {
  const primary = props.paneIndex === 0
  const pane: {
    capture?: ReturnType<typeof captureTerminalCommands>
    root?: HTMLElement
    viewportHost?: HTMLDivElement
    searchInputRef?: HTMLInputElement
    renameInputRef?: HTMLInputElement
    terminal?: Terminal
    fitAddon?: FitAddon
    searchAddon?: SearchAddon
  } = {}
  const [blocks, setBlocks] = createSignal<readonly TerminalCommandBlock[]>([])
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const clearPorts = () => clearDetectedPortsForTerminal(props.tabID, props.paneIndex)
  const clearTab = () => {
    setTerminalPaneActiveCommand(props.tabID, props.paneIndex, undefined)
    if (primary) clearTerminalTabState(props.tabID)
  }
  let outputStream: StreamHandle | undefined
  let startController: AbortController | undefined
  let resizeTimer: ReturnType<typeof setTimeout> | undefined
  let pendingResizePromise: Promise<void> | undefined
  let copyFeedbackTimer: ReturnType<typeof setTimeout> | undefined
  let sessionGeneration = 0
  let disposed = false
  let pendingBinding: string | undefined = primary ? props.existingPtyID : undefined
  let renameGeneration = 0
  let resizeGeneration = 0
  const [operationFailure, setOperationFailure] = createSignal<{ operation: TerminalOperation; error: unknown }>()
  function publishReceipt(receipt: Awaited<ReturnType<typeof terminalReceipt>>) {
    if (disposed) return
    if (receipt.status === "failed") setOperationFailure(receipt)
    else if (operationFailure()?.operation === receipt.operation) setOperationFailure(undefined)
  }
  let activeSessionRef: TerminalLaunch | undefined

  const [profiles, setProfiles] = createSignal<TerminalProfileInfo[]>([])
  const [selectedProfileID, setSelectedProfileID] = createSignal(props.initialProfileID ?? "")
  const [customTitle, setCustomTitle] = createSignal(primary ? (props.initialTitle?.trim() ?? "") : "")
  const [renaming, setRenaming] = createSignal(false)
  const [renameDraft, setRenameDraft] = createSignal("")
  const [session, setSession] = createSignal<PtySessionInfo | null>(null)
  const [status, setStatus] = createSignal<"idle" | TerminalTabRuntimeState["status"]>("idle")
  const [outputRange, setOutputRange] = createSignal<TerminalOutputRange>()
  const truncationNotice = () => {
    const range = outputRange()
    return range?.truncated ? t("terminal.truncated", range) : ""
  }
  const exportOutput = (text: string) => text && truncationNotice() ? [truncationNotice(), text].join("\n") : text
  const [exitCode, setExitCode] = createSignal<number | null>(null)
  const [errorDetails, setErrorDetails] = createSignal<string>("")
  const [errorKey, setErrorKey] = createSignal("")
  const errorSummary = () => (errorKey() ? t(errorKey()) : "")
  const { enqueueInput, beginLaunch, prepareDirectory, flushPendingInput, resetInput } = createLaunchInput({
    activeSession: () => activeSessionRef,
    disposed: () => disposed,
    running: () => status() === "running",
    accepting: () => status() === "starting" || status() === "running",
    beforeWrite: () => flushPendingResize(),
    onError(error) {
      setErrorKey("terminal.stream_error")
      setErrorDetails(formatErrorDetails(error))
    },
  })
  function captureFocusOwner() {
    const generation = sessionGeneration
    const original = document.activeElement
    // Only claim focus restoration when focus already belonged to this terminal
    // (its viewport, search bar, or toolbar). A transient document.body focus
    // while another overlay/picker is closing must never redirect input to the shell.
    const originOwned = Boolean(
      original && ((pane.root?.contains(original) ?? false) || props.toolbar.contains(original)),
    )
    return () => {
      if (!originOwned) return false
      const focus = document.activeElement
      return (
        !disposed &&
        generation === sessionGeneration &&
        props.active() &&
        props.focused &&
        !!pane.root?.isConnected &&
        (focus === document.body || pane.root.contains(focus) || props.toolbar.contains(focus)) &&
        (focus === original || focus === document.body || pane.viewportHost?.contains(focus) === true)
      )
    }
  }

  function restoreTerminalFocus(
    owns = captureFocusOwner(),
    options?: { explicit?: boolean; target?: "auto" | "terminal" },
  ) {
    if (options?.explicit) {
      if (disposed || !props.active() || !props.focused || !pane.root?.isConnected || renaming()) return
    } else if (!owns() || renaming()) {
      return
    }
    if (options?.target !== "terminal" && search.searchOpen()) {
      const input = pane.searchInputRef
      if (input?.isConnected && !input.disabled) input.focus({ preventScroll: true })
      return
    }
    pane.terminal?.focus()
  }

  let searchOwnedSelection = false

  const { setSearchResults: publishSearchResults, ...search } = createTerminalSearch({
    viewport: () => pane.viewportHost,
    addon: () => pane.searchAddon,
    input: () => pane.searchInputRef,
    captureFocusOwner,
    restoreTerminalFocus,
    onSearchJump: (run) => {
      run()
      handleSelectionChange(true)
    },
    onClearSearchSelection: () => {
      if (!searchOwnedSelection) return
      searchOwnedSelection = false
      if (pane.terminal?.hasSelection()) pane.terminal.clearSelection()
    },
  })
  const [hasSelection, setHasSelection] = createSignal(false)
  const [scrolledUp, setScrolledUp] = createSignal(false)

  function setSearchResults(event: ISearchResultChangeEvent) {
    // The add-on also clears and reselects the match on its own after a resize.
    handleSelectionChange(search.searchOpen() && event.resultIndex >= 0)
    publishSearchResults(event)
  }

  function handleSelectionChange(fromSearch = false) {
    const selected = Boolean(pane.terminal?.hasSelection())
    searchOwnedSelection = fromSearch && selected
    setHasSelection(selected)
  }

  function adjustTerminalFontSize(delta: number) {
    setSharedTerminalFontSize(sharedTerminalFontSize() + delta)
  }

  function resetTerminalFontSize() {
    setSharedTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE)
  }

  function runCommandInTerminal(command: string) {
    const owns = captureFocusOwner()
    const submit = (target?: TerminalLaunch) => {
      if (disposed || status() !== "running" || !ownsTerminalInput(target, activeSessionRef, sessionGeneration)) return
      pane.capture?.onCommand(command)
      enqueueInput(`${command}\r`)
      restoreTerminalFocus(owns)
    }
    if (status() === "running") submit(activeSessionRef)
    else if (status() !== "starting" && status() !== "disconnected" && status() !== "missing") {
      void retrySession().then(submit)
    }
  }

  createEffect(() => {
    const size = sharedTerminalFontSize()
    if (!pane.terminal) return
    if (pane.terminal.options.fontSize !== size) {
      pane.terminal.options.fontSize = size
      fitScheduler.schedule()
    }
  })

  const [copiedSelection, setCopiedSelection] = createSignal(false)

  let lastCommandBlockID: string | undefined
  createEffect(() => {
    const latest = status() === "running" ? blocks()[0] : undefined
    if (latest && latest.id !== lastCommandBlockID) {
      lastCommandBlockID = latest.id
      bumpDetectedPortPaneEpoch(props.tabID, props.paneIndex)
    }
    observeTerminalCommand(props.tabID, props.paneIndex, status(), latest)
  })
  onCleanup(() => setTerminalPaneActiveCommand(props.tabID, props.paneIndex, undefined))

  const currentDirectory = createMemo(() => props.directory().trim())
  const shortDirectory = createMemo(() => {
    const dir = currentDirectory()
    if (!dir) return ""
    const parts = dir.replace(/\\/g, "/").split("/").filter(Boolean)
    return parts.at(-1) || dir
  })

  const activeProfile = createMemo(() => {
    const id = selectedProfileID()
    return profiles().find((item) => item.id === id) ?? profiles()[0] ?? null
  })

  const resolvedTitle = createMemo(
    () => customTitle() || session()?.title || activeProfile()?.label || t("right_dock.tool.terminal"),
  )
  const paneDisplayTitle = createMemo(() =>
    props.split ? `${resolvedTitle()} ${props.paneIndex + 1}` : resolvedTitle(),
  )

  createEffect(() => {
    setTerminalPaneTitle(props.tabID, props.paneIndex, paneDisplayTitle())
  })
  onCleanup(() => setTerminalPaneTitle(props.tabID, props.paneIndex, undefined))

  function publishTabState(nextStatus: TerminalTabRuntimeState["status"], nextExitCode?: number | null) {
    if (!primary) return
    const profile = activeProfile()
    const current = session()
    const title = customTitle() || current?.title || profile?.label || t("right_dock.tool.terminal")
    setTerminalTabState(props.tabID, {
      status: nextStatus,
      outputRange: outputRange(),
      title,
      profileID: profile?.id || selectedProfileID() || undefined,
      profileIcon: terminalProfileIconName(profile?.icon),
      ptyID: current?.id ?? pendingBinding,
      directory: activeSessionRef?.directory ?? (pendingBinding ? currentDirectory() : undefined),
      authority: activeSessionRef?.authority ?? (pendingBinding ? captureApiAuthority() : undefined),
      exitCode: nextExitCode ?? null,
    })
  }

  function updateScrollState() {
    if (!pane.terminal) {
      setScrolledUp(false)
      return
    }
    const buffer = pane.terminal.buffer.active
    setScrolledUp(buffer.baseY - buffer.viewportY > 2)
  }

  function applyTerminalTheme() {
    if (!pane.terminal || !pane.viewportHost) return
    const style = getComputedStyle(pane.viewportHost)
    pane.terminal.options.fontFamily = style.getPropertyValue("--mono").trim() || "monospace"
    pane.terminal.options.theme = resolveTerminalTheme(pane.viewportHost)
  }

  function sendRemoteResize(
    target: { ptyID: string; directory: string; authority: ApiAuthority },
    cols: number,
    rows: number,
  ): Promise<void> {
    if (disposed || activeSessionRef !== target || !isApiAuthorityCurrent(target.authority)) return Promise.resolve()
    const generation = ++resizeGeneration
    const request = terminalReceipt("resize", () =>
      resizePtySession({
        directory: target.directory,
        ptyID: target.ptyID,
        cols,
        rows,
        authority: target.authority,
      }),
    ).then((receipt) => {
      if (activeSessionRef === target && generation === resizeGeneration && isApiAuthorityCurrent(target.authority))
        publishReceipt(receipt)
    })
    const tracked: Promise<void> = request.finally(() => {
      if (pendingResizePromise === tracked) pendingResizePromise = undefined
    })
    pendingResizePromise = tracked
    return tracked
  }

  function flushPendingResize(): Promise<void> {
    const target = activeSessionRef
    if (!target || !pane.terminal || status() !== "running") return Promise.resolve()
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
      const cols = pane.terminal.cols
      const rows = pane.terminal.rows
      if (cols >= 2 && rows >= 1) {
        return sendRemoteResize(target, cols, rows)
      }
    }
    return pendingResizePromise ?? Promise.resolve()
  }

  function scheduleRemoteResize(immediate = false) {
    const target = activeSessionRef
    if (!target || !pane.terminal || status() !== "running") return
    const cols = pane.terminal.cols
    const rows = pane.terminal.rows
    if (cols < 2 || rows < 1) return
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
    if (immediate) {
      void sendRemoteResize(target, cols, rows)
      return
    }
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined
      void sendRemoteResize(target, cols, rows)
    }, 100)
  }

  function selectionVisible(terminal: Terminal, range: IBufferRange) {
    const top = terminal.buffer.active.viewportY
    return range.start.y < top + terminal.rows && range.end.y >= top
  }

  function captureVisibleMatch(terminal: Terminal) {
    const range = terminal.getSelectionPosition()
    if (!range || !selectionVisible(terminal, range)) return
    const { start, end } = range
    const buffer = terminal.buffer.active
    // Anchor the logical line across scrollback trimming and column reflow.
    let first = start.y
    while (first > 0 && buffer.getLine(first)?.isWrapped) first--
    const offset = (start.y - first) * terminal.cols + start.x
    const length = (end.y - start.y) * terminal.cols + end.x - start.x
    const text = terminal.getSelection()
    const query = search.searchQuery()
    const generation = sessionGeneration
    const marker = terminal.registerMarker(first - buffer.baseY - buffer.cursorY)
    return {
      marker,
      reveal() {
        if (
          marker.isDisposed || generation !== sessionGeneration || pane.terminal !== terminal ||
          terminal.buffer.active !== buffer || !search.searchOpen() || search.searchQuery() !== query
        ) return
        // xterm clears selection on a row change. Re-select the same cells before
        // the add-on refreshes, so its incremental search keeps the same ordinal.
        const row = marker.line + Math.floor(offset / terminal.cols)
        const column = offset % terminal.cols
        if (row >= buffer.length) return
        let current = terminal.getSelectionPosition()
        if (current && !searchOwnedSelection) return
        if (!current || current.start.y !== row || current.start.x !== column) {
          terminal.select(column, row, length)
          current = terminal.getSelectionPosition()
        }
        if (!current || terminal.getSelection() !== text) {
          terminal.clearSelection()
          return
        }
        handleSelectionChange(true)
        if (selectionVisible(terminal, current)) return
        const middle = Math.floor((current.start.y + current.end.y) / 2)
        terminal.scrollToLine(Math.max(0, middle - Math.floor(terminal.rows / 2)))
      },
    }
  }

  const fitScheduler = createAnimationFrameScheduler(() => {
    if (disposed || !pane.terminal || !pane.fitAddon || !pane.viewportHost) return
    if (!props.active()) return
    const rect = pane.viewportHost.getBoundingClientRect()
    if (rect.width < 24 || rect.height < 24) return
    const terminal = pane.terminal
    const { cols, rows } = terminal
    let match: ReturnType<typeof captureVisibleMatch>
    try {
      if (searchOwnedSelection && search.searchOpen()) {
        const next = pane.fitAddon.proposeDimensions()
        if (!next || (next.cols === cols && next.rows === rows)) return
        match = captureVisibleMatch(terminal)
      }
      pane.fitAddon.fit()
      if (terminal.cols === cols && terminal.rows === rows) return
      scheduleRemoteResize()
      match?.reveal()
    } catch {
      return
    } finally {
      match?.marker.dispose()
    }
  })

  function resetTerminalOutput() {
    searchOwnedSelection = false
    pane.terminal?.clearSelection()
    pane.terminal?.reset()
    if (!disposed) search.refreshSearchHighlights()
    setOutputRange(undefined)
    setCopiedSelection(false)
    setScrolledUp(false)
    pane.capture?.clear()
  }

  function teardownActiveSession(terminateRemote: boolean) {
    ++renameGeneration
    setRenaming(false)
    startController?.abort()
    startController = undefined
    setTerminalPaneActiveCommand(props.tabID, props.paneIndex, undefined)
    lastCommandBlockID = undefined
    resetTerminalOutput()
    clearPorts()
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
    pendingResizePromise = undefined
    outputStream?.close("consumer-dispose")
    outputStream = undefined
    resetInput()
    const previous = activeSessionRef
    activeSessionRef = undefined
    if (terminateRemote && previous && !previous.exited && isApiAuthorityCurrent(previous.authority)) {
      void terminalReceipt("terminate", () =>
        removePtySession({
          directory: previous.directory,
          ptyID: previous.ptyID,
          authority: previous.authority,
        }),
      ).then((receipt) => {
        if (!isApiAuthorityCurrent(previous.authority)) return
        if (!disposed && currentDirectory() === previous.directory) publishReceipt(receipt)
        else if (receipt.status === "failed")
          AppLog.warn("terminal", "Terminal cleanup failed", { error: formatErrorDetails(receipt.error) })
      })
    }
  }

  return {
    primary, pane, blocks, setBlocks, historyOpen, setHistoryOpen, clearPorts, clearTab, operationFailure,
    setOperationFailure, publishReceipt, profiles, setProfiles, selectedProfileID, setSelectedProfileID,
    customTitle, setCustomTitle, renaming, setRenaming, renameDraft, setRenameDraft, setSession,
    status, setStatus, setOutputRange, truncationNotice, exportOutput, exitCode, setExitCode, errorDetails,
    setErrorDetails, setErrorKey, errorSummary, enqueueInput, beginLaunch, prepareDirectory, flushPendingInput, resetInput, captureFocusOwner,
    restoreTerminalFocus, setSearchResults, search, hasSelection, setHasSelection, handleSelectionChange, scrolledUp, setScrolledUp,
    adjustTerminalFontSize, resetTerminalFontSize, runCommandInTerminal, copiedSelection, setCopiedSelection,
    currentDirectory, shortDirectory, activeProfile, resolvedTitle, paneDisplayTitle, publishTabState, updateScrollState,
    applyTerminalTheme, scheduleRemoteResize, fitScheduler, resetTerminalOutput, teardownActiveSession,
    get outputStream() { return outputStream },
    set outputStream(value: typeof outputStream) { outputStream = value },
    get startController() { return startController },
    set startController(value: typeof startController) { startController = value },
    get copyFeedbackTimer() { return copyFeedbackTimer },
    set copyFeedbackTimer(value: typeof copyFeedbackTimer) { copyFeedbackTimer = value },
    get sessionGeneration() { return sessionGeneration },
    set sessionGeneration(value: typeof sessionGeneration) { sessionGeneration = value },
    get disposed() { return disposed },
    set disposed(value: typeof disposed) { disposed = value },
    get pendingBinding() { return pendingBinding },
    set pendingBinding(value: typeof pendingBinding) { pendingBinding = value },
    get renameGeneration() { return renameGeneration },
    set renameGeneration(value: typeof renameGeneration) { renameGeneration = value },
    get activeSessionRef() { return activeSessionRef },
    set activeSessionRef(value: typeof activeSessionRef) { activeSessionRef = value },
  }
}
