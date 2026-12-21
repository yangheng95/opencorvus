import type { PtyStreamEnd } from "@opencorvus-ai/transport-protocol"
import { FitAddon } from "@xterm/addon-fit"
import { SearchAddon, type ISearchResultChangeEvent } from "@xterm/addon-search"
import { Terminal, type IDisposable, type ILink } from "@xterm/xterm"
import { createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import {
  ApiAuthorityChangedError,
  apiJson,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "../../services/api"
import { copyText } from "../../services/clipboard"
import {
  clearDetectedPortsForTerminal,
  detectedPortsForTerminal,
  recordDetectedPorts,
} from "../../services/detected-ports"
import { captureTerminalCommands } from "../../services/terminal-command-capture"
import { formatErrorDetails } from "../../services/diagnostics"
import { openFileEditor } from "../../services/file-workbench"
import { getHostTransport } from "../../services/host-transport-runtime"
import {
  clearTerminalTabState,
  createPtySession,
  lookupTerminalSession, resolveTerminalIntent, terminalOutputRange, type TerminalIntent, type TerminalOutputRange,
  terminalReceipt,
  type TerminalOperation,
  loadTerminalProfiles,
  openPtyOutputStream,
  quoteDirectoryForShell,
  removePtySession,
  renamePtySession,
  ownsTerminalInput,
  terminalOutputOwner,
  terminalStreamOutcome,
  type TerminalLaunch,
  type TerminalTabRuntimeState,
  resizePtySession,
  setTerminalTabState,
  terminalProfileIconName,
  writePtyInput,
  type PtySessionInfo,
  type TerminalProfileInfo,
} from "../../services/pty"
import {
  cleanTerminalOutputForCopy,
  formatTerminalContextForChat,
  sendContextToChat,
} from "../../services/right-dock-chat-bridge"
import type { StreamHandle } from "../../services/host-transport"
import { localizeTerminal } from "../../utils/terminal-locale"
import { AppLog } from "../../utils/log"
import { observeAppliedTheme, resolveTerminalTheme, terminalSearchDecorations } from "../../services/theme"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { localeTag, t } from "../../utils/i18n"
import { createTerminalLineScanner, extractLocalServersFromText } from "../../utils/terminal-ports"
import type { TerminalCommandBlock } from "../../utils/terminal-shell-integration"
import {
  collectWrappedTerminalLine,
  findTerminalLinksInLine,
  mapLogicalSpanToBufferRange,
  resolveTerminalFileLink,
} from "../../utils/terminal-links"
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  sharedTerminalFontSize,
  setSharedTerminalFontSize,
  parsePackageScripts,
  type TerminalPanelProps,
  readRecentTerminalBufferText,
  type TerminalPaneProps,
} from "./model"

export function createTerminalPanelController(props: TerminalPanelProps) {
  const [split, setSplit] = createSignal(false)
  const [focused, setFocused] = createSignal<0 | 1>(0)
  const [ratio, setRatio] = createSignal(50)
  const [wide, setWide] = createSignal(false)
  const directory = createMemo(() => props.directory().trim())
  const ports = createMemo(() => detectedPortsForTerminal(props.tabID))
  const [copyStatus, setCopyStatus] = createSignal<{ url: string; failed: boolean }>()
  let copyTimer: ReturnType<typeof setTimeout>
  onCleanup(() => clearTimeout(copyTimer))

  async function copyPort(url: string) {
    try {
      await copyText(url)
      setCopyStatus({ url, failed: false })
    } catch {
      setCopyStatus({ url, failed: true })
    }
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => setCopyStatus(undefined), 1800)
  }
  let toolbar!: HTMLDivElement
  let panes: HTMLDivElement

  function toggleSplit() {
    setFocused(split() ? 0 : 1)
    setSplit((value) => !value)
  }

  function resize(percent: number) {
    setRatio(Math.max(25, Math.min(75, percent)))
  }

  function observePanes(element: HTMLDivElement) {
    panes = element
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 640))
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  }

  const [project, setProject] = createSignal<ReturnType<typeof parsePackageScripts>>()
  createEffect(
    on(
      () => [directory(), captureApiAuthority().revision] as const,
      ([dir]) => {
        setProject(undefined)
        if (!dir) return
        const authority = captureApiAuthority()
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        const query = new URLSearchParams({ path: "package.json", directory: dir, includeDiff: "false" })
        void apiJson(`file/content?${query.toString()}`, { authority, signal: controller.signal })
          .then((loaded) => {
            if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
            const data = loaded as { type?: string; content?: string }
            if (data.type === "text" && typeof data.content === "string") setProject(parsePackageScripts(data.content))
          })
          .catch(() => {
            // Projects without a root package.json simply omit the scripts section.
          })
      },
    ),
  )

  const bindings = {
    get toolbar() {
      return toolbar
    },
    set toolbar(value: typeof toolbar) {
      toolbar = value
    },
    get panes() {
      return panes
    },
  }
  return {
    split,
    focused,
    setFocused,
    ratio,
    wide,
    directory,
    ports,
    copyStatus,
    copyPort,
    toggleSplit,
    resize,
    observePanes,
    project,
    bindings,
  }
}

