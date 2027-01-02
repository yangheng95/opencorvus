import {
  type WorkLedgerSelectionRead,
  readWorkLedgerSelection,
  workLedgerPresentationStatus,
  type WorkLedgerItemRow,
  workLedgerSessionExecution,
  workLedgerProjects, promotedLauncherDirectory,
} from "../services/work-ledger"
import { createSignal, createMemo, createEffect, onCleanup, createResource, on } from "solid-js"
import type { FileEditorTextShortcuts } from "../components/FileEditorPane"
import {
  rightDockActiveTab, rightDockTabs, neutralBrowserTab, closeRightDockSplit, rightDockOpen, openRightDockTab,
  updateRightDockTab, selectRightDockTab, setRightDockSplitRatio, openRightDockSplitTab, setRightDockVisible,
  setRightDockExpanded, rightDockExpanded, rightDockActiveTabID, rightDockSplitTabID, rightDockSplitRatio,
} from "../store/right-dock"
import { activeDirectory, ownsWorkspaceSelection } from "../services/workspace"
import { appStore } from "../store/app"
import { settingsStore } from "../store/settings"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { stopSSE } from "../services/sse"
import { createRightDockController } from "../services/right-dock-controller"
import { randomUUID } from "../utils/random-id"
import {
  setBrowserPreviewTabUrls, browserPreviewTabUrls, browserPreviewTabModes, setBrowserPreviewTabModes, primaryWorkspaceSurface, refreshWorkLedgerViews,
  composerIntent, panelComposerDraftKey, setSelectedForkSourceSessionID, launcherHomeActive, waitingForComposerOwner,
} from "./composer-runtime"
import { openNewTerminalTab, presentRightDockPanel } from "./dock"
import {
  openSourceFileEditor, openFileEditor, activeFileTabID, selectFileTab, fileTargetForTab, selectedFileTarget,
  requestOpenFileDiskCheck, fileEditorReserved,
} from "../services/file-workbench"
import { serializeRightDockSnapshot } from "../services/right-dock-persistence"
import { terminalTabState } from "../services/pty"
import { createTaskBrowserPreviewRead } from "../services/browser-preview-target-read"
import {
  activeBrowserPreviewTaskID,
  boardStore,
  activeTaskID,
  activeSessionID,
  isTaskInterruptable,
} from "../store/board"
import type { ChatComposerProps, ComposerStopAction } from "../components/ChatComposer"
import { productPillarFromConversationExperience } from "@opencorvus-ai/transport-protocol"
import {
  conversationSourceExperience,
  readStandaloneConversationSelection,
} from "../services/conversation-session"
import { projectDirectoryKey } from "../utils/project-directory"
import { setTurnForkEnabled } from "../services/session-fork"
import { dialogStore } from "../store/dialog"
import { archiveRowKey } from "../services/archive-row-key"
import type { WorkspaceSettingsDismissal } from "./navigation"
import { closeConfigDialog, closeConfigDialogWithoutReturnFocus } from "../services/config-dialog-control"
import { closeArtifactWorkspace } from "../utils/top-layer"
import { runUserNavigation, runMainAsync } from "./diagnostics"
import { selectWorkLedgerProject, selectWorkLedgerTask, openWorkLedgerMission, openWorkLedgerChat } from "./work-ledger-actions"
import { foregroundStop, messageStore } from "../store/messages"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import { runningConversationInputs } from "../utils/agent-activity"
import { composerStopScope, createComposerStopOwner } from "../services/composer-stop"
import { captureTranscriptActionFollow } from "../utils/dom-utils"
import {
  stopChatRequest,
  canComposeChat,
  clearComposerStopIssue,
  composerStopIssue,
  setComposerStopIssue,
} from "../services/chat"
import { cancelTask } from "../services/task"
import { taskOwningDirectory } from "../services/task-directory"
import { abortMission } from "../services/mission"
import { archivedWorkCopyKeys } from "../utils/work-item-copy"
import { t } from "../utils/i18n"
import { registerRightDockChatComposerBridge, appendToDraftText } from "../services/right-dock-chat-bridge"
import { acceptComposerAttachment } from "../services/composer-attachment-acceptance"
import { rightDockArtifactByTabID, restoreInteractiveArtifactInRightDock } from "../services/right-dock-artifact"
import { workspaceLocationFromSearch } from "../services/workspace-location"
import { setComposerDraft, composerDraftText } from "../services/composer-draft"

