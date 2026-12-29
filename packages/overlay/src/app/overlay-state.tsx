import { batch, createSignal, createMemo, createEffect, onCleanup, on, onMount, untrack } from "solid-js"
import {
  rightDockTabs, rightDockOpen, openRightDockTab, selectRightDockTab, openRightDockSplitTab,
  setRightDockVisible, rightDockActiveTabID, rightDockAddMenuOpen, setRightDockAddMenuOpen,
  rightDockOverflowMenuOpen, setRightDockOverflowMenuOpen, clearClosedRightDockHistory, removeRightDockTabs,
} from "../store/right-dock"
import { activeDirectory, ownsWorkspaceSelection } from "../services/workspace"
import { settingsStore } from "../store/settings"
import { captureApiAuthority, isApiAuthorityCurrent, configure as configureApi } from "../services/api"
import {
  primaryWorkspaceSurface, refreshWorkLedgerViews, workLedgerSelectionRefreshToken, setWorkLedgerListRefreshToken, launcherHomeActive,
  composerIntent, settingsHydrated, setSideChatRequest, setMissionLauncherSubmitting,
  setExpertSquadLauncherSubmitting, setSelectedSubagentSessionID, primaryCenterPanel,
} from "./composer-runtime"
import { showRightDockForExplicitAction, scheduleRightDockReveal, openRightDockPanel } from "./dock"
import { consumeRsiDockCloseFocusReturn } from "../services/rsi-dock-control"
import {
  activeFileTabID, openFileTabs, fileEditorSplitOpenRequest,
  fileExplorerFolderRequest, completeFileExplorerFolderRequest,
} from "../services/file-workbench"
import { bindRightDockFileTabSync } from "../services/right-dock-file-sync"
import { boardStore } from "../store/board"
import type { ChatComposerProps } from "../components/ChatComposer"
import {
  visibleComposerReferences,
  VisibleComposerReferences as VisibleComposerReferencesSchema,
} from "@opencorvus-ai/transport-protocol"
import { projectDirectoryKey } from "../utils/project-directory"
import { listenTurnFork } from "../services/session-fork"
import { workspaceAdmissionSequence } from "../services/workspace/selection"
import { listenSessionRewindForkOpen } from "../services/rewind"
import { dialogStore } from "../store/dialog"
import { focusComposerInput } from "./navigation"
import { runMainAsync } from "./diagnostics"
import { forkCompletion, forkWorkLedgerChat, openRewoundForkConversation } from "./work-ledger-actions"
import { t, setLocale } from "../utils/i18n"
import { restoreArchivedWork } from "../services/restore-archived-work"
import { workLedgerSessionExecution } from "../services/work-ledger"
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
  sidebarNeedsReadingSpace,
  setNarrowSidebarExpanded,
  schedulePaneLayout,
} from "./layout"
import { initPaneResizers } from "../services/pane"
import { observeTooltipPointer } from "../components/ui/createTooltipInputPriority"
import { rsiDockOpen, rsiDockExpanded, rsiDockWidth, setRsiDockExpanded } from "../store/rsi-dock"
import { applyTheme, applyZoom } from "../services/theme"
import { createSelectionState } from "./selection-state"