export function createTerminalPaneController(props: TerminalPaneProps) {
  const primary = props.paneIndex === 0
  let capture: ReturnType<typeof captureTerminalCommands> | undefined
  const [blocks, setBlocks] = createSignal<readonly TerminalCommandBlock[]>([])
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const clearPorts = () => clearDetectedPortsForTerminal(props.tabID, props.paneIndex)
  const clearTab = () => {
    if (primary) clearTerminalTabState(props.tabID)
  }
  let viewportHost: HTMLDivElement | undefined
  let searchInputRef: HTMLInputElement | undefined
  let renameInputRef: HTMLInputElement | undefined
  let terminal: Terminal | undefined
  let fitAddon: FitAddon | undefined
  let searchAddon: SearchAddon | undefined
  let searchResultsSub: IDisposable | undefined
  let dataInputSub: IDisposable | undefined
  let selectionSub: IDisposable | undefined
  let scrollSub: IDisposable | undefined
  let linkProviderSub: IDisposable | undefined
  let resizeObserver: ResizeObserver | undefined
  let stopThemeObserver: (() => void) | undefined
  let outputStream: StreamHandle | undefined
  let resizeTimer: ReturnType<typeof setTimeout> | undefined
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
  let sentInitialDirectory = false
  let activeSessionRef: TerminalLaunch | undefined
  let pendingInputBuffer = ""
  let pendingInputScheduled = false
  let inputWriteTail = Promise.resolve()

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
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [searchQuery, setSearchQuery] = createSignal("")
  const [searchCaseSensitive, setSearchCaseSensitive] = createSignal(false)
  const [searchRegex, setSearchRegex] = createSignal(false)
  const [searchResults, setSearchResults] = createSignal<ISearchResultChangeEvent>({
    resultIndex: -1,
    resultCount: 0,
  })
  const [hasSelection, setHasSelection] = createSignal(false)
  const [scrolledUp, setScrolledUp] = createSignal(false)

  function adjustTerminalFontSize(delta: number) {
    setSharedTerminalFontSize(sharedTerminalFontSize() + delta)
  }

  function resetTerminalFontSize() {
    setSharedTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE)
  }

  function runCommandInTerminal(command: string) {
    const submit = (target?: TerminalLaunch) => {
      if (disposed || status() !== "running" || !ownsTerminalInput(target, activeSessionRef, sessionGeneration)) return
      capture?.onCommand(command)
      enqueueInput(`${command}\r`)
      terminal?.focus()
    }
    if (status() === "running") submit(activeSessionRef)
    else if (status() !== "starting" && status() !== "disconnected" && status() !== "missing") {
      void retrySession().then(submit)
    }
  }

  createEffect(() => {
    const size = sharedTerminalFontSize()
    if (!terminal) return
    if (terminal.options.fontSize !== size) {
      terminal.options.fontSize = size
      fitScheduler.schedule()
    }
  })

  const [copiedSelection, setCopiedSelection] = createSignal(false)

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

  const searchStatusText = createMemo(() => {
    if (!searchQuery()) return ""
    const { resultIndex, resultCount } = searchResults()
    if (!resultCount) return t("artifact.terminal.no_matches")
    const formatter = new Intl.NumberFormat(localeTag())
    const count = formatter.format(resultCount)
    return resultIndex >= 0
      ? t("artifact.terminal.active_match", { current: formatter.format(resultIndex + 1), count })
      : t("artifact.terminal.highlighted_matches", { count })
  })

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
    if (!terminal) {
      setScrolledUp(false)
      return
    }
    const buffer = terminal.buffer.active
    setScrolledUp(buffer.baseY - buffer.viewportY > 2)
  }

  function applyTerminalTheme() {
    if (!terminal || !viewportHost) return
    const style = getComputedStyle(viewportHost)
    terminal.options.fontFamily = style.getPropertyValue("--mono").trim() || "monospace"
    terminal.options.theme = resolveTerminalTheme(viewportHost)
  }

  function sendRemoteResize(
    target: { ptyID: string; directory: string; authority: ApiAuthority },
    cols: number,
    rows: number,
  ) {
    if (disposed || activeSessionRef !== target || !isApiAuthorityCurrent(target.authority)) return
    const generation = ++resizeGeneration
    void terminalReceipt("resize", () =>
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
  }

  function scheduleRemoteResize(immediate = false) {
    const target = activeSessionRef
    if (!target || !terminal || status() !== "running") return
    const cols = terminal.cols
    const rows = terminal.rows
    if (cols < 2 || rows < 1) return
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
    if (immediate) {
      sendRemoteResize(target, cols, rows)
      return
    }
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined
      sendRemoteResize(target, cols, rows)
    }, 100)
  }

  const fitScheduler = createAnimationFrameScheduler(() => {
    if (disposed || !terminal || !fitAddon || !viewportHost) return
    if (!props.active()) return
    const rect = viewportHost.getBoundingClientRect()
    if (rect.width < 24 || rect.height < 24) return
    const prevCols = terminal.cols
    const prevRows = terminal.rows
    try {
      fitAddon.fit()
    } catch {
      return
    }
    if (terminal.cols !== prevCols || terminal.rows !== prevRows) {
      scheduleRemoteResize()
    }
  })

  function flushInputQueue() {
    pendingInputScheduled = false
    const chunk = pendingInputBuffer
    pendingInputBuffer = ""
    const target = activeSessionRef
    if (!chunk || !target || disposed || !isApiAuthorityCurrent(target.authority)) return
    inputWriteTail = inputWriteTail
      .then(async () => {
        if (disposed || activeSessionRef !== target || !isApiAuthorityCurrent(target.authority)) return
        await writePtyInput({
          directory: target.directory,
          ptyID: target.ptyID,
          data: chunk,
          authority: target.authority,
        })
      })
      .catch((error) => {
        if (
          disposed ||
          activeSessionRef !== target ||
          !isApiAuthorityCurrent(target.authority) ||
          status() !== "running" ||
          error instanceof ApiAuthorityChangedError
        ) {
          return
        }
        setErrorKey("terminal.stream_error")
        setErrorDetails(formatErrorDetails(error))
      })
  }

  function enqueueInput(data: string) {
    if (!data || !activeSessionRef || status() !== "running") return
    pendingInputBuffer += data
    if (!pendingInputScheduled) {
      pendingInputScheduled = true
      queueMicrotask(flushInputQueue)
    }
  }

  function resetTerminalOutput() {
    terminal?.clearSelection()
    terminal?.reset()
    setOutputRange(undefined)
    setCopiedSelection(false)
    setScrolledUp(false)
    capture?.clear()
  }

  function teardownActiveSession(terminateRemote: boolean) {
    resetTerminalOutput()
    clearPorts()
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
    outputStream?.close("consumer-dispose")
    outputStream = undefined
    pendingInputBuffer = ""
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

  function openRename() {
    setRenameDraft(resolvedTitle())
    setRenaming(true)
    queueMicrotask(() => {
      renameInputRef?.focus({ preventScroll: true })
      renameInputRef?.select()
    })
  }

  async function commitRename() {
    const nextTitle = renameDraft().trim()
    setRenaming(false)
    if (!nextTitle || nextTitle === resolvedTitle()) {
      terminal?.focus()
      return
    }
    const target = activeSessionRef
    if (!target || target.exited || !isApiAuthorityCurrent(target.authority)) {
      setOperationFailure({ operation: "rename", error: t("terminal.stream_error") })
      return
    }
    const generation = ++renameGeneration
    const receipt = await terminalReceipt("rename", () =>
      renamePtySession({
        directory: target.directory,
        ptyID: target.ptyID,
        title: nextTitle,
        authority: target.authority,
      }),
    )
    if (
      disposed ||
      generation !== renameGeneration ||
      activeSessionRef !== target ||
      !isApiAuthorityCurrent(target.authority)
    )
      return
    publishReceipt(receipt)
    if (receipt.status === "accepted") {
      const updated = receipt.value
      setCustomTitle(updated.title)
      setSession(updated)
      if (primary)
        props.onSessionBound?.({
          ptyID: updated.id,
          title: updated.title,
          profileID: selectedProfileID() || undefined,
        })
    }
    const currentStatus = status()
    if (currentStatus !== "idle") publishTabState(currentStatus, exitCode())
    terminal?.focus()
  }

  function outputOwner() {
    if (status() === "starting" || status() === "error") return
    return terminalOutputOwner(activeSessionRef, sessionGeneration, currentDirectory())
  }

  function sendTerminalToChat() {
    const owner = outputOwner()
    if (!owner) return
    const selection = terminal?.hasSelection() ? terminal.getSelection() : ""
    const fromSelection = Boolean(selection.trim())
    const text = fromSelection ? selection : readRecentTerminalBufferText(terminal)
    const formatted = formatTerminalContextForChat({
      title: resolvedTitle(),
      directory: owner.directory,
      exitCode: status() === "exited" ? exitCode() : undefined,
      text: exportOutput(text),
      fromSelection,
    })
    if (formatted) {
      sendContextToChat(formatted)
      if (fromSelection) terminal?.clearSelection()
    }
  }

  function copyTerminalSelection() {
    if (!outputOwner()) return
    const selection = terminal?.hasSelection() ? terminal.getSelection() : ""
    const fromSelection = Boolean(selection)
    const text = fromSelection ? selection : cleanTerminalOutputForCopy(readRecentTerminalBufferText(terminal), 80)
    if (!text) return
    const generation = sessionGeneration
    void terminalReceipt("copy", () => copyText(exportOutput(text))).then((receipt) => {
      if (disposed || generation !== sessionGeneration) return
      publishReceipt(receipt)
      if (receipt.status === "failed") return
      setCopiedSelection(true)
      if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
      copyFeedbackTimer = setTimeout(() => setCopiedSelection(false), 1600)
      if (fromSelection) terminal?.clearSelection()
      terminal?.focus()
    })
  }

  function retrySession() {
    const intent: TerminalIntent = status() === "disconnected" && activeSessionRef
      ? { kind: "reconnect", launch: activeSessionRef }
      : pendingBinding ? { kind: "attach", ptyID: pendingBinding } : { kind: "create" }
    return startSession(selectedProfileID() || undefined, intent)
  }

  function missingSession(ptyID: string) {
    if (activeSessionRef) activeSessionRef.exited = true
    pendingBinding = ptyID
    clearPorts()
    setStatus("missing")
    setErrorKey("terminal.missing")
    setErrorDetails(ptyID)
    publishTabState("missing")
  }

  async function startSession(
    requestedProfileID: string | undefined,
    intent: TerminalIntent,
  ): Promise<TerminalLaunch | undefined> {
    const directory = currentDirectory()
    if (!directory) {
      teardownActiveSession(true)
      setSession(null)
      setStatus("idle")
      setExitCode(null)
      setErrorKey("")
      setErrorDetails("")
      clearTab()
      return
    }

    if (intent.kind === "create") {
      pendingBinding = undefined
      setOutputRange(undefined)
    }
    const reconnect = intent.kind === "reconnect" ? intent.launch : undefined
    if (
      reconnect &&
      (reconnect !== activeSessionRef ||
        reconnect.exited ||
        reconnect.directory !== directory ||
        !isApiAuthorityCurrent(reconnect.authority))
    )
      return
    const generation = ++sessionGeneration
    const authority = captureApiAuthority()
    const owns = () =>
      !disposed &&
      generation === sessionGeneration &&
      isApiAuthorityCurrent(authority) &&
      currentDirectory() === directory
    if (reconnect) {
      resetTerminalOutput()
      outputStream?.close("consumer-dispose")
      outputStream = undefined
      pendingInputBuffer = ""
    } else teardownActiveSession(true)
    setStatus("starting")
    setExitCode(null)
    setErrorKey("")
    setErrorDetails("")
    if (!reconnect) setSession(null)
    publishTabState("starting")

    try {
      let availableProfiles = profiles()
      let defaultProfileID = selectedProfileID()
      if (availableProfiles.length === 0 || !defaultProfileID) {
        const listed = await loadTerminalProfiles(directory, { authority })
        if (!owns()) return
        availableProfiles = listed.profiles
        setProfiles(listed.profiles)
        defaultProfileID =
          requestedProfileID && listed.profiles.some((p) => p.id === requestedProfileID)
            ? requestedProfileID
            : listed.defaultProfileID
        setSelectedProfileID(defaultProfileID)
      } else if (requestedProfileID && availableProfiles.some((p) => p.id === requestedProfileID)) {
        defaultProfileID = requestedProfileID
        setSelectedProfileID(defaultProfileID)
      }

      if (!defaultProfileID) {
        throw new Error(t("terminal.no_profiles"))
      }

      let boundSession: PtySessionInfo
      const outcome = await resolveTerminalIntent(intent, directory, authority)
      if (!owns()) return
      if (outcome.kind !== "create") {
        if (outcome.kind === "confirmed_missing") {
          missingSession(outcome.ptyID)
          return
        }
        if (outcome.kind === "read_failed") {
          setStatus(reconnect ? "disconnected" : "error")
          setErrorKey("terminal.lookup_failed")
          setErrorDetails(formatErrorDetails(outcome.error))
          publishTabState(reconnect ? "disconnected" : "error")
          return
        }
        pendingBinding = undefined
        if (outcome.kind === "exited") {
          if (reconnect) reconnect.exited = true
          setSession(outcome.session)
          setStatus("exited")
          publishTabState("exited")
          return
        }
        boundSession = outcome.session
      } else {
        const profileLabel = customTitle() || availableProfiles.find((p) => p.id === defaultProfileID)?.label
        boundSession = await createPtySession({
          directory,
          profileID: defaultProfileID,
          title: profileLabel,
          authority,
        })
        if (!owns()) {
          const cleanup = await terminalReceipt("terminate", () =>
            removePtySession({ directory, ptyID: boundSession!.id, authority }),
          )
          if (cleanup.status === "failed")
            AppLog.warn("terminal", "Retired shell cleanup failed", { error: formatErrorDetails(cleanup.error) })
          return
        }
      }

      const sessionRef: TerminalLaunch = {
        launchEpoch: generation,
        ptyID: boundSession.id,
        directory,
        authority,
        exited: false,
      }
      activeSessionRef = sessionRef
      setSession(boundSession)
      if (!customTitle() && boundSession.title) setCustomTitle(boundSession.title)
      setStatus("running")
      publishTabState("running")
      if (primary)
        props.onSessionBound?.({
          ptyID: boundSession.id,
          title: customTitle() || boundSession.title,
          profileID: defaultProfileID,
        })
      resetTerminalOutput()
      fitScheduler.schedule()

      const scanner = createTerminalLineScanner((line) => {
        const servers = extractLocalServersFromText(line)
        if (servers.length)
          recordDetectedPorts({
            directory,
            terminalTabID: props.tabID,
            terminalTitle: resolvedTitle(),
            paneIndex: props.paneIndex,
            servers,
          })
      })
      const endCapture = () => {
        clearPorts()
        terminal?.write("", () => {
          if (owns()) capture?.finish()
        })
      }
      const settleStream = (event?: PtyStreamEnd, remoteStatus?: PtySessionInfo["status"]) => {
        if (!owns() || sessionRef.exited || sessionRef !== activeSessionRef) return
        const outcome = terminalStreamOutcome(event, remoteStatus)
        if (outcome.status === "exited") {
          sessionRef.exited = true
          endCapture()
          setErrorKey("")
          setErrorDetails("")
          setExitCode(outcome.exitCode)
        } else {
          if (status() === "disconnected") return
          setErrorKey("terminal.stream_error")
          void lookupTerminalSession(directory, sessionRef.ptyID, authority).then((result) => {
            if (!owns() || activeSessionRef !== sessionRef || sessionRef.exited) return
            if (result.kind === "confirmed_missing") return missingSession(sessionRef.ptyID)
            if (result.kind === "exited") settleStream(undefined, "exited")
            if (result.kind === "read_failed") {
              setErrorKey("terminal.lookup_failed")
              setErrorDetails(formatErrorDetails(result.error))
            }
          })
        }
        setStatus(outcome.status)
        publishTabState(outcome.status, outcome.exitCode)
      }
      outputStream = openPtyOutputStream({
        directory,
        ptyID: boundSession.id,
        cursor: 0,
        authority,
        onOpen: () => {
          if (!owns()) return
          if (fitAddon && viewportHost) {
            const rect = viewportHost.getBoundingClientRect()
            if (rect.width >= 24 && rect.height >= 24) {
              try {
                fitAddon.fit()
              } catch {
                // ignore transient layout errors
              }
            }
          }
          scheduleRemoteResize(true)
          fitScheduler.schedule()
          const relDir = props.initialRelativeDirectory?.trim()
          if (relDir && !sentInitialDirectory) {
            sentInitialDirectory = true
            const icon = availableProfiles.find((item) => item.id === defaultProfileID)?.icon
            enqueueInput(`${quoteDirectoryForShell(relDir, icon)}\r`)
          }
        },
        onEvent: (event) => {
          if (!owns()) return
          if (event.type === "cursor") {
            setOutputRange(terminalOutputRange(sessionRef.ptyID, event))
            publishTabState("running")
            return
          }
          if (event.type === "data") {
            scanner.push(event.data)
            terminal?.write(event.data, () => {
              if (!owns()) return
              capture?.afterWrite()
              updateScrollState()
            })
            return
          }
          if (event.type === "exit" || event.type === "close") settleStream(event)
        },
        onError: (error) => {
          if (!owns() || sessionRef.exited) return
          setErrorDetails(formatErrorDetails(error))
          settleStream()
        },
        onClose: () => settleStream(),
      })
      return sessionRef
    } catch (error) {
      if (!owns() || error instanceof ApiAuthorityChangedError) return
      resetTerminalOutput()
      const next = activeSessionRef ? "disconnected" : "error"
      setStatus(next)
      setErrorKey(next === "disconnected" ? "terminal.stream_error" : "terminal.start_failed")
      setErrorDetails(formatErrorDetails(error))
      publishTabState(next)
    }
  }

  function searchOptions(incremental = false) {
    const base = {
      incremental,
      caseSensitive: searchCaseSensitive(),
      regex: searchRegex(),
    }
    if (!viewportHost) return base
    return { ...base, decorations: terminalSearchDecorations(viewportHost) }
  }

  function runSearch(direction: "next" | "previous", incremental = false) {
    const query = searchQuery()
    if (!query || !searchAddon) return
    const opts = searchOptions(incremental)
    try {
      if (direction === "next") searchAddon.findNext(query, opts)
      else searchAddon.findPrevious(query, opts)
    } catch {
      searchAddon.clearDecorations()
      setSearchResults({ resultIndex: -1, resultCount: 0 })
    }
  }

  function toggleSearch() {
    const next = !searchOpen()
    setSearchOpen(next)
    if (next) {
      queueMicrotask(() => searchInputRef?.focus({ preventScroll: true }))
    } else {
      searchAddon?.clearDecorations()
      terminal?.focus()
    }
  }

  onMount(() => {
    if (!viewportHost) return
    terminal = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      convertEol: false,
      scrollback: 10_000,
      fontSize: sharedTerminalFontSize(),
      lineHeight: 1.35,
    })
    fitAddon = new FitAddon()
    searchAddon = new SearchAddon()
    terminal.loadAddon(fitAddon)
    terminal.loadAddon(searchAddon)
    searchResultsSub = searchAddon.onDidChangeResults((event) => setSearchResults(event))
    capture = captureTerminalCommands(terminal, setBlocks)
    dataInputSub = terminal.onData((data) => {
      if (status() === "running") capture?.onInput(data)
      enqueueInput(data)
    })
    selectionSub = terminal.onSelectionChange(() => setHasSelection(Boolean(terminal?.hasSelection())))
    scrollSub = terminal.onScroll(() => updateScrollState())
    linkProviderSub = terminal.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const buffer = terminal?.buffer.active
        if (!buffer) {
          callback(undefined)
          return
        }
        const wrapped = collectWrappedTerminalLine(
          (rowIndex) => buffer.getLine(rowIndex),
          buffer.length,
          bufferLineNumber - 1,
        )
        if (!wrapped || !wrapped.text) {
          callback(undefined)
          return
        }
        const detected = findTerminalLinksInLine(wrapped.text)
        if (detected.length === 0) {
          callback(undefined)
          return
        }
        const dir = currentDirectory()
        const links: ILink[] = []
        for (const item of detected) {
          const range = mapLogicalSpanToBufferRange(wrapped, item.startIndex, item.endIndex)
          if (!range || range.start.y > bufferLineNumber || range.end.y < bufferLineNumber) continue
          if (item.kind === "url") {
            links.push({
              range,
              text: item.text,
              decorations: { pointerCursor: true, underline: true },
              activate: () => {
                props.onOpenUrl?.(item.url)
              },
            })
            continue
          }
          const resolvedPath = resolveTerminalFileLink(item.rawPath, dir)
          if (!resolvedPath) continue
          links.push({
            range,
            text: item.text,
            decorations: { pointerCursor: true, underline: true },
            activate: () => {
              void openFileEditor(
                resolvedPath,
                { directory: dir },
                item.line
                  ? {
                      startLine: item.line,
                      endLine: item.line,
                      ...(item.column ? { startColumn: item.column } : {}),
                    }
                  : undefined,
              )
            },
          })
        }
        callback(links.length > 0 ? links : undefined)
      },
    })

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === "Digit5") return false

      // Copy selection with Ctrl/Cmd+Shift+C, or Ctrl/Cmd+C when text is highlighted.
      if (mod && !event.altKey && key === "c" && (event.shiftKey || terminal?.hasSelection())) {
        const selection = terminal?.getSelection()
        if (selection) {
          event.preventDefault()
          copyTerminalSelection()
        }
        return false
      }

      // Paste clipboard text with Ctrl/Cmd+Shift+V (or Cmd+V on macOS) without leaking \x16.
      if (mod && !event.altKey && key === "v" && event.shiftKey) {
        event.preventDefault()
        const target = activeSessionRef
        if (!target || status() !== "running") return false
        const transport = getHostTransport()
        void terminalReceipt("paste", () =>
          transport.capabilities.nativeCommands["clipboard.readText"]
            ? (transport.native({ kind: "clipboard.readText" }) as Promise<string>)
            : navigator.clipboard.readText(),
        ).then((receipt) => {
          if (disposed || !ownsTerminalInput(target, activeSessionRef, sessionGeneration)) return
          publishReceipt(receipt)
          if (receipt.status === "accepted" && receipt.value && status() === "running") terminal?.paste(receipt.value)
        })
        return false
      }
      if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === "v") {
        return false
      }

      // Send selection / recent terminal output to Chat with Ctrl/Cmd+Shift+L.
      if (mod && event.shiftKey && !event.altKey && key === "l") {
        event.preventDefault()
        sendTerminalToChat()
        return false
      }

      // Open/focus terminal search without leaking \x06 into the running shell.
      if (mod && !event.altKey && !event.shiftKey && key === "f") {
        event.preventDefault()
        if (!searchOpen()) toggleSearch()
        else searchInputRef?.focus({ preventScroll: true })
        return false
      }

      // Terminal font size zoom: Ctrl/Cmd + =/+/-/0.
      if (mod && !event.altKey && !event.shiftKey && (event.key === "=" || event.key === "+")) {
        event.preventDefault()
        adjustTerminalFontSize(1)
        return false
      }
      if (mod && !event.altKey && !event.shiftKey && event.key === "-") {
        event.preventDefault()
        adjustTerminalFontSize(-1)
        return false
      }
      if (mod && !event.altKey && !event.shiftKey && event.key === "0") {
        event.preventDefault()
        resetTerminalFontSize()
        return false
      }

      // Let workspace, Quick Open, Command Palette & Right Dock shortcuts bubble cleanly.
      if (
        (mod && !event.altKey && !event.shiftKey && (key === "k" || key === "p")) ||
        (mod &&
          event.altKey &&
          (key === "b" || key === "w" || key === "m" || key === "t" || key === "s" || event.code === "Backslash")) ||
        (mod && event.shiftKey && !event.altKey && (key === "f" || key === "e")) ||
        (event.altKey &&
          !mod &&
          !event.shiftKey &&
          (event.key === "[" || event.key === "]" || /^[1-9]$/.test(event.key))) ||
        (event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.key === "`")
      ) {
        return false
      }

      return true
    })
    terminal.open(viewportHost)
    createEffect(() => localizeTerminal(terminal))
    applyTerminalTheme()
    stopThemeObserver = observeAppliedTheme(applyTerminalTheme)
    resizeObserver = new ResizeObserver(() => fitScheduler.schedule())
    resizeObserver.observe(viewportHost)
  })

  createEffect(
    on(
      () => props.renameRequestRevision?.() ?? 0,
      (rev) => {
        if (rev > 0 && primary) {
          props.onFocusPane()
          openRename()
        }
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => [currentDirectory(), captureApiAuthority().revision] as const,
      ([directory], previous) => {
        if (previous) pendingBinding = undefined
        setOperationFailure(undefined)
        setProfiles([])
        if (!directory) {
          ++sessionGeneration
          teardownActiveSession(true)
          setSession(null)
          setStatus("idle")
          clearTab()
          return
        }
        void startSession(selectedProfileID() || props.initialProfileID, pendingBinding ? { kind: "attach", ptyID: pendingBinding } : { kind: "create" })
      },
    ),
  )

  createEffect(() => {
    if (props.active() && props.focused) {
      fitScheduler.schedule()
      queueMicrotask(() => {
        if (!disposed && props.focused && !searchOpen() && !renaming()) terminal?.focus()
      })
    } else {
      setHistoryOpen(false)
    }
  })

  onCleanup(() => {
    disposed = true
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
    fitScheduler.cancel()
    // The dock owns primary reattachment/close. The split belongs only to this mount.
    teardownActiveSession(!primary)
    capture?.dispose()
    clearTab()
    stopThemeObserver?.()
    resizeObserver?.disconnect()
    searchResultsSub?.dispose()
    dataInputSub?.dispose()
    selectionSub?.dispose()
    scrollSub?.dispose()
    linkProviderSub?.dispose()
    terminal?.dispose()
    terminal = undefined
    fitAddon = undefined
    searchAddon = undefined
  })

  const statusLabel = createMemo(() => {
    const current = status()
    if (current === "running") return t("terminal.status.running")
    if (current === "starting") return t("terminal.status.starting")
    if (current === "exited") {
      const code = exitCode()
      return code === null ? t("terminal.status.exited") : t("terminal.status.exited_code", { code })
    }
    if (current === "missing") return t("terminal.status.missing")
    if (current === "disconnected") return t("terminal.status.disconnected")
    if (current === "error") return t("terminal.status.error")
    return t("terminal.status.idle")
  })

  const bindings = {
    get capture() {
      return capture
    },
    get viewportHost() {
      return viewportHost
    },
    set viewportHost(value: typeof viewportHost) {
      viewportHost = value
    },
    get searchInputRef() {
      return searchInputRef
    },
    set searchInputRef(value: typeof searchInputRef) {
      searchInputRef = value
    },
    get renameInputRef() {
      return renameInputRef
    },
    set renameInputRef(value: typeof renameInputRef) {
      renameInputRef = value
    },
    get terminal() {
      return terminal
    },
    get searchAddon() {
      return searchAddon
    },
    get activeSessionRef() {
      return activeSessionRef
    },
  }
  return {
    primary,
    blocks,
    historyOpen,
    setHistoryOpen,
    operationFailure,
    profiles,
    selectedProfileID,
    customTitle,
    setCustomTitle,
    renaming,
    setRenaming,
    renameDraft,
    setRenameDraft,
    status,
    exitCode,
    errorDetails,
    errorSummary,
    searchOpen,
    searchQuery,
    setSearchQuery,
    searchCaseSensitive,
    setSearchCaseSensitive,
    searchRegex,
    setSearchRegex,
    hasSelection,
    scrolledUp,
    setScrolledUp,
    adjustTerminalFontSize,
    resetTerminalFontSize,
    runCommandInTerminal,
    copiedSelection,
    currentDirectory,
    shortDirectory,
    activeProfile,
    resolvedTitle,
    searchStatusText,
    openRename,
    commitRename,
    sendTerminalToChat,
    outputOwner,
    copyTerminalSelection,
    startSession, retrySession, truncationNotice,
    runSearch,
    toggleSearch,
    statusLabel,
    bindings,
  }
}