export function createSelectionState() {
  // A conversion in another window moves the project while this launcher is open.
  createEffect(on(
    () => ({ projects: workLedgerProjects(), authority: captureApiAuthority() }),
    ({ projects }, previous) => {
      if (!previous || !isApiAuthorityCurrent(previous.authority) || !appStore.connected ||
          boardStore.selectedSource || boardStore.taskSwitching || fileEditorReserved() ||
          dialogStore.config.open || primaryWorkspaceSurface() !== "conversation" || !launcherHomeActive()) return
      const destination = promotedLauncherDirectory(activeDirectory(), previous.projects, projects)
      if (destination) void runUserNavigation("project.promotion", () => selectWorkLedgerProject(destination))
    },
  ))

  const [fileTextShortcutsByTabID, setFileTextShortcutsByTabID] = createSignal<Record<string, FileEditorTextShortcuts>>(
    {},
  )
  const activeFileTextShortcuts = () => {
    const active = rightDockActiveTab()
    return active?.panel === "file" ? fileTextShortcutsByTabID()[active.id] : undefined
  }

  const dockProject = createMemo(() => {
    const directory = activeDirectory().trim()
    // An accepted global launcher is distinct from the uninitialized startup directory.
    if (appStore.connected && (directory || settingsStore.directoryEpoch > 0))
      return { directory, serverUrl: settingsStore.serverUrl, authority: captureApiAuthority() }
  })
  const currentDockSessionID = (): string => {
    const active = activeSessionID()
    if (active) return active
    if (typeof window === "undefined") return ""
    try {
      const loc = workspaceLocationFromSearch(window.location.search)
      return loc && (loc.kind === "conversation" || loc.kind === "mission") ? loc.sessionID : ""
    } catch {
      return ""
    }
  }

  const dockPersistence = createRightDockController({
    canRestore: () => rightDockTabs().every(neutralBrowserTab),
    openTab(item, scope) {
      if (item.kind === "panel") {
        openRightDockTab(
          { id: item.panel, panel: item.panel, ...(item.pinned ? { pinned: true } : {}) },
          { reveal: false },
        )
        return item.panel
      } else if (item.kind === "side-chat") {
        if (item.sessionID !== currentDockSessionID()) return null
        openRightDockTab(
          { id: "side-chat", panel: "side-chat", ...(item.pinned ? { pinned: true } : {}) },
          { reveal: false },
        )
        return "side-chat"
      } else if (item.kind === "artifact") {
        if (item.sessionID !== currentDockSessionID()) return null
        const id = restoreInteractiveArtifactInRightDock({
          sessionID: item.sessionID,
          artifactID: item.artifactID,
          directory: scope.directory,
          title: item.title,
          part: item.part,
          iconName: item.iconName,
          authority: scope.authority,
        })
        if (!id) return null
        openRightDockTab(
          { id, panel: "artifact", ...(item.pinned ? { pinned: true } : {}) },
          { reveal: false },
        )
        return id
      } else if (item.kind === "browser") {
        if (item.pinned && !item.taskPreview) {
          const retained = rightDockTabs().find(tab => neutralBrowserTab(tab) &&
            (browserPreviewTabUrls()[tab.id] ?? tab.initialUrl) === item.url &&
            (browserPreviewTabModes()[tab.id] ?? tab.initialBrowserMode) === item.mode)
          if (retained) return retained.id
        }
        const id = item.taskPreview ? "browser" : `browser:${randomUUID()}`
        if (item.url && !item.taskPreview) {
          setBrowserPreviewTabUrls((current) => ({ ...current, [id]: item.url! }))
        }
        if (item.mode) {
          setBrowserPreviewTabModes((current) => ({ ...current, [id]: item.mode! }))
        }
        openRightDockTab(
          {
            id,
            panel: "browser",
            ...(item.url ? { initialUrl: item.url } : {}),
            ...(item.mode ? { initialBrowserMode: item.mode } : {}),
            ...(item.taskPreview ? { taskPreview: true as const } : {}),
            ...(item.pinned ? { pinned: true } : {}),
          },
          { reveal: false },
        )
        return id
      } else {
        const id = `terminal:${randomUUID()}`
        openNewTerminalTab(id, item.profileID, {
          ptyID: item.ptyID,
          title: item.title,
          pinned: item.pinned,
          reveal: false,
        })
        return id
      }
    },
    openFile: (item, scope) =>
      item.sourceAbsolutePath
        ? openSourceFileEditor(item.sourceAbsolutePath, scope, undefined, undefined, { passive: true })
        : openFileEditor(item.path, scope, undefined, { passive: true }),
    registerFile(item) {
      const id = activeFileTabID()
      if (id) {
        openRightDockTab({ id, panel: "file", pinned: item.pinned }, { reveal: false })
        if (item.pinned) updateRightDockTab(id, { pinned: true })
      }
      return id
    },
    restoreLayout(saved, active, split) {
      closeRightDockSplit()
      if (active) {
        selectRightDockTab(active)
        if (active.startsWith("file:")) selectFileTab(active)
      }
      if (split) {
        if (saved.splitRatio !== undefined) setRightDockSplitRatio(saved.splitRatio)
        openRightDockSplitTab(split)
      }
      setRightDockVisible(saved.open)
      setRightDockExpanded(saved.open && saved.expanded)
    },
  })
  createEffect(() => {
    void dockPersistence.select(dockProject())
  })
  createEffect(() => {
    const project = dockProject()
    if (!project?.directory) return
    dockPersistence.schedule(
      project,
      serializeRightDockSnapshot({
        open: rightDockOpen(),
        expanded: rightDockExpanded(),
        activeTabID: rightDockActiveTabID(),
        splitTabID: rightDockSplitTabID(),
        splitRatio: rightDockSplitRatio(),
        tabs: rightDockTabs(),
        activeSessionID: currentDockSessionID() || undefined,
        fileTargetForTab,
        browserUrlForTab: (tabID) => browserPreviewTabUrls()[tabID],
        browserModeForTab: (tabID) => browserPreviewTabModes()[tabID],
        terminalInfoForTab: (tabID) => terminalTabState(tabID),
        artifactEntryForTab: rightDockArtifactByTabID,
      }),
    )
  })
  onCleanup(dockPersistence.dispose)
  const taskBrowserPreview = createTaskBrowserPreviewRead(() => {
    const taskID = activeBrowserPreviewTaskID()
    const directory = activeDirectory().trim()
    if (!taskID || !directory || !appStore.connected || boardStore.taskSwitching) return undefined
    return { taskID, directory, authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch }
  })
  let previewPresentationScope: ReturnType<typeof taskBrowserPreview.scope>
  let previewBaselineAccepted = false
  const seenReadyTargets = new Set<string>()
  createEffect(() => {
    const scope = taskBrowserPreview.scope()
    if (scope !== previewPresentationScope) {
      previewPresentationScope = scope
      previewBaselineAccepted = false
      seenReadyTargets.clear()
    }
    const target = taskBrowserPreview.target()
    if (!target) return
    const key = target.status === "ready" && target.url ? (target.id ?? target.url) : undefined
    if (!previewBaselineAccepted) {
      previewBaselineAccepted = true
      if (key) seenReadyTargets.add(key)
    } else if (key && !seenReadyTargets.has(key)) {
      seenReadyTargets.add(key)
      presentRightDockPanel("browser")
    }
  })

  const selectionRequest = createMemo(
    () => {
      const source = boardStore.selectedSource
      const authority = captureApiAuthority()
      if (!source || boardStore.taskSwitching || !appStore.connected || !source.directory) return undefined
      const standalone = source.kind === "session" && Boolean(source.standalone)
      return {
        kind: source.kind,
        id: source.id,
        directory: source.directory,
        authority,
        standalone,
        // A surface change can supersede navigation while this record stays selected.
        key: JSON.stringify([authority.revision, source.kind, source.id, source.directory, standalone]),
      }
    },
    undefined,
    { equals: (a, b) => a?.key === b?.key },
  )
  let selectionController: AbortController | undefined
  const [selection, { refetch: refetchSelection }] = createResource<
    WorkLedgerSelectionRead,
    NonNullable<ReturnType<typeof selectionRequest>>
  >(selectionRequest, (request, { value }) => {
    selectionController?.abort()
    selectionController = new AbortController()
    if (request.kind === "session" && request.standalone) {
      return readStandaloneConversationSelection({ ...request, signal: selectionController.signal }, value)
    }
    return readWorkLedgerSelection({ ...request, signal: selectionController.signal }, value)
  })
  const selectionRead = createMemo(() => {
    const current = selection()
    return current && current.key === selectionRequest()?.key ? current : undefined
  })
  const readableSelectedItem = () => selectionRead()?.row ?? null
  const activeComposerContext = (): ChatComposerProps["activeComposerContext"] => {
    const item = readableSelectedItem()
    if (item) {
      return item.kind === "chat"
        ? { kind: item.kind, productPillar: productPillarFromConversationExperience(item.experience) }
        : { kind: item.kind, productPillar: item.productPillar }
    }
    const source = boardStore.selectedSource
    if (!source) return undefined
    if (source.kind === "task") return { kind: "task" }
    if (source.sessionKind !== "conversation") return { kind: "mission" }
    const experience = conversationSourceExperience(source)
    return {
      kind: "chat",
      productPillar: experience ? productPillarFromConversationExperience(experience) : undefined,
    }
  }
  const selectedItem = () => {
    const read = selectionRead()
    return read?.kind === "current" ? read.row : null
  }
  createEffect(() => {
    const item = readableSelectedItem()
    setSelectedForkSourceSessionID(item?.kind === "chat" ? item.fork?.sourceSessionID : undefined)
  })
  onCleanup(() => setSelectedForkSourceSessionID(undefined))
  createEffect(
    on(
      () => {
        const request = selectionRequest()
        const item = selectedItem()
        return request && item
          ? {
              key: request.key,
              epoch: boardStore.selectEpoch,
              authority: request.authority,
              directory: item.directory,
              active: workLedgerPresentationStatus(item) === "active",
            }
          : undefined
      },
      (current, previous) => {
        if (
          !current ||
          !previous ||
          current.key !== previous.key ||
          current.epoch !== previous.epoch ||
          !previous.active ||
          current.active ||
          !isApiAuthorityCurrent(current.authority)
        )
          return
        const file = selectedFileTarget()
        if (
          file &&
          !file.sourceAbsolutePath &&
          projectDirectoryKey(file.directory) === projectDirectoryKey(current.directory)
        )
          requestOpenFileDiskCheck()
      },
      { defer: true },
    ),
  )
  const selectionReadError = () => {
    const read = selectionRead()
    return read?.kind === "unavailable" ? read.cause : undefined
  }
  createEffect(() => {
    const cause = selectionReadError()
    const body = cause instanceof ApiError ? (cause.body as { name?: unknown } | null | undefined) : undefined
    if (cause instanceof ApiError && cause.status === 404 && body?.name === "NotFoundError") {
      stopSSE()
    }
  })
  createEffect(() => {
    const item = readableSelectedItem()
    setTurnForkEnabled(Boolean(item && item.kind === "chat" && item.archived === undefined && !selectionReadError()))
  })
  onCleanup(() => setTurnForkEnabled(false))
  type ArchiveFocusIntent = {
    key: string
    selectionID: string
    directory: string
    epoch: number
    authority: ApiAuthority
    trigger: Element
  }
  const [archiveFocus, setArchiveFocus] = createSignal<ArchiveFocusIntent>()
  const isTransientArchiveFocusOwner = (active: Element | null, trigger: Element): boolean =>
    !active ||
    active === document.body ||
    active === document.documentElement ||
    active === trigger ||
    !active.isConnected ||
    active.id === "chatScroll" ||
    active.id === "archivedWorkNotice"
  const ownsArchiveFocus = (intent: ArchiveFocusIntent) =>
    ownsWorkspaceSelection(intent.epoch) &&
    isApiAuthorityCurrent(intent.authority) &&
    appStore.connected &&
    !dialogStore.config.open &&
    isTransientArchiveFocusOwner(document.activeElement, intent.trigger)

  createEffect(() => {
    const intent = archiveFocus()
    if (!intent) return
    const clear = () => {
      if (archiveFocus() === intent) setArchiveFocus(undefined)
    }
    const request = selectionRequest()
    if (
      !ownsArchiveFocus(intent) ||
      (selectionReadError() &&
        request?.id === intent.selectionID &&
        projectDirectoryKey(request.directory) === intent.directory)
    ) {
      clear()
      return
    }
    const onFocus = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (!isTransientArchiveFocusOwner(target, intent.trigger)) clear()
    }
    document.addEventListener("focusin", onFocus, true)
    onCleanup(() => document.removeEventListener("focusin", onFocus, true))

    const current = selectedItem()
    if (
      current &&
      archiveRowKey(current) === intent.key &&
      current.archived !== undefined &&
      primaryWorkspaceSurface() === "conversation"
    ) {
      let stopped = false
      let frame: number | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      let observer: MutationObserver | undefined
      const stop = () => {
        if (stopped) return
        stopped = true
        if (frame !== undefined) cancelAnimationFrame(frame)
        frame = undefined
        if (timer !== undefined) clearTimeout(timer)
        timer = undefined
        observer?.disconnect()
        observer = undefined
      }
      const attempt = (): boolean => {
        if (stopped || archiveFocus() !== intent) {
          stop()
          return true
        }
        if (!ownsArchiveFocus(intent) || selectedItem() !== current || current.archived === undefined) {
          stop()
          clear()
          return true
        }
        const notice = document.getElementById("archivedWorkNotice")
        if (notice?.getClientRects().length && !notice.closest('[inert], [hidden], [aria-hidden="true"]')) {
          notice.focus({ preventScroll: true })
          stop()
          clear()
          return true
        }
        return false
      }
      const schedule = () => {
        if (stopped || frame !== undefined) return
        frame = requestAnimationFrame(() => {
          frame = undefined
          attempt()
        })
      }
      queueMicrotask(() => {
        if (attempt()) return
        schedule()
        const root = document.getElementById("chatMessagePane") ?? document.body
        observer = new MutationObserver(() => {
          if (!attempt()) schedule()
        })
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "inert"] })
        timer = setTimeout(() => {
          attempt()
          stop()
          clear()
        }, 1500)
      })
      onCleanup(stop)
      return
    }
  })

  const openArchivedItem = (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => {
    setArchiveFocus(undefined)
    let intent: ArchiveFocusIntent | undefined
    const dismissSettings: WorkspaceSettingsDismissal = (epoch) => {
      const handoff = dialogStore.config.open
      const authority = captureApiAuthority()
      const closing = handoff ? closeConfigDialogWithoutReturnFocus() : closeConfigDialog()
      if (handoff && ownsWorkspaceSelection(epoch) && isApiAuthorityCurrent(authority)) {
        intent = {
          key: archiveRowKey(row),
          selectionID: row.kind === "task" ? row.id : row.sessionID,
          directory: projectDirectoryKey(row.directory),
          epoch,
          authority,
          trigger,
        }
        setArchiveFocus(intent)
      }
      return closing
    }
    return runUserNavigation("archive.open", async () => {
      try {
        if (row.kind === "task") await selectWorkLedgerTask(row, dismissSettings)
        else if (row.kind === "mission") await openWorkLedgerMission(row, dismissSettings)
        else await openWorkLedgerChat(row, dismissSettings)
      } catch (error) {
        if (intent && archiveFocus() === intent) setArchiveFocus(undefined)
        throw error
      }
    })
  }
  const stopTarget = createMemo(() => composerStopScope(captureApiAuthority().revision, activeDirectory(), boardStore.selectedSource))
  const stopOwner = createComposerStopOwner(stopTarget)
  createEffect(on(stopTarget, () => {
    stopOwner.retire()
    clearComposerStopIssue()
  }, { defer: true }))
  function composerStop(
    scope: ComposerStopAction["scope"],
    stop: (owns: () => boolean) => Promise<void | boolean>,
  ): ComposerStopAction {
    const target = stopTarget()
    const run = () => {
      void runMainAsync("chat.stop", async () => {
        const operation = stopOwner.begin(target)
        if (!operation) return
        const existing = composerStopIssue()
        if (existing && existing.scopeKey === target) {
          setComposerStopIssue({ ...existing, retrying: true })
        }
        try {
          const viewport = document.getElementById("chatScroll")
          const follow =
            viewport?.getClientRects().length && primaryWorkspaceSurface() === "conversation"
              ? captureTranscriptActionFollow(viewport)
              : undefined
          const accepted = await stop(operation.owns)
          if (operation.owns()) clearComposerStopIssue(target)
          if (accepted !== false && operation.owns() && primaryWorkspaceSurface() === "conversation") follow?.()
        } catch (error) {
          if (operation.owns()) {
            setComposerStopIssue({
              scopeKey: target,
              scope,
              cause: error,
              retrying: false,
              retry: run,
            })
            throw error
          }
        } finally {
          operation.finish()
        }
      })
    }
    return { scope, run }
  }
  const composerStopAction = createMemo((): ComposerStopAction | undefined => {
    const request = messageStore.chatRequest
    if (request && request.target.kind !== "session") {
      return composerStop(request.target.kind, () =>
        messageStore.chatRequest?.requestID === request.requestID ? stopChatRequest() : Promise.resolve(false))
    }
    const taskID = activeTaskID()
    if (taskID && isTaskInterruptable()) {
      return composerStop("task", () =>
        cancelTask(
          { taskID, directory: taskOwningDirectory(taskID) },
          {
            surface: "overlay.composer_stop",
            reason: "Operator stopped the active task from the composer",
          },
        ),
      )
    }
    const sessionID = activeSessionID()
    const currentItem = selectedItem()
    const execution =
      currentItem && currentItem.kind !== "task" && currentItem.sessionID === sessionID
        ? currentItem
        : workLedgerSessionExecution(sessionID)
    if (execution?.kind === "mission") {
      if (!execution.interruptible && execution.taskStats.running === 0) return
      return composerStop("mission", async (owns) => {
        const ok = await abortMission(
          { missionID: execution.missionID, directory: execution.directory },
          {
            surface: "overlay.composer_stop",
            reason: "Operator stopped the active Mission from the composer",
          },
        )
        if (!owns()) return
        if (!ok) throw new Error(t("mission.error.action.abort"))
        refreshWorkLedgerViews()
      })
    }
    if (!sessionID) return
    const source = boardStore.selectedSource
    const chatLedger = execution?.kind === "chat" ? execution : undefined
    const activeInput = runningConversationInputs(conversationAgentRecordsForSource(source), chatLedger).get(sessionID)
    const target = foregroundStop(sessionID, source?.directory || activeDirectory(), chatLedger, request, activeInput)
    if (!target) return
    return composerStop("conversation", async (owns) => {
      try {
        if (target.stopKind === "preparing") {
          const current = messageStore.chatRequest
          if (current?.requestID !== target.requestID || current.messageID) return false
          return await stopChatRequest()
        }
        return await stopChatRequest(target)
      } finally {
        if (owns()) refreshWorkLedgerViews({ sessionID })
      }
    })
  })
  createEffect(() => {
    if (!composerStopAction()) clearComposerStopIssue()
  })
  const selectionUnavailable = () => waitingForComposerOwner() || (!!boardStore.selectedSource && !selectedItem())
  const selectedArchived = () => selectedItem()?.archived !== undefined
  const chatTarget = () =>
    JSON.stringify([panelComposerDraftKey(), boardStore.selectEpoch, activeDirectory(), captureApiAuthority().revision])
  const writableComposer = () => {
    if (!canComposeChat() || selectionUnavailable() || selectedArchived() || selectionReadError()) return
    const input = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    return input?.isConnected && !input.disabled && !input.readOnly ? input : undefined
  }
  onCleanup(
    registerRightDockChatComposerBridge((context) => {
      const target = chatTarget()
      if (!writableComposer()) return false
      if (typeof context === "string") {
        const key = panelComposerDraftKey()
        setComposerDraft(key, appendToDraftText(composerDraftText(key), context), composerIntent())
      } else if (!acceptComposerAttachment(context)) return false
      const openWorkspaces = Array.from(
        document.querySelectorAll<HTMLElement>("[data-artifact-workspace]:popover-open"),
      )
      for (const workspace of openWorkspaces) {
        workspace.dataset.artifactFocusHandoff = "composer"
        closeArtifactWorkspace(workspace)
      }
      const wasExpanded = rightDockExpanded()
      if (wasExpanded) setRightDockExpanded(false)
      const compactSingle =
        document.getElementById("workspaceMain")?.dataset.rightDockCompactSingle === "true"
      if (compactSingle) setRightDockVisible(false)
      const focusComposer = () => {
        if (chatTarget() !== target) return
        const textarea = writableComposer()
        if (textarea) {
          textarea.focus()
          textarea.selectionStart = textarea.value.length
          textarea.selectionEnd = textarea.value.length
        }
      }
      if (openWorkspaces.length > 0 && !wasExpanded && !compactSingle) {
        focusComposer()
        requestAnimationFrame(focusComposer)
      } else if (wasExpanded || compactSingle || openWorkspaces.length > 0) {
        requestAnimationFrame(focusComposer)
      } else {
        queueMicrotask(focusComposer)
      }
      return true
    }, chatTarget, () => writableComposer() ? panelComposerDraftKey() : undefined),
  )
  const archivedComposerReason = () => {
    const item = selectedItem()
    if (item?.archived === undefined) return undefined
    return t(archivedWorkCopyKeys(item.kind).composer)
  }
  const composerUnavailableReason = () => {
    if (selectionReadError()) return t("work_ledger.selection_error_composer")
    const archivedReason = archivedComposerReason()
    if (archivedReason) return archivedReason
    if (waitingForComposerOwner() && !appStore.workspaceLocationError) return t("workspace.loading_conversation")
    if (appStore.connected && selectionUnavailable() && (boardStore.taskSwitching || selection.loading)) {
      return t("workspace.loading_conversation")
    }
  }

  const cancelSelectionRead = () => selectionController?.abort()

  return {
    cancelSelectionRead, setFileTextShortcutsByTabID, activeFileTextShortcuts, dockPersistence, taskBrowserPreview,
    selectionRequest, selection, refetchSelection, selectionRead, readableSelectedItem, activeComposerContext,
    selectedItem, selectionReadError, openArchivedItem, stopOwner, composerStopAction, selectionUnavailable,
    selectedArchived, archivedComposerReason, composerUnavailableReason,
  }
}