export function createOverlayState() {
  const {
    cancelSelectionRead, setFileTextShortcutsByTabID, activeFileTextShortcuts, dockPersistence, taskBrowserPreview,
    selectionRequest, selection, refetchSelection, selectionRead, readableSelectedItem, activeComposerContext,
    selectedItem, selectionReadError, openArchivedItem, stopOwner, composerStopAction, selectionUnavailable,
    selectedArchived, archivedComposerReason, composerUnavailableReason,
  } = createSelectionState()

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
  createEffect(
    on(
      () => {
        const source = boardStore.selectedSource
        if (!source || source.kind !== "session") return undefined
        const live = workLedgerSessionExecution(source.id)
        if (!live || live.kind !== "chat") return undefined
        return [live.sessionID, live.forkCount ?? 0] as const
      },
      (next, prev) => {
        if (!next || !prev || next[0] !== prev[0] || next[1] === prev[1]) return
        const current = readableSelectedItem()
        if (current?.kind === "chat" && current.sessionID === next[0] && (current.forkCount ?? 0) !== next[1]) {
          void refreshSelection().catch(() => {
            /* The resource presents the read error with Retry. */
          })
        }
      },
      { defer: true },
    ),
  )
  createEffect(() => {
    if (!selectionRequest()) cancelSelectionRead()
  })
  onCleanup(cancelSelectionRead)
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
    onCleanup(
      listenSessionRewindForkOpen(async (request) => {
        const { origin, forkedSession } = request
        const completion = forkCompletion(forkedSession.id, origin.experience, origin, {
          admissionSequence: workspaceAdmissionSequence, selectEpoch: boardStore.selectEpoch,
          workspaceEpoch: settingsStore.workspaceEpoch,
        })
        refreshWorkLedgerViews(completion.change)
        const source = boardStore.selectedSource
        if (completion.navigation !== "open-fork" || source?.kind !== "session" || source.sessionKind !== "conversation" ||
            source.directory?.trim() !== origin.directory || source.id !== request.parentSessionID) return
        await openRewoundForkConversation(request, origin.experience)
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
    const shouldRestoreToggleFocus =
      !open &&
      (dock?.contains(focused) || focused === resizer) &&
      untrack(primaryWorkspaceSurface) === "conversation" &&
      !untrack(() => dialogStore.config.open)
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
    if (shouldRestoreToggleFocus) {
      const focusToggle = () => {
        if (rightDockOpen() || untrack(primaryWorkspaceSurface) !== "conversation" || untrack(() => dialogStore.config.open)) return
        const active = document.activeElement
        if (active && active !== document.body && active !== document.documentElement && !dock?.contains(active) && active !== resizer) {
          return
        }
        const toggle = document.querySelector<HTMLButtonElement>('[data-ui="chat-header-right-dock-toggle"]')
        if (toggle?.isConnected && !toggle.disabled && !toggle.closest("[inert]") && toggle.getClientRects().length) {
          toggle.focus({ preventScroll: true })
          return true
        }
        return false
      }
      if (!focusToggle()) {
        requestAnimationFrame(() => {
          focusToggle()
        })
      }
    }
  })

  createEffect(() => {
    const open = rsiDockOpen()
    rsiDockExpanded()
    rsiDockWidth()
    const dock = document.getElementById("rsiDock")
    const resizer = document.getElementById("rsiDockResizer")
    const leftActivityShell = document.getElementById("leftActivityShell")
    const focused = document.activeElement
    const openedFromDisplacedRail =
      open &&
      Boolean(
        focused &&
          (leftActivityShell?.contains(focused) ||
            focused.closest?.('[data-ui="titlebar-sidebar-toggle"]') ||
            focused === document.body ||
            focused === document.documentElement),
      ) &&
      sidebarCollapsedForLayout()
    const closeReturn = !open ? consumeRsiDockCloseFocusReturn() : { shouldReturn: false, selectors: [] as readonly string[] }
    const shouldReturnFocus = !open && (closeReturn.shouldReturn || dock?.contains(focused) || focused === resizer)
    if (shouldReturnFocus && !untrack(() => dialogStore.config.open)) {
      const focusToggle = () => {
        if (rsiDockOpen() || untrack(() => dialogStore.config.open)) return
        const active = document.activeElement
        if (
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          active.isConnected &&
          !dock?.contains(active) &&
          active !== resizer
        ) {
          return
        }
        for (const selector of closeReturn.selectors) {
          const toggle = document.querySelector<HTMLButtonElement>(selector)
          if (toggle?.isConnected && !toggle.disabled && !toggle.closest("[inert]") && toggle.getClientRects().length) {
            toggle.focus({ preventScroll: true })
            break
          }
        }
      }
      focusToggle()
      window.requestAnimationFrame(focusToggle)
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
    if (openedFromDisplacedRail && dock && !untrack(() => dialogStore.config.open)) {
      const focusDock = () => {
        if (!rsiDockOpen() || untrack(() => dialogStore.config.open) || dock.inert) return
        const active = document.activeElement
        if (
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          !leftActivityShell?.contains(active) &&
          !active.closest?.('[data-ui="titlebar-sidebar-toggle"]')
        ) {
          return
        }
        const target = dock.querySelector<HTMLElement>(
          '[role="radio"][aria-checked="true"]:not([disabled]), button[aria-pressed="true"]:not(:disabled), button:not(:disabled), [tabindex="0"]',
        )
        if (target?.isConnected && target.getClientRects().length > 0) {
          target.focus({ preventScroll: true })
        }
      }
      window.requestAnimationFrame(focusDock)
    }
    renderRsiDockWidth()
  })

  createEffect(() => {
    const surface = primaryWorkspaceSurface()
    if ((surface === "mission-board" || surface === "space") && rightDockOpen()) setRightDockVisible(false)
  })

  createEffect(
    on(
      () => [primaryWorkspaceSurface(), boardStore.selectEpoch, launcherHomeActive()] as const,
      () => {
        if (rsiDockExpanded()) setRsiDockExpanded(false)
        if (sidebarNeedsReadingSpace()) setNarrowSidebarExpanded(false)
      },
      { defer: true },
    ),
  )

  // body.dataset.workspace / .connection writes were dead — no CSS or JS in
  // the codebase reads either attribute. Removed (rule 10). The static
  // initial `data-workspace="offline"` in index.html is also stripped.

  createEffect(() => {
    if (!settingsHydrated()) return
    applyTheme(settingsStore.theme)
  })

  createEffect(() => {
    if (!settingsHydrated()) return
    applyZoom(settingsStore.zoom)
    measurePanelInlineSize()
    renderRightDockWidth()
    renderRsiDockWidth()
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
    const artifactSpace = document.getElementById("centerWorkbenchSpace")
    if (artifactSpace) {
      artifactSpace.dataset.open = String(primarySurface === "space")
      artifactSpace.dataset.active = String(primarySurface === "space")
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
        batch(() => {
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
        })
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

  bindRightDockFileTabSync({
    onRevealFileTab: (activeID) => {
      showRightDockForExplicitAction()
      openRightDockTab({ id: activeID, panel: "file" })
      scheduleRightDockReveal(activeID)
    },
    onBlockedFileTab: (blockedID) => {
      showRightDockForExplicitAction()
      openRightDockTab({ id: blockedID, panel: "file" })
      scheduleRightDockReveal(blockedID)
    },
  })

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

  createEffect(
    on(rsiDockOpen, (open) => {
      if (open && sidebarNeedsReadingSpace()) setNarrowSidebarExpanded(false)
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
        const activeInRail = document.activeElement
        const openedRsiFromRail =
          rsiDockOpen() && Boolean(activeInRail?.closest?.('[data-ui="work-ledger-rsi"]'))
        if (!openedRsiFromRail) {
          document.querySelector<HTMLButtonElement>('[data-ui="titlebar-sidebar-toggle"]')?.focus({ preventScroll: true })
        }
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
    renderRsiDockWidth()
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
