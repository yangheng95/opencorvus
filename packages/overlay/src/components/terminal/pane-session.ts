import type { PtyStreamEnd } from "@opencorvus-ai/transport-protocol"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { showAppDialog } from "../../services/app-dialog"
import { copyText } from "../../services/clipboard"
import { recordDetectedPorts } from "../../services/detected-ports"
import { formatErrorDetails } from "../../services/diagnostics"
import {
  createPtySession, lookupTerminalSession, resolveTerminalIntent, retainedTerminalState, terminalOutputRange, type TerminalIntent,
  terminalReceipt, loadTerminalProfiles, openPtyOutputStream, removePtySession,
  renamePtySession, resolveTerminalWindowsPty, ownsTerminalInput, ownsTerminalCommands, terminalCommandSnapshot, terminalOutputOwner, terminalStreamOutcome, type TerminalLaunch,
  type PtySessionInfo,
} from "../../services/pty"
import {
  cleanTerminalOutputForCopy, formatTerminalContextForChat, sendContextToChat,
} from "../../services/right-dock-chat-bridge"
import { AppLog } from "../../utils/log"
import { t } from "../../utils/i18n"
import {
  resolveTerminalChatQuote,
  shouldTerminateTerminalOnRetire,
  type TerminalChatQuoteMode,
} from "../../utils/terminal-quote"
import { createTerminalLineScanner, extractLocalServersFromText } from "../../utils/terminal-ports"
import { readRecentTerminalBufferText, type TerminalPaneProps } from "./model"
import { createPaneState } from "./pane-state"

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
  const state = createPaneState(props, retrySession)
  const {
    primary, pane, blocks, setBlocks, historyOpen, setHistoryOpen, clearPorts, clearTab, operationFailure,
    setOperationFailure, publishReceipt, profiles, setProfiles, selectedProfileID, setSelectedProfileID,
    customTitle, setCustomTitle, renaming, setRenaming, renameDraft, setRenameDraft, setSession,
    status, setStatus, setOutputRange, truncationNotice, exportOutput, exitCode, setExitCode, errorDetails,
    setErrorDetails, setErrorKey, errorSummary, enqueueInput, beginLaunch, prepareDirectory, flushPendingInput, resetInput, captureFocusOwner,
    restoreTerminalFocus, setSearchResults, search, hasSelection, setHasSelection, handleSelectionChange, scrolledUp, setScrolledUp,
    adjustTerminalFontSize, resetTerminalFontSize, runCommandInTerminal, copiedSelection, setCopiedSelection,
    currentDirectory, shortDirectory, activeProfile, resolvedTitle, paneDisplayTitle, publishTabState, updateScrollState,
    applyTerminalTheme, scheduleRemoteResize, fitScheduler, resetTerminalOutput, teardownActiveSession,
  } = state

  function openRename() {
    const generation = ++state.renameGeneration
    setRenameDraft(resolvedTitle())
    setRenaming(true)
    const owns = captureFocusOwner()
    queueMicrotask(() => {
      if (!owns() || generation !== state.renameGeneration || !renaming()) return
      if (pane.renameInputRef?.isConnected) {
        pane.renameInputRef.focus({ preventScroll: true })
        pane.renameInputRef.select()
      }
    })
  }

  async function finishRename(intent: "submit" | "blur" | "cancel") {
    if (!renaming() || state.disposed) return
    const owns = captureFocusOwner()
    const nextTitle = renameDraft().trim()
    const target = state.activeSessionRef
    const generation = state.renameGeneration
    // Claim the editor before removing its input. A resulting blur cannot resubmit.
    setRenaming(false)
    if (intent !== "blur" && props.active() && props.focused && target && !target.exited &&
        state.activeSessionRef === target && isApiAuthorityCurrent(target.authority)) restoreTerminalFocus(owns)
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
      state.disposed ||
      generation !== state.renameGeneration ||
      state.activeSessionRef !== target ||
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
    if (status() === "error") return
    return terminalOutputOwner(state.activeSessionRef, state.sessionGeneration, currentDirectory())
  }

  function sendTerminalToChat(mode: TerminalChatQuoteMode = "auto") {
    const owner = outputOwner()
    if (!owner) return
    const selection = pane.terminal?.hasSelection() ? pane.terminal.getSelection() : ""
    const quote = resolveTerminalChatQuote({
      mode,
      selection,
      recentOutput: readRecentTerminalBufferText(pane.terminal),
    })
    const formatted = formatTerminalContextForChat({
      title: resolvedTitle(),
      directory: owner.directory,
      exitCode: status() === "exited" ? exitCode() : undefined,
      text: exportOutput(quote.text),
      fromSelection: quote.fromSelection,
    })
    if (formatted) {
      sendContextToChat(formatted)
      if (quote.fromSelection) pane.terminal?.clearSelection()
    }
  }

  function copyTerminalSelection() {
    if (!outputOwner()) return
    const selection = pane.terminal?.hasSelection() ? pane.terminal.getSelection() : ""
    const fromSelection = Boolean(selection)
    const text = fromSelection ? selection : cleanTerminalOutputForCopy(readRecentTerminalBufferText(pane.terminal), 80)
    if (!text) return
    const generation = state.sessionGeneration
    const owns = captureFocusOwner()
    void terminalReceipt("copy", () => copyText(exportOutput(text))).then((receipt) => {
      if (state.disposed || generation !== state.sessionGeneration) return
      publishReceipt(receipt)
      if (receipt.status === "failed") return
      setCopiedSelection(true)
      if (state.copyFeedbackTimer) clearTimeout(state.copyFeedbackTimer)
      state.copyFeedbackTimer = setTimeout(() => setCopiedSelection(false), 1600)
      if (fromSelection) pane.terminal?.clearSelection()
      restoreTerminalFocus(owns)
    })
  }

  function retrySession() {
    if (status() === "running" && state.activeSessionRef) {
      setErrorKey("")
      setErrorDetails("")
      flushPendingInput(true)
      return Promise.resolve(state.activeSessionRef)
    }
    const intent: TerminalIntent = status() === "disconnected" && state.activeSessionRef
      ? { kind: "reconnect", launch: state.activeSessionRef }
      : state.pendingBinding ? { kind: "attach", ptyID: state.pendingBinding } : { kind: "create" }
    return startSession(selectedProfileID() || undefined, intent)
  }

  function retainOutput(outcome: Parameters<typeof retainedTerminalState>[2]) {
    const next = retainedTerminalState(state.activeSessionRef, state.sessionGeneration, outcome)
    state.activeSessionRef = next.owner
    setStatus(next.status)
    if (next.status !== "starting") resetInput()
    return next.status
  }

  function missingSession(ptyID: string) {
    state.pendingBinding = ptyID
    clearPorts()
    retainOutput("confirmed_missing")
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
      state.pendingBinding = undefined
      setOutputRange(undefined)
    }
    const reconnect = intent.kind === "reconnect" ? intent.launch : undefined
    if (
      reconnect &&
      (reconnect !== state.activeSessionRef ||
        reconnect.exited ||
        reconnect.directory !== directory ||
        !isApiAuthorityCurrent(reconnect.authority))
    )
      return
    const generation = ++state.sessionGeneration
    const authority = captureApiAuthority()
    const doc = pane.root?.ownerDocument ?? document
    const activeBefore = doc.activeElement
    const hadPaneFocus = Boolean(
      activeBefore &&
        (pane.root?.contains(activeBefore) ||
          props.toolbar.contains(activeBefore) ||
          (props.focused && props.panelContainsFocus?.())),
    )
    const owns = () =>
      !state.disposed &&
      generation === state.sessionGeneration &&
      isApiAuthorityCurrent(authority) &&
      currentDirectory() === directory
    const canRestoreLaunchFocus = () => {
      if (!hadPaneFocus || !owns() || !props.active() || !props.focused || !pane.root?.isConnected) return false
      const focus = doc.activeElement
      return (
        !focus ||
        focus === doc.body ||
        !focus.isConnected ||
        pane.root.contains(focus) ||
        props.toolbar.contains(focus)
      )
    }
    const focusRetryAction = () => {
      if (!hadPaneFocus) return
      queueMicrotask(() => {
        if (!canRestoreLaunchFocus()) return
        pane.root?.querySelector<HTMLElement>('[data-ui="terminal-error-retry"]')?.focus({ preventScroll: true })
      })
    }
    const focusRunningTerminal = () => {
      if (!hadPaneFocus) return
      queueMicrotask(() => {
        if (!canRestoreLaunchFocus() || renaming() || search.searchOpen()) return
        pane.terminal?.focus()
      })
    }
    if (reconnect) {
      state.startController?.abort()
      state.outputStream?.close("consumer-dispose")
      state.outputStream = undefined
      resetInput()
      retainOutput("checking")
    } else {
      teardownActiveSession(true)
      beginLaunch(props.initialRelativeDirectory)
    }
    const controller = new AbortController()
    state.startController = controller
    if (!reconnect) setStatus("starting")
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
          focusRetryAction()
          return
        }
        if (outcome.kind === "read_failed") {
          const next = retainOutput(outcome.kind)
          setErrorKey("terminal.lookup_failed")
          setErrorDetails(formatErrorDetails(outcome.error))
          publishTabState(next)
          focusRetryAction()
          return
        }
        state.pendingBinding = undefined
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
        exited: boundSession.status === "exited",
      }
      state.activeSessionRef = sessionRef
      setSession(boundSession)
      if (!customTitle() && boundSession.title) setCustomTitle(boundSession.title)
      if (primary)
        props.onSessionBound?.({
          ptyID: boundSession.id,
          title: customTitle() || boundSession.title,
          profileID: defaultProfileID,
        })
      if (sessionRef.exited) {
        retainOutput("exited")
        publishTabState("exited")
        return
      }
      if (!reconnect) {
        setStatus("running")
        publishTabState("running")
        flushPendingInput()
      }
      if (pane.terminal) {
        const icon = availableProfiles.find((item) => item.id === defaultProfileID)?.icon
        pane.terminal.options.windowsPty = resolveTerminalWindowsPty({
          command: boundSession.command,
          cwd: boundSession.cwd,
          profileIcon: icon,
        })
      }
      fitScheduler.schedule()
      focusRunningTerminal()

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
        if (!owns() || sessionRef.exited || sessionRef !== state.activeSessionRef) return
        const outcome = terminalStreamOutcome(event, remoteStatus)
        if (outcome.status === "exited") {
          sessionRef.exited = true
          resetInput()
          endCapture()
          setErrorKey("")
          setErrorDetails("")
          setExitCode(outcome.exitCode)
        } else {
          if (status() === "disconnected") return
          setErrorKey("terminal.stream_error")
          void lookupTerminalSession(directory, sessionRef.ptyID, authority).then((result) => {
            if (!owns() || state.activeSessionRef !== sessionRef || sessionRef.exited) return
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
      let awaitingReplay = Boolean(reconnect)
      state.outputStream = openPtyOutputStream({
        directory,
        ptyID: boundSession.id,
        cursor: 0,
        authority,
        onOpen: () => {
          if (!owns() || state.activeSessionRef !== sessionRef || sessionRef.exited) return
          if (reconnect) {
            setStatus("running")
            publishTabState("running")
          }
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
          focusRunningTerminal()
          prepareDirectory(availableProfiles.find((item) => item.id === defaultProfileID)?.icon)
        },
        onEvent: (event) => {
          if (!owns() || state.activeSessionRef !== sessionRef || sessionRef.exited || status() === "disconnected") return
          // The host sends retained data first, then the replay cursor (also for an empty buffer).
          if (awaitingReplay && (event.type === "data" || event.type === "cursor")) {
            awaitingReplay = false
            resetTerminalOutput()
          }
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
      const next = retainOutput("read_failed")
      setErrorKey(next === "disconnected" ? "terminal.stream_error" : "terminal.start_failed")
      setErrorDetails(formatErrorDetails(error))
      publishTabState(next)
    } finally {
      if (state.startController === controller) state.startController = undefined
    }
  }

  function updateSession() {
    if (state.disposed) return
    void startSession(selectedProfileID() || props.initialProfileID, state.pendingBinding ? { kind: "attach", ptyID: state.pendingBinding } : { kind: "create" })
  }

  function retireSession() {
    ++state.sessionGeneration
    state.pendingBinding = undefined
    if (state.copyFeedbackTimer) clearTimeout(state.copyFeedbackTimer)
    fitScheduler.cancel()
    // The dock owns final primary closure across project switches and tab unmount.
    // Only ephemeral non-primary split panes terminate their remote PTY on retire.
    teardownActiveSession(shouldTerminateTerminalOnRetire(primary))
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
    state.disposed = true
    retireSession()
    pane.capture?.dispose()
  }

  const currentSession = () => state.activeSessionRef
  const ownsInput = (target: TerminalLaunch) => !state.disposed && status() === "running" &&
    ownsTerminalInput(target, state.activeSessionRef, state.sessionGeneration)

  let replaceOccurrence = 0
  async function replaceSession(
    requestedProfileID: string | undefined,
    options?: { clearCustomTitle?: boolean },
  ): Promise<TerminalLaunch | undefined> {
    const occurrence = ++replaceOccurrence
    const current = () => !state.disposed && occurrence === replaceOccurrence
    while (current()) {
      const snapshot = terminalCommandSnapshot(props.tabID, props.paneIndex)
      if (snapshot.length) {
        const title = resolvedTitle()
        const result = await showAppDialog({
          kind: "warning",
          title: t("terminal.close_running_title"),
          message: snapshot.map(({ command }) => t("terminal.close_running_message", { title, command })).join("\n\n"),
          cancel: true,
          okLabel: t("terminal.close_running_confirm"),
          okTone: "danger",
          openingGuard: current,
        })
        if (!result.confirmed || !current()) return
        if (!ownsTerminalCommands(props.tabID, snapshot, props.paneIndex)) continue
      }
      if (options?.clearCustomTitle) setCustomTitle("")
      return startSession(requestedProfileID, { kind: "create" })
    }
    return
  }

  return {
    pane, updateSession: createTerminalBinding(updateSession, retireSession), disposeSession, captureFocusOwner, restoreTerminalFocus, currentSession, ownsInput, primary, blocks, setBlocks,
    historyOpen, setHistoryOpen, operationFailure, publishReceipt, profiles, selectedProfileID, customTitle,
    setCustomTitle, renaming, renameDraft, setRenameDraft, status, truncationNotice, exitCode, errorDetails,
    errorSummary, enqueueInput, setSearchResults, search, hasSelection, setHasSelection, handleSelectionChange, scrolledUp, setScrolledUp,
    adjustTerminalFontSize, resetTerminalFontSize, runCommandInTerminal, copiedSelection, currentDirectory,
    shortDirectory, activeProfile, resolvedTitle, paneDisplayTitle, updateScrollState, applyTerminalTheme, fitScheduler, openRename,
    finishRename, outputOwner, sendTerminalToChat, copyTerminalSelection, retrySession, startSession, replaceSession,
  }
}
