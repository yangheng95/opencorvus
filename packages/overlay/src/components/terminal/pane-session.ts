import type { PtyStreamEnd } from "@opencorvus-ai/transport-protocol"
import type { FitAddon } from "@xterm/addon-fit"
import type { SearchAddon } from "@xterm/addon-search"
import type { Terminal } from "@xterm/xterm"
import { createEffect, createMemo, createSignal } from "solid-js"
import {
  ApiAuthorityChangedError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "../../services/api"
import { copyText } from "../../services/clipboard"
import { clearDetectedPortsForTerminal, recordDetectedPorts } from "../../services/detected-ports"
import type { captureTerminalCommands } from "../../services/terminal-command-capture"
import { formatErrorDetails } from "../../services/diagnostics"
import {
  clearTerminalTabState,
  createPtySession,
  lookupTerminalSession,
  resolveTerminalIntent,
  terminalOutputRange,
  type TerminalIntent,
  type TerminalOutputRange,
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
  type PtySessionInfo,
  type TerminalProfileInfo,
} from "../../services/pty"
import {
  cleanTerminalOutputForCopy,
  formatTerminalContextForChat,
  sendContextToChat,
} from "../../services/right-dock-chat-bridge"
import type { StreamHandle } from "../../services/host-transport"
import { AppLog } from "../../utils/log"
import { resolveTerminalTheme } from "../../services/theme"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { t } from "../../utils/i18n"
import { createTerminalLineScanner, extractLocalServersFromText } from "../../utils/terminal-ports"
import type { TerminalCommandBlock } from "../../utils/terminal-shell-integration"
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  sharedTerminalFontSize,
  setSharedTerminalFontSize,
  readRecentTerminalBufferText,
  type TerminalPaneProps,
} from "./model"
import { createTerminalInput } from "./input"
import { createTerminalSearch } from "./search"

/** Track authority even before the first activation. A retained tab may still
 * have an attachment from its original connection while it is hidden. */
export function createTerminalBinding(start: (directory: string) => void, retire: () => void) {
  let scope: { directory: string; revision: number } | undefined
  let bound = false
  return ([active, directory, revision]: readonly [boolean, string, number]) => {
    if (scope && (scope.directory !== directory || scope.revision !== revision)) {
      bound = false
      retire()
    }
    scope = { directory, revision }
    if (!active || !directory || bound) return
    bound = true
    start(directory)
  }
}

