import { conversationStopTarget } from "../services/work-ledger"
import { createSignal, createMemo, createEffect, onCleanup, createResource, on, onMount, untrack } from "solid-js"
import { type FileEditorTextShortcuts } from "../components/FileEditorPane"
import {
  rightDockActiveTab,
  rightDockTabs,
  neutralBrowserTab,
  closeRightDockSplit,
  rightDockOpen,
  openRightDockTab,
  updateRightDockTab,
  selectRightDockTab,
  setRightDockSplitRatio,
  openRightDockSplitTab,
  setRightDockVisible,
  setRightDockExpanded,
  rightDockExpanded,
  rightDockActiveTabID,
  rightDockSplitTabID,
  rightDockSplitRatio,
  rightDockAddMenuOpen,
  setRightDockAddMenuOpen,
  rightDockOverflowMenuOpen,
  setRightDockOverflowMenuOpen,
  clearClosedRightDockHistory,
  removeRightDockTabs,
} from "../store/right-dock"
import { activeDirectory, ownsWorkspaceSelection } from "../services/workspace"
import { appStore } from "../store/app"
import { settingsStore } from "../store/settings"
import {
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
  configure as configureApi,
} from "../services/api"
import { createRightDockController } from "../services/right-dock-controller"
import { randomUUID } from "../utils/random-id"
import {
  setBrowserPreviewTabUrls,
  browserPreviewTabUrls,
  primaryWorkspaceSurface,
  refreshWorkLedgerViews,
  panelComposerDraftKey,
  workLedgerSelectionRefreshToken,
  setWorkLedgerListRefreshToken,
  launcherHomeActive,
  composerIntent,
  settingsHydrated,
  setSideChatRequest,
  setMissionLauncherSubmitting,
  setExpertSquadLauncherSubmitting,
  setSelectedSubagentSessionID,
  primaryCenterPanel,
} from "./composer-runtime"
import {
  openNewTerminalTab,
  presentRightDockPanel,
  showRightDockForExplicitAction,
  scheduleRightDockReveal,
  openRightDockPanel,
} from "./dock"
import {
  openSourceFileEditor,
  openFileEditor,
  activeFileTabID,
  selectFileTab,
  fileTargetForTab,
  selectedFileTarget,
  requestOpenFileDiskCheck,
  openFileTabs,
  fileEditorSplitOpenRequest,
  fileEditorRevealRevision,
  fileEditorNavigationBlockedTabID,
  fileExplorerFolderRequest,
  completeFileExplorerFolderRequest,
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
import {
  type WorkLedgerSelectionRead,
  readWorkLedgerSelection,
  workLedgerPresentationStatus,
  type WorkLedgerItemRow,
  workLedgerSessionExecution,
} from "../services/work-ledger"
import { type ChatComposerProps, type ComposerStopAction } from "../components/ChatComposer"
import {
  productPillarFromConversationExperience,
  visibleComposerReferences,
  VisibleComposerReferences as VisibleComposerReferencesSchema,
} from "@opencorvus-ai/transport-protocol"
import { conversationSourceExperience, stopConversationSession } from "../services/conversation-session"
import { projectDirectoryKey } from "../utils/project-directory"
import { setTurnForkEnabled, listenTurnFork } from "../services/session-fork"
import { dialogStore } from "../store/dialog"
import { archiveRowKey } from "../services/archive-row-key"
import { type WorkspaceSettingsDismissal, focusComposerInput } from "./navigation"
import { closeConfigDialog } from "../services/config-dialog-control"
import { runUserNavigation, runMainAsync } from "./diagnostics"
import {
  selectWorkLedgerTask,
  openWorkLedgerMission,
  openWorkLedgerChat,
  forkWorkLedgerChat,
} from "./work-ledger-actions"
import { messageStore } from "../store/messages"
import { composerStopScope, createComposerStopOwner } from "../services/composer-stop"
import { captureTranscriptActionFollow } from "../utils/dom-utils"
import { stopChatRequest, canComposeChat } from "../services/chat"
import { cancelTask } from "../services/task"
import { taskOwningDirectory } from "../services/task-directory"
import { abortMission } from "../services/mission"
import { t, setLocale } from "../utils/i18n"
import { registerRightDockChatComposerBridge, appendToDraftText } from "../services/right-dock-chat-bridge"
import { setComposerDraft, composerDraftText } from "../services/composer-draft"
import { restoreArchivedWork } from "../services/restore-archived-work"
import {
  composerExpertSquadCatalogForRequest,
  emptyComposerExpertSquadCatalog,
} from "../services/composer-expert-squad-catalog"
import {
  composerExpertSquadCatalogSnapshot,
  retireExpertCatalogRequest,
  setComposerExpertSquadCatalogSnapshot,
  refreshExpertSquads,
} from "./expert-catalog"
import { composerReferenceCatalogRequestKey, composerReferenceCatalogScope } from "../services/expert-squad-scope"
import {
  measurePanelInlineSize,
  paneCallbacks,
  workspacePaneConfig,
  renderRightDockWidth,
  renderRsiDockWidth,
  syncScrollbarGuttersOnFrame,
  panelInlineSize,
  sidebarCollapsedForLayout,
  schedulePaneLayout,
} from "./layout"
import { initPaneResizers } from "../services/pane"
import { observeTooltipPointer } from "../components/ui/createTooltipInputPriority"
import { rsiDockOpen, rsiDockExpanded, rsiDockWidth } from "../store/rsi-dock"
import { applyTheme, applyZoom } from "../services/theme"

export function createOverlayState() {
  const [fileTextShortcutsByTabID, setFileTextShortcutsByTabID] = createSignal<Record<string, FileEditorTextShortcuts>>(
    {},
  )
  const activeFileTextShortcuts = () => {
    const active = rightDockActiveTab()
    return active?.panel === "file" ? fileTextShortcutsByTabID()[active.id] : undefined
  }

  const dockProject = createMemo(() => {
    const directory = activeDirectory().trim()
    if (appStore.connected && directory)
      return { directory, serverUrl: settingsStore.serverUrl, authority: captureApiAuthority() }
  })
  const dockPersistence = createRightDockController({
    canRestore: () => rightDockTabs().every(neutralBrowserTab),
    openTab(item) {
      if (item.kind === "panel") {
        openRightDockTab(
          { id: item.panel, panel: item.panel, ...(item.pinned ? { pinned: true } : {}) },
          { reveal: false },
        )
        return item.panel
      } else if (item.kind === "browser") {
        if (item.pinned && !item.taskPreview) {
          const retained = rightDockTabs().find(tab => neutralBrowserTab(tab) &&
            (browserPreviewTabUrls()[tab.id] ?? tab.initialUrl) === item.url)
          if (retained) return retained.id
        }
        const id = item.taskPreview ? "browser" : `browser:${randomUUID()}`
        if (item.url && !item.taskPreview) {
          setBrowserPreviewTabUrls((current) => ({ ...current, [id]: item.url! }))
        }
        openRightDockTab(
          {
            id,
            panel: "browser",
            ...(item.url ? { initialUrl: item.url } : {}),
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
      item.sourceAbsolutePath ? openSourceFileEditor(item.sourceAbsolutePath, scope) : openFileEditor(item.path, scope),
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
    if (!project) return
    dockPersistence.schedule(
      project,
      serializeRightDockSnapshot({
        open: rightDockOpen(),
        expanded: rightDockExpanded(),
        activeTabID: rightDockActiveTabID(),
        splitTabID: rightDockSplitTabID(),
        splitRatio: rightDockSplitRatio(),
        tabs: rightDockTabs(),
        fileTargetForTab,
        browserUrlForTab: (tabID) => browserPreviewTabUrls()[tabID],
        terminalInfoForTab: (tabID) => terminalTabState(tabID),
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
      return {
        kind: source.kind,
        id: source.id,
        directory: source.directory,
        authority,
        // A surface change can supersede navigation while this record stays selected.
        key: JSON.stringify([authority.revision, source.kind, source.id, source.directory]),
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
    owner: Element
  }
  const [archiveFocus, setArchiveFocus] = createSignal<ArchiveFocusIntent>()
  const ownsArchiveFocus = (intent: ArchiveFocusIntent) =>
    ownsWorkspaceSelection(intent.epoch) &&
    isApiAuthorityCurrent(intent.authority) &&
    appStore.connected &&
    !dialogStore.config.open &&
    document.activeElement === intent.owner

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
    const current = selectedItem()
    if (current && archiveRowKey(current) === intent.key && primaryWorkspaceSurface() === "conversation") {
      queueMicrotask(() => {
        if (archiveFocus() !== intent) return
        clear()
        if (!ownsArchiveFocus(intent) || current.archived === undefined || selectedItem() !== current) return
        const notice = document.getElementById("archivedWorkNotice")
        if (notice?.getClientRects().length && !notice.closest('[inert], [hidden], [aria-hidden="true"]')) {
          notice.focus({ preventScroll: true })
        }
      })
      return
    }
    const onFocus = (event: FocusEvent) => {
      if (event.target !== intent.owner) clear()
    }
    document.addEventListener("focusin", onFocus, true)
    onCleanup(() => document.removeEventListener("focusin", onFocus, true))
  })

  const openArchivedItem = (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => {
    setArchiveFocus(undefined)
    let intent: ArchiveFocusIntent | undefined
    const dismissSettings: WorkspaceSettingsDismissal = (epoch) => {
      const handoff = dialogStore.config.open && document.activeElement === trigger
      const authority = captureApiAuthority()
      const closing = closeConfigDialog()
      if (handoff) {
        queueMicrotask(() => {
          const owner = document.activeElement
          if (!owner || !ownsWorkspaceSelection(epoch) || !isApiAuthorityCurrent(authority) || dialogStore.config.open)
            return
          intent = {
            key: archiveRowKey(row),
            selectionID: row.kind === "task" ? row.id : row.sessionID,
            directory: projectDirectoryKey(row.directory),
            epoch,
            authority,
            owner,
          }
          setArchiveFocus(intent)
        })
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
  createEffect(on(stopTarget, stopOwner.retire, { defer: true }))
  function composerStop(
    scope: ComposerStopAction["scope"],
    stop: (owns: () => boolean) => Promise<void | boolean>,
  ): ComposerStopAction {
    const target = stopTarget()
    return {
      scope,
      run: () => {
        void runMainAsync("chat.stop", async () => {
          const operation = stopOwner.begin(target)
          if (!operation) return
          try {
            const viewport = document.getElementById("chatScroll")
            const follow =
              viewport?.getClientRects().length && primaryWorkspaceSurface() === "conversation"
                ? captureTranscriptActionFollow(viewport)
                : undefined
            const accepted = await stop(operation.owns)
            if (accepted !== false && operation.owns() && primaryWorkspaceSurface() === "conversation") follow?.()
          } catch (error) {
            if (operation.owns()) throw error
          } finally {
            operation.finish()
          }
        })
      },
    }
  }
  const composerStopAction = createMemo((): ComposerStopAction | undefined => {
    const request = messageStore.chatRequest
    if (request) {
      return composerStop(request.target.kind === "session" ? "conversation" : request.target.kind, () =>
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
    const interruptible = execution?.kind === "mission" ? execution.interruptible : execution?.status === "active"
    if (!interruptible || !execution) return undefined
    if (execution.kind === "mission") {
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
    if (execution.kind === "chat") {
      const target = conversationStopTarget(execution)
      if (!target) return undefined
      return composerStop("conversation", async (owns) => {
        if (!await stopConversationSession(target)) throw new Error(t("chat.stop_unconfirmed"))
        if (owns()) refreshWorkLedgerViews({ sessionID: execution.sessionID })
      })
    }
  })
  const selectionUnavailable = () => !!boardStore.selectedSource && !selectedItem()
  const selectedArchived = () => selectedItem()?.archived !== undefined
  const chatTarget = () =>
    JSON.stringify([panelComposerDraftKey(), boardStore.selectEpoch, activeDirectory(), captureApiAuthority().revision])
  const writableComposer = () => {
    if (!canComposeChat() || selectionUnavailable() || selectedArchived() || selectionReadError()) return
    const input = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    return input?.isConnected && !input.disabled && !input.readOnly ? input : undefined
  }
  onCleanup(
    registerRightDockChatComposerBridge((formatted) => {
      const target = chatTarget()
      if (!writableComposer()) return false
      const key = panelComposerDraftKey()
      setComposerDraft(key, appendToDraftText(composerDraftText(key), formatted))
      if (rightDockExpanded()) setRightDockExpanded(false)
      queueMicrotask(() => {
        if (chatTarget() !== target) return
        const textarea = writableComposer()
        if (textarea) {
          textarea.focus()
          textarea.selectionStart = textarea.value.length
          textarea.selectionEnd = textarea.value.length
        }
      })
      return true
    }, chatTarget),
  )
  const archivedComposerReason = () => {
    const item = selectedItem()
    if (item?.archived === undefined) return undefined
    return t(item.kind === "mission" ? "work_ledger.archived_mission_composer" : "work_ledger.archived_readonly")
  }
  const composerUnavailableReason = () => {
    if (selectionReadError()) return t("work_ledger.selection_error_composer")
    const archivedReason = archivedComposerReason()
    if (archivedReason) return archivedReason
    if (appStore.connected && selectionUnavailable() && (boardStore.taskSwitching || selection.loading)) {
      return t("workspace.loading_conversation")
    }
  }
  let refreshPending: Promise<void> | undefined
  let refreshQueued = false
  const refreshSelection = (): Promise<void> => {
    if (!selectionRequest()) return Promise.resolve()
    if (refreshPending) {
      refreshQueued = true
      return refreshPending
    }
    refreshPending = (async () => {
      do {
        refreshQueued = false
        await refetchSelection()
      } while (refreshQueued && selectionRequest())
    })().finally(() => {
      refreshPending = undefined
    })
    return refreshPending
  }
  const retrySelectionRead = (): Promise<void> => {
    if (!selectionReadError()) return Promise.resolve()
    return refreshPending ?? refreshSelection()
  }
  createEffect(
    on(
      workLedgerSelectionRefreshToken,
      () => {
        void refreshSelection().catch(() => {
          /* The resource presents the read error with Retry. */
        })
      },
      { defer: true },
    ),
  )
  createEffect(() => {
    if (!selectionRequest()) selectionController?.abort()
  })
  onCleanup(() => selectionController?.abort())
  const [restoringSelection, setRestoringSelection] = createSignal(false)
  const [restoreFailure, setRestoreFailure] = createSignal<unknown>()
  createEffect(
    on([() => selectionRequest()?.key, () => boardStore.selectEpoch], () => {
      setRestoringSelection(false)
      setRestoreFailure(undefined)
    }),
  )
  createEffect(() => {
    if (!restoreFailure()) return
    const current = selectedItem()
    if (current && current.archived === undefined) setRestoreFailure(undefined)
  })
  async function restoreSelection(): Promise<void> {
    const item = selectedItem(),
      request = selectionRequest()
    if (!item || item.archived === undefined || !request || restoringSelection()) return
    const epoch = boardStore.selectEpoch
    const owns = () =>
      ownsWorkspaceSelection(epoch) &&
      selectionRequest()?.key === request.key &&
      isApiAuthorityCurrent(request.authority)
    const trigger = document.activeElement
    setRestoringSelection(true)
    setRestoreFailure(undefined)
    let restored = false
    try {
      await restoreArchivedWork(item, request.authority)
      restored = true
      if (!owns()) return
      await refreshSelection()
      if (owns()) {
        setWorkLedgerListRefreshToken((value) => value + 1)
        const current = selectedItem()
        if (
          current &&
          current.archived === undefined &&
          (document.activeElement === trigger || document.activeElement === document.body)
        )
          focusComposerInput(trigger)
      }
    } catch (error) {
      if (owns() && !restored) setRestoreFailure(error)
    } finally {
      if (owns()) setRestoringSelection(false)
    }
  }
  const homeActive = createMemo(launcherHomeActive)
  const composerExpertSquadCatalog = createMemo(() => {
    const catalog = composerExpertSquadCatalogForRequest(
      composerExpertSquadCatalogSnapshot(),
      composerReferenceCatalogRequestKey(composerIntent().productPillar),
    )
    return {
      ...catalog,
      squads: catalog.squads.filter((squad) => squad.product_pillars.includes(composerIntent().productPillar)),
    }
  })
  const composerLaunchContext = createMemo<ChatComposerProps["launchContext"]>(() => {
    const item = readableSelectedItem()
    if (item?.kind === "mission" && item.pendingPromptText) {
      return { origin: "saved-mission-request", references: visibleComposerReferences(item.pendingPromptText) }
    }
    const source = boardStore.selectedSource
    const board = boardStore.board
    const origin = selectedItem()?.kind === "task" ? "task-request" : "first-message"
    if (source?.kind === "task" && board?.task?.id === source.id) {
      return {
        origin,
        references: visibleComposerReferences(typeof board.task.request === "string" ? board.task.request : ""),
      }
    }
    if (source?.kind === "session" && board?.kind === "session" && board.sessionID === source.id) {
      return { origin, references: VisibleComposerReferencesSchema.parse(board.composerReferences) }
    }
    return { origin, references: visibleComposerReferences("") }
  })

  onMount(() => {
    measurePanelInlineSize()
    const disposePaneResizers = initPaneResizers(paneCallbacks, workspacePaneConfig)
    onCleanup(disposePaneResizers)
    onCleanup(observeTooltipPointer(document))
    onCleanup(
      listenTurnFork(async (request) => {
        const item = readableSelectedItem()
        if (!item || item.kind !== "chat" || item.sessionID !== request.sessionID || item.archived !== undefined) {
          throw new Error(t("fork.error.chat_required"))
        }
        await forkWorkLedgerChat(item, {
          messageID: request.messageID,
          throughMessageID: request.throughMessageID,
          initialDraft: request.initialDraft,
        })
      }),
    )
  })

  createEffect<string>((previousKey) => {
    const requestKey = composerReferenceCatalogRequestKey(composerIntent().productPillar)
    if (requestKey === previousKey) return previousKey
    const scope = composerReferenceCatalogScope()
    if (scope.kind === "pending" || scope.kind === "unavailable") {
      retireExpertCatalogRequest()
      setComposerExpertSquadCatalogSnapshot(emptyComposerExpertSquadCatalog())
      return requestKey
    }
    void refreshExpertSquads(scope, requestKey)
    return requestKey
  }, "")

  createEffect(() => {
    const open = rightDockOpen()
    if (!open && rightDockAddMenuOpen()) setRightDockAddMenuOpen(false)
    if (!open && rightDockOverflowMenuOpen()) setRightDockOverflowMenuOpen(false)
    const dock = document.getElementById("rightDock")
    const resizer = document.getElementById("rightDockResizer")
    const focused = document.activeElement
    if (
      !open &&
      (dock?.contains(focused) || focused === resizer) &&
      untrack(primaryWorkspaceSurface) === "conversation" &&
      !untrack(() => dialogStore.config.open)
    ) {
      const toggle = document.querySelector<HTMLButtonElement>('[data-ui="chat-header-right-dock-toggle"]')
      if (toggle?.isConnected && !toggle.disabled && !toggle.closest("[inert]") && toggle.getClientRects().length) {
        toggle.focus({ preventScroll: true })
      }
    }
    if (dock) {
      dock.dataset.open = open ? "true" : "false"
      dock.inert = !open
      dock.setAttribute("aria-hidden", String(!open))
    }
    if (resizer) {
      resizer.dataset.open = open ? "true" : "false"
      resizer.setAttribute("aria-hidden", String(!open))
      resizer.tabIndex = open ? 0 : -1
    }
    renderRightDockWidth()
  })

  createEffect(() => {
    const open = rsiDockOpen()
    rsiDockExpanded()
    rsiDockWidth()
    const dock = document.getElementById("rsiDock")
    const resizer = document.getElementById("rsiDockResizer")
    const focused = document.activeElement
    if (!open && (dock?.contains(focused) || focused === resizer) && !untrack(() => dialogStore.config.open)) {
      const toggle =
        document.querySelector<HTMLButtonElement>('[data-ui="chat-header-rsi-dock-toggle"]') ??
        document.querySelector<HTMLButtonElement>('[data-ui="work-ledger-rsi"]')
      if (toggle?.isConnected && !toggle.disabled && !toggle.closest("[inert]") && toggle.getClientRects().length) {
        toggle.focus({ preventScroll: true })
      }
    }
    if (dock) {
      dock.dataset.open = open ? "true" : "false"
      dock.inert = !open
      dock.setAttribute("aria-hidden", String(!open))
    }
    if (resizer) {
      resizer.dataset.open = open ? "true" : "false"
      resizer.setAttribute("aria-hidden", String(!open))
      resizer.tabIndex = open ? 0 : -1
    }
    renderRsiDockWidth()
  })

  createEffect(() => {
    if (primaryWorkspaceSurface() === "mission-board" && rightDockOpen()) setRightDockVisible(false)
  })

  // body.dataset.workspace / .connection writes were dead — no CSS or JS in
  // the codebase reads either attribute. Removed (rule 10). The static
  // initial `data-workspace="offline"` in index.html is also stripped.

  createEffect(() => {
    if (!settingsHydrated()) return
    applyTheme(settingsStore.theme)
    applyZoom(settingsStore.zoom)
    measurePanelInlineSize()
  })

  createEffect(() => {
    if (!settingsHydrated()) return
    configureApi({
      directory: activeDirectory(),
    })
  })

  createEffect(
    on(
      () => captureApiAuthority().revision,
      () => {
        setSideChatRequest(undefined)
        setMissionLauncherSubmitting(false)
        setExpertSquadLauncherSubmitting(false)
      },
    ),
  )

  createEffect(on(() => projectDirectoryKey(activeDirectory()), clearClosedRightDockHistory, { defer: true }))

  // Request invalidation also advances during same-source recovery. Retire the
  // reader only when its actual connection, conversation or directory changes.
  const subagentSelectionScope = createMemo(() => {
    const source = boardStore.selectedSource
    return JSON.stringify([captureApiAuthority().revision, source?.kind, source?.id, activeDirectory()])
  })
  createEffect(on(subagentSelectionScope, () => setSelectedSubagentSessionID("")))


  createEffect(() => {
    runMainAsync("locale.apply-settings", () => setLocale(settingsStore.locale))
  })

  onMount(() => syncScrollbarGuttersOnFrame.schedule())

  createEffect(() => {
    const primarySurface = primaryWorkspaceSurface()
    const workbench = document.getElementById("centerWorkbench")
    const conversation = document.getElementById("centerWorkbenchConversation")
    if (conversation) {
      conversation.dataset.workbenchView = primaryCenterPanel()
      conversation.dataset.open = String(primarySurface === "conversation")
      conversation.dataset.active = String(primarySurface === "conversation")
    }
    const missionBoard = document.getElementById("centerWorkbenchMissionBoard")
    if (missionBoard) {
      missionBoard.dataset.open = String(primarySurface === "mission-board")
      missionBoard.dataset.active = String(primarySurface === "mission-board")
    }
    if (workbench) {
      workbench.dataset.open = "true"
      workbench.hidden = false
    }
  })

  createEffect(() => {
    const fileTabs = openFileTabs()
    const fileTabIDs = new Set(fileTabs.map((tab) => tab.id))
    removeRightDockTabs((tab) => tab.panel === "file" && !fileTabIDs.has(tab.id))
    const existingIDs = new Set(untrack(rightDockTabs).map((tab) => tab.id))
    const activeID = activeFileTabID()
    const splitReq = untrack(fileEditorSplitOpenRequest)
    for (const fileTab of fileTabs) {
      if (!existingIDs.has(fileTab.id)) {
        const silentRestore = dockPersistence.restoring()
        const isSplitOpen = !silentRestore && splitReq?.tabID === fileTab.id
        if (!silentRestore) showRightDockForExplicitAction()
        if (isSplitOpen) {
          const prevPrimary = untrack(rightDockActiveTabID)
          openRightDockTab({ id: fileTab.id, panel: "file" }, { reveal: false })
          if (prevPrimary && prevPrimary !== fileTab.id) {
            selectRightDockTab(prevPrimary)
            openRightDockSplitTab(fileTab.id)
          }
        } else {
          openRightDockTab({ id: fileTab.id, panel: "file" }, { reveal: !silentRestore })
          if (!silentRestore && fileTab.id === activeID) scheduleRightDockReveal(fileTab.id)
        }
      }
    }
  })

  createEffect(
    on(
      fileEditorSplitOpenRequest,
      (req) => {
        if (!req) return
        showRightDockForExplicitAction()
        const tabs = untrack(rightDockTabs)
        if (!tabs.some((tab) => tab.id === req.tabID)) return
        const primaryID = untrack(rightDockActiveTabID)
        if (primaryID && primaryID !== req.tabID) {
          openRightDockSplitTab(req.tabID)
        } else {
          selectRightDockTab(req.tabID)
        }
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      fileEditorRevealRevision,
      () => {
        const activeID = activeFileTabID()
        if (!activeID) return
        showRightDockForExplicitAction()
        openRightDockTab({ id: activeID, panel: "file" })
        scheduleRightDockReveal(activeID)
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    const active = rightDockActiveTab()
    if (active?.panel === "file" && activeFileTabID() !== active.id) {
      selectFileTab(active.id)
    }
  })

  createEffect(
    on(fileEditorNavigationBlockedTabID, (blockedID) => {
      if (!blockedID) return
      showRightDockForExplicitAction()
      openRightDockTab({ id: blockedID, panel: "file" })
      scheduleRightDockReveal(blockedID)
    }),
  )

  createEffect(
    on(fileExplorerFolderRequest, (request) => {
      if (!request) return
      if (
        request.selectionEpoch !== boardStore.selectEpoch ||
        !isApiAuthorityCurrent(request.authority) ||
        request.directory !== activeDirectory().trim()
      ) {
        completeFileExplorerFolderRequest(request)
        return
      }
      openRightDockPanel("explorer")
    }),
  )

  createEffect(() => {
    if (!settingsHydrated()) return
    // Read layout only after the theme owner has applied the current scale.
    // The measurement also invalidates token geometry when only scale changes.
    void panelInlineSize()
    const sidebarCollapsed = sidebarCollapsedForLayout()

    const sidebar = document.getElementById("sidebar")
    const leftActivityShell = document.getElementById("leftActivityShell")

    if (sidebar) {
      sidebar.dataset.collapsed = String(sidebarCollapsed)
      sidebar.hidden = false
    }
    if (leftActivityShell) {
      if (sidebarCollapsed && leftActivityShell.contains(document.activeElement)) {
        document.querySelector<HTMLButtonElement>('[data-ui="titlebar-sidebar-toggle"]')?.focus({ preventScroll: true })
      }
      leftActivityShell.dataset.collapsed = String(sidebarCollapsed)
      leftActivityShell.inert = sidebarCollapsed
      leftActivityShell.setAttribute("aria-hidden", String(sidebarCollapsed))
    }

    schedulePaneLayout({
      sidebarCollapsed,
      sidebarWidth: settingsStore.sidebarWidth,
    })
    renderRightDockWidth()
  })

  return {
    activeComposerContext,
    activeFileTextShortcuts,
    archivedComposerReason,
    composerExpertSquadCatalog,
    composerLaunchContext,
    composerStopAction,
    composerUnavailableReason,
    homeActive,
    openArchivedItem,
    readableSelectedItem,
    restoreFailure,
    restoreSelection,
    restoringSelection,
    retrySelectionRead,
    selectedArchived,
    selectedItem,
    selection,
    selectionRead,
    selectionReadError,
    selectionUnavailable,
    setFileTextShortcutsByTabID,
    stopOwner,
    taskBrowserPreview,
  }
}