export function createPaneSession(props: TerminalPaneProps) {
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
    if (primary) clearTerminalTabState(props.tabID)
  }
  let outputStream: StreamHandle | undefined
  let startController: AbortController | undefined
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
  const { enqueueInput, resetInput } = createTerminalInput({
    activeSession: () => activeSessionRef,
    disposed: () => disposed,
    running: () => status() === "running",
    onError(error) {
      setErrorKey("terminal.stream_error")
      setErrorDetails(formatErrorDetails(error))
    },
  })
  function captureFocusOwner() {
    const generation = sessionGeneration
    const original = document.activeElement
    return () => {
      const focus = document.activeElement
      return !disposed && generation === sessionGeneration && props.active() && props.focused &&
        !!pane.root?.isConnected && (focus === document.body || pane.root.contains(focus) || props.toolbar.contains(focus)) &&
        (focus === original || focus === document.body || pane.viewportHost?.contains(focus) === true)
    }
  }

  function restoreTerminalFocus(owns = captureFocusOwner()) {
    if (owns() && !renaming() && !search.searchOpen()) pane.terminal?.focus()
  }

  const { setSearchResults, ...search } = createTerminalSearch({
    viewport: () => pane.viewportHost,
    addon: () => pane.searchAddon,
    input: () => pane.searchInputRef,
    captureFocusOwner, restoreTerminalFocus,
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
    if (!target || !pane.terminal || status() !== "running") return
    const cols = pane.terminal.cols
    const rows = pane.terminal.rows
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
    if (disposed || !pane.terminal || !pane.fitAddon || !pane.viewportHost) return
    if (!props.active()) return
    const rect = pane.viewportHost.getBoundingClientRect()
    if (rect.width < 24 || rect.height < 24) return
    const prevCols = pane.terminal.cols
    const prevRows = pane.terminal.rows
    try {
      pane.fitAddon.fit()
    } catch {
      return
    }
    if (pane.terminal.cols !== prevCols || pane.terminal.rows !== prevRows) {
      scheduleRemoteResize()
    }
  })

  function resetTerminalOutput() {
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
    resetTerminalOutput()
    clearPorts()
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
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

  function openRename() {
    const generation = ++renameGeneration
    setRenameDraft(resolvedTitle())
    setRenaming(true)
    const owns = captureFocusOwner()
    queueMicrotask(() => {
      if (!owns() || generation !== renameGeneration || !renaming()) return
      if (pane.renameInputRef?.isConnected) {
        pane.renameInputRef.focus({ preventScroll: true })
        pane.renameInputRef.select()
      }
    })
  }

  async function finishRename(intent: "submit" | "blur" | "cancel") {
    if (!renaming() || disposed) return
    const nextTitle = renameDraft().trim()
    const target = activeSessionRef
    const generation = renameGeneration
    // Claim the editor before removing its input. A resulting blur cannot resubmit.
    setRenaming(false)
    if (intent !== "blur" && props.active() && props.focused && target && !target.exited &&
        activeSessionRef === target && isApiAuthorityCurrent(target.authority)) restoreTerminalFocus()
    if (intent === "cancel" || !nextTitle || nextTitle === resolvedTitle()) return
    if (!target || target.exited || !isApiAuthorityCurrent(target.authority)) {
      setOperationFailure({ operation: "rename", error: t("terminal.stream_error") })
      return
    }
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
  }

  function outputOwner() {
    if (status() === "starting" || status() === "error") return
    return terminalOutputOwner(activeSessionRef, sessionGeneration, currentDirectory())
  }

  function sendTerminalToChat() {
    const owner = outputOwner()
    if (!owner) return
    const selection = pane.terminal?.hasSelection() ? pane.terminal.getSelection() : ""
    const fromSelection = Boolean(selection.trim())
    const text = fromSelection ? selection : readRecentTerminalBufferText(pane.terminal)
    const formatted = formatTerminalContextForChat({
      title: resolvedTitle(),
      directory: owner.directory,
      exitCode: status() === "exited" ? exitCode() : undefined,
      text: exportOutput(text),
      fromSelection,
    })
    if (formatted) {
      sendContextToChat(formatted)
      if (fromSelection) pane.terminal?.clearSelection()
    }
  }

  function copyTerminalSelection() {
    if (!outputOwner()) return
    const selection = pane.terminal?.hasSelection() ? pane.terminal.getSelection() : ""
    const fromSelection = Boolean(selection)
    const text = fromSelection ? selection : cleanTerminalOutputForCopy(readRecentTerminalBufferText(pane.terminal), 80)
    if (!text) return
    const generation = sessionGeneration
    const owns = captureFocusOwner()
    void terminalReceipt("copy", () => copyText(exportOutput(text))).then((receipt) => {
      if (disposed || generation !== sessionGeneration) return
      publishReceipt(receipt)
      if (receipt.status === "failed") return
      setCopiedSelection(true)
      if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
      copyFeedbackTimer = setTimeout(() => setCopiedSelection(false), 1600)
      if (fromSelection) pane.terminal?.clearSelection()
      restoreTerminalFocus(owns)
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
      startController?.abort()
      resetTerminalOutput()
      outputStream?.close("consumer-dispose")
      outputStream = undefined
      resetInput()
    } else teardownActiveSession(true)
    const controller = new AbortController()
    startController = controller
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
        const listed = await loadTerminalProfiles(directory, { authority, signal: controller.signal })
        if (!owns() || controller.signal.aborted) return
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
        pane.terminal?.write("", () => {
          if (owns()) pane.capture?.finish()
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
          if (pane.fitAddon && pane.viewportHost) {
            const rect = pane.viewportHost.getBoundingClientRect()
            if (rect.width >= 24 && rect.height >= 24) {
              try {
                pane.fitAddon.fit()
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
            pane.terminal?.write(event.data, () => {
              if (!owns()) return
              pane.capture?.afterWrite()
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
      if (
        !owns() ||
        controller.signal.aborted ||
        error instanceof ApiAuthorityChangedError ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return
      }
      resetTerminalOutput()
      const next = activeSessionRef ? "disconnected" : "error"
      setStatus(next)
      setErrorKey(next === "disconnected" ? "terminal.stream_error" : "terminal.start_failed")
      setErrorDetails(formatErrorDetails(error))
      publishTabState(next)
    } finally {
      if (startController === controller) startController = undefined
    }
  }

  function updateSession() {
    if (disposed) return
    void startSession(selectedProfileID() || props.initialProfileID, pendingBinding ? { kind: "attach", ptyID: pendingBinding } : { kind: "create" })
  }

  function retireSession() {
    ++sessionGeneration
    pendingBinding = undefined
    sentInitialDirectory = false
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
    fitScheduler.cancel()
    // The dock owns final primary closure. A reusable pane only retires its binding.
    teardownActiveSession(!disposed || !primary)
    setSession(null)
    setProfiles([])
    setHistoryOpen(false)
    setOperationFailure(undefined)
    setExitCode(null)
    setErrorKey("")
    setErrorDetails("")
    setStatus("idle")
    clearTab()
  }

  function disposeSession() {
    disposed = true
    retireSession()
    pane.capture?.dispose()
  }

  const currentSession = () => activeSessionRef
  const ownsInput = (target: TerminalLaunch) => !disposed && ownsTerminalInput(target, activeSessionRef, sessionGeneration)

  return {
    pane, updateSession: createTerminalBinding(updateSession, retireSession), disposeSession, captureFocusOwner, restoreTerminalFocus, currentSession, ownsInput, primary, blocks, setBlocks,
    historyOpen, setHistoryOpen, operationFailure, publishReceipt, profiles, selectedProfileID, customTitle,
    setCustomTitle, renaming, renameDraft, setRenameDraft, status, truncationNotice, exitCode, errorDetails,
    errorSummary, enqueueInput, setSearchResults, search, hasSelection, setHasSelection, scrolledUp, setScrolledUp,
    adjustTerminalFontSize, resetTerminalFontSize, runCommandInTerminal, copiedSelection, currentDirectory,
    shortDirectory, activeProfile, resolvedTitle, updateScrollState, applyTerminalTheme, fitScheduler, openRename,
    finishRename, outputOwner, sendTerminalToChat, copyTerminalSelection, retrySession, startSession,
  }
}
