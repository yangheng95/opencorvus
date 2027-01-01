import {
  ownsWorkspaceSelection,
  requestWorkspaceSelection,
  supersedePendingWorkspaceSelection,
  activeDirectory,
  openGlobalChatLauncher,
  isMissingProjectDirectoryError,
  applyDirectory,
} from "../services/workspace"
import {
  type ApiAuthority,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  isApiAuthorityCurrent,
  apiJson,
} from "../services/api"
import { closeConfigDialog } from "../services/config-dialog-control"
import { appStore } from "../store/app"
import { t } from "../utils/i18n"
import { boardStore, setSelectedSource, clearBoard, setBoardStore, activeTaskID } from "../store/board"
import {
  primaryWorkspaceSurface,
  setPrimaryWorkspaceSurface,
  setComposerIntent,
  panelComposerDraftKey,
  newRequestComposerDraftKey,
  finishInitialWorkspacePresentation,
  setPrimaryCenterPanel,
} from "./composer-runtime"
import { workLedgerActiveItem } from "../services/work-ledger"
import { resetCenterWorkbenchToPrimaryPanel } from "./dock"
import { selectTask } from "../services/task"
import { resolveTaskLocationDirectory } from "../services/init.restore"
import { productPillarFromConversationExperience, type ComposerIntent } from "@opencorvus-ai/transport-protocol"
import { bumpWorkspaceEpoch, settingsStore } from "../store/settings"
import { selectConversationSession } from "../services/conversation-session"
import { type AutomationRunSession } from "../services/automations"
import { composerDraftText, setComposerDraft, setComposerDraftIntent } from "../services/composer-draft"
import { runMainAsync, runUserNavigation } from "./diagnostics"
import { launcherComposerIntent, rememberProjectComposerIntent } from "../services/project-composer-preferences"
import {
  composerWorkspaceLocation,
  pushWorkspaceLocation,
  replaceWorkspaceLocation,
  withWorkspaceHistoryNavigation,
  workspaceLocationFromSearch,
  type WorkspaceLocation,
} from "../services/workspace-location"
import { stopSSE, startSSE } from "../services/sse"
import { retireChatRequestProjection, setChatAttachments } from "../store/messages"
import { clearComposerModelProjection, projectComposerModelFromSession } from "../services/composer-model"
import { retireConversationSource, resetConversationProjection, loadConversation } from "../services/conversation"
import { batch } from "solid-js"
import { loadConversationUiStateForSource } from "../store/conversation-ui"
import { loadMissionStatus } from "../services/mission"
import { directoryScopedPath } from "../services/task-path"
import { setPendingArtifactSpaceIntent } from "../services/artifact-space"
import { setRightDockExpanded, setRightDockVisible } from "../store/right-dock"

export function assertUserNavigationCurrent(selectionEpoch: number): void {
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Workspace navigation superseded", "AbortError")
}

export type WorkspaceSettingsDismissal = (selectionEpoch: number) => Promise<void>

async function revealCurrentConversationFromBoard(
  authority: ApiAuthority,
  selectionEpoch: number,
  location: WorkspaceLocation,
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  assertUserNavigationCurrent(selectionEpoch)
  await dismissSettings(selectionEpoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(selectionEpoch)
  if (primaryWorkspaceSurface() !== "conversation") setPrimaryWorkspaceSurface("conversation")
  setRightDockExpanded(false)
  pushWorkspaceLocation(location)
}

export async function selectWorkLedgerProject(
  directory: string,
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.new_chat_missing_directory"))
  // Reserve the same intent as Task/Session navigation before reading the path.
  const admission = await requestWorkspaceSelection({ kind: "project", directory: projectDirectory }, async () => {
    if (!appStore.connected) return
    try {
      await apiJson(`path?${new URLSearchParams({ directory: projectDirectory })}`, { authority })
    } catch (error) {
      if (isMissingProjectDirectoryError(error, projectDirectory)) {
        throw new Error(`${t("cwd.path_missing")}: ${projectDirectory}`, { cause: error })
      }
      throw error
    }
  })
  if (admission.kind === "unchanged") return
  await dismissSettings(admission.epoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  const intent = launcherComposerIntent(settingsStore.serverUrl, projectDirectory)
  setComposerIntent(intent)
  resetCenterWorkbenchToPrimaryPanel(
    intent.conversationTarget === "mission" ? "mission" : "chat",
    false,
    projectDirectory,
  )
  const applied = await applyDirectory(projectDirectory, {
    openProjectHome: true,
    save: true,
    restoreWorkspace: false,
    selectionEpoch: admission.epoch,
    authority,
  })
  if (!applied || !isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
  bumpWorkspaceEpoch()
  finishInitialWorkspacePresentation()
  focusReadyComposerForSelection(admission.epoch, authority, focusOrigin)
}

export async function selectTaskWithUILifecycle(
  taskID: string,
  directory: string,
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const openingEpoch = boardStore.selectEpoch
  const admission = await requestWorkspaceSelection({ kind: "task", id: taskID, directory })
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") {
    await revealCurrentConversationFromBoard(authority, openingEpoch, { kind: "task", taskID }, dismissSettings)
    focusReadyComposerForSelection(openingEpoch, authority, focusOrigin)
    return
  }
  await dismissSettings(admission.epoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  const row = workLedgerActiveItem({ taskID, sessionID: undefined })
  if (row?.kind === "task") {
    setComposerIntent({ productPillar: row.productPillar, conversationTarget: "mission" })
  }
  resetCenterWorkbenchToPrimaryPanel("task", false, directory)
  await selectTask(taskID, { directory, selectionEpoch: admission.epoch, authority })
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
  focusReadyComposerForSelection(admission.epoch, authority, focusOrigin)
}

export async function selectConversationWithUILifecycle(
  sessionID: string,
  directory: string,
  experience: "chat" | "work",
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const openingEpoch = boardStore.selectEpoch
  const admission = await requestWorkspaceSelection({
    kind: "session",
    id: sessionID,
    directory,
    sessionKind: "conversation",
    experience,
  })
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") {
    await revealCurrentConversationFromBoard(
      authority,
      openingEpoch,
      { kind: "conversation", sessionID, directory, experience },
      dismissSettings,
    )
    focusReadyComposerForSelection(openingEpoch, authority, focusOrigin)
    return
  }
  await dismissSettings(admission.epoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  setComposerIntent({ productPillar: productPillarFromConversationExperience(experience), conversationTarget: "chat" })
  bumpWorkspaceEpoch()
  resetCenterWorkbenchToPrimaryPanel("chat", false, directory)
  try {
    await selectConversationSession({ sessionID, directory, experience, selectionEpoch: admission.epoch, authority })
  } catch (error) {
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(admission.epoch)) return
    throw error
  }
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
  focusReadyComposerForSelection(admission.epoch, authority, focusOrigin)
}

export async function openAutomationSession(session: AutomationRunSession): Promise<void> {
  if (session.kind === "mission") {
    if (!session.productPillar) throw new Error("Mission automation session is missing its persisted product pillar")
    await openMissionWithUILifecycle({ sessionID: session.id, productPillar: session.productPillar }, session.directory)
    return
  }
  await selectConversationWithUILifecycle(session.id, session.directory, session.experience ?? "chat")
}

let cancelPendingComposerFocus: (() => void) | undefined

function tryFocusLiveComposer(origin: Element | null): boolean {
  const active = document.activeElement
  const originDialog = origin?.closest('dialog, [role="dialog"]')
  const focusStillWaiting =
    !active ||
    active === origin ||
    active === document.body ||
    active === document.documentElement ||
    !active.isConnected ||
    active.id === "chatScroll" ||
    Boolean(originDialog && originDialog.contains(active))
  if (!focusStillWaiting) return true
  const target = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
  if (
    target?.isConnected &&
    !target.disabled &&
    target.getClientRects().length > 0 &&
    !target.closest('[inert], [hidden], [aria-hidden="true"]')
  ) {
    target.focus({ preventScroll: true })
    return document.activeElement === target
  }
  return false
}

export function focusReadyComposerForSelection(
  selectionEpoch: number,
  authority: ApiAuthority,
  origin: Element | null,
): void {
  cancelPendingComposerFocus?.()
  cancelPendingComposerFocus = undefined
  if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) return
  if (tryFocusLiveComposer(origin)) return

  let settled = false
  let frame: number | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let observer: MutationObserver | undefined
  const originDialog = origin?.closest('dialog, [role="dialog"]')

  const cleanup = () => {
    if (settled) return
    settled = true
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    if (timeout !== undefined) clearTimeout(timeout)
    timeout = undefined
    observer?.disconnect()
    observer = undefined
    document.removeEventListener("focusin", handleFocusIn, true)
    if (cancelPendingComposerFocus === cleanup) cancelPendingComposerFocus = undefined
  }

  const check = () => {
    frame = undefined
    if (settled) return
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) {
      cleanup()
      return
    }
    if (tryFocusLiveComposer(origin)) cleanup()
  }

  const scheduleCheck = () => {
    if (settled || frame !== undefined) return
    frame = requestAnimationFrame(check)
  }

  const handleFocusIn = (event: FocusEvent) => {
    if (settled) return
    const target = event.target
    if (
      target instanceof Element &&
      target !== document.body &&
      target !== document.documentElement &&
      target !== origin &&
      target.id !== "chatScroll" &&
      !(originDialog && originDialog.contains(target))
    ) {
      cleanup()
    }
  }

  cancelPendingComposerFocus = cleanup
  document.addEventListener("focusin", handleFocusIn, true)
  if (typeof MutationObserver !== "undefined" && document.body) {
    observer = new MutationObserver(scheduleCheck)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["disabled", "inert", "hidden", "aria-hidden"],
    })
  }
  timeout = setTimeout(cleanup, 10_000)
  queueMicrotask(scheduleCheck)
}

export function focusComposerInput(origin: Element | null): void {
  const target = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
  queueMicrotask(() => {
    if (document.activeElement !== origin && document.activeElement !== document.body) return
    if (
      target?.isConnected &&
      !target.disabled &&
      target.getClientRects().length &&
      !target.closest('[inert], [hidden], [aria-hidden="true"]')
    )
      target.focus({ preventScroll: true })
  })
}

async function applyComposerIntent(
  intent: ComposerIntent,
  selectionEpoch: number,
  focusOrigin: Element | null,
  authority = captureApiAuthority(),
  retainProjectFiles = false,
): Promise<void> {
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(selectionEpoch)
  const currentDraftKey = panelComposerDraftKey()
  const launcherDraftKey = newRequestComposerDraftKey()
  const currentDraft = composerDraftText(currentDraftKey)
  if (currentDraftKey !== launcherDraftKey && currentDraft) setComposerDraft(launcherDraftKey, currentDraft, intent)
  else setComposerDraftIntent(launcherDraftKey, intent)
  setComposerIntent(intent)
  runMainAsync("composer.remember-project-intent", () => rememberProjectComposerIntent(activeDirectory(), intent))
  resetCenterWorkbenchToPrimaryPanel(intent.conversationTarget === "mission" ? "mission" : "chat", retainProjectFiles)
  await selectTask("", { preserveComposerAttachments: true, selectionEpoch, authority })
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(selectionEpoch)
  finishInitialWorkspacePresentation()
  focusComposerInput(focusOrigin)
}

export async function handleComposerIntentChangeWithEpoch(intent: ComposerIntent): Promise<number | undefined> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection("project-launch")
  if (admission.kind === "unchanged") return undefined
  await closeConfigDialog()
  assertApiAuthorityCurrent(authority)
  await applyComposerIntent(intent, admission.epoch, focusOrigin, authority, admission.retainedProjectFiles)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  replaceWorkspaceLocation(composerWorkspaceLocation(activeDirectory(), intent))
  return admission.epoch
}

export async function handleComposerIntentChange(intent: ComposerIntent): Promise<void> {
  await handleComposerIntentChangeWithEpoch(intent)
}

export async function openGlobalComposer(
  requested: ComposerIntent,
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection()
  if (admission.kind === "unchanged") return
  try {
    await dismissSettings(admission.epoch)
    assertApiAuthorityCurrent(authority)
    assertUserNavigationCurrent(admission.epoch)
    const intent = launcherComposerIntent(settingsStore.serverUrl, "", requested)
    const location = composerWorkspaceLocation("", intent)
    pushWorkspaceLocation(location)
    await openGlobalChatLauncher(admission.epoch)
    assertApiAuthorityCurrent(authority)
    await applyComposerIntent(intent, admission.epoch, focusOrigin, authority)
    assertApiAuthorityCurrent(authority)
    assertUserNavigationCurrent(admission.epoch)
    replaceWorkspaceLocation(location)
  } catch (error) {
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(admission.epoch)) return
    throw error
  }
}

export async function openMissionWithUILifecycle(
  result: Parameters<typeof openMissionSession>[0],
  directory: string,
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const openingEpoch = boardStore.selectEpoch
  const admission = await requestWorkspaceSelection({
    kind: "session",
    id: result.sessionID,
    directory,
    sessionKind: "mission",
  })
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") {
    await revealCurrentConversationFromBoard(
      authority,
      openingEpoch,
      { kind: "mission", sessionID: result.sessionID, directory },
      dismissSettings,
    )
    focusReadyComposerForSelection(openingEpoch, authority, focusOrigin)
    return
  }
  await dismissSettings(admission.epoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  resetCenterWorkbenchToPrimaryPanel("mission", false, directory)
  let handoffOrigin: Element | null = focusOrigin
  const activeBeforeLoad = document.activeElement
  if (
    !activeBeforeLoad ||
    activeBeforeLoad === focusOrigin ||
    activeBeforeLoad === document.body ||
    !activeBeforeLoad.isConnected
  ) {
    const viewport = document.getElementById("chatScroll")
    if (viewport?.getClientRects().length && !viewport.closest('[inert], [hidden], [aria-hidden="true"]')) {
      viewport.focus({ preventScroll: true })
      handoffOrigin = viewport
    }
  }
  await openMissionSession(result, directory, admission.epoch, authority)
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
  focusReadyComposerForSelection(admission.epoch, authority, handoffOrigin)
}

export async function openMissionSession(
  result: {
    sessionID: string
    missionID?: string
    created?: boolean
    productPillar: "code" | "work"
    title?: string
  },
  directory: string,
  selectionEpoch: number,
  authority = captureApiAuthority(),
): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  const owns = () => ownsWorkspaceSelection(selectionEpoch) && isApiAuthorityCurrent(authority)
  const missionDirectory = directory.trim()
  if (!missionDirectory) throw new Error("openMissionSession: directory is required")
  if (!owns()) {
    return false
  }
  const source = {
    kind: "session" as const,
    id: result.sessionID,
    directory: missionDirectory,
    sessionKind: "mission" as const,
  }
  const ownsSource = () => {
    const selected = boardStore.selectedSource
    return owns() && selected?.kind === "session" && selected.sessionKind === "mission" &&
      selected.id === source.id && selected.directory === source.directory
  }
  const retireFailedMission = () => {
    if (!ownsSource()) return
    clearComposerModelProjection()
    batch(() => {
      resetConversationProjection({ scrollIntent: "bottom", cause: "mission-session-switch-failed" })
      clearBoard()
      setSelectedSource(null)
      setPrimaryCenterPanel("mission")
    })
  }
  stopSSE()
  retireChatRequestProjection()
  clearComposerModelProjection()
  retireConversationSource()
  setChatAttachments([])
  batch(() => {
    loadConversationUiStateForSource(source, authority)
    resetConversationProjection({ scrollIntent: "bottom", cause: "mission-session-switch" })
    setSelectedSource(source)
    clearBoard()
    setBoardStore("taskSwitching", true)
  })
  try {
    const applied = await applyDirectory(missionDirectory, {
      save: true,
      restoreWorkspace: false,
      preserveSelection: true,
      selectionEpoch,
      authority,
    })
    if (!applied) {
      retireFailedMission()
      return false
    }
    if (!ownsSource()) return false
    setComposerIntent({ productPillar: result.productPillar, conversationTarget: "mission" })
    void projectComposerModelFromSession(
      { sessionID: result.sessionID, directory: missionDirectory, authority },
      ownsSource,
    )
    await loadConversation(source, {
      scrollIntent: "bottom",
      resetCause: "mission-session-hydrate",
      directory: missionDirectory,
      authority,
    })
    if (!ownsSource()) return false
    startSSE(source, 0, { directory: missionDirectory, authority, refreshComposerModelOnConnect: false })
    setPrimaryCenterPanel("mission")
    pushWorkspaceLocation({ kind: "mission", sessionID: result.sessionID, directory: missionDirectory })
    return true
  } catch (error) {
    if (!owns()) return false
    retireFailedMission()
    throw error
  } finally {
    if (owns()) setBoardStore("taskSwitching", false)
  }
}

export function presentInitialWorkspace(): void {
  if (activeTaskID() && boardStore.selectedSource?.kind === "task") setPrimaryCenterPanel("task")
  finishInitialWorkspacePresentation()
}

function replaySettingsDismissal(owns: () => boolean): WorkspaceSettingsDismissal {
  return async () => {
    if (!owns()) throw new DOMException("History navigation superseded", "AbortError")
    await closeConfigDialog()
    if (!owns()) throw new DOMException("History navigation superseded", "AbortError")
  }
}

export async function restoreClientLocation(
  location: WorkspaceLocation, authority: ApiAuthority, ownsReplay: () => boolean = () => true,
): Promise<void> {
  if (!ownsReplay()) return
  assertApiAuthorityCurrent(authority)
  if (location.kind === "mission-board") {
    await closeConfigDialog()
    if (!ownsReplay()) return
    assertApiAuthorityCurrent(authority)
    batch(() => {
      setRightDockVisible(false)
      setPrimaryWorkspaceSurface("mission-board")
    })
    replaceWorkspaceLocation({ kind: "mission-board" })
    return
  }
  if (location.kind === "space") {
    await closeConfigDialog()
    if (!ownsReplay()) return
    assertApiAuthorityCurrent(authority)
    batch(() => {
      setPendingArtifactSpaceIntent({
        resetFilters: true,
        directory: location.directory ?? "",
        category: location.category ?? "all",
        ownerKind: location.ownerKind ?? "all",
        pinnedOnly: Boolean(location.pinnedOnly),
        includeArchived: Boolean(location.includeArchived),
        includeForkCopies: Boolean(location.includeForkCopies),
        sort: location.sort ?? "newest",
        layout: location.layout ?? "grid",
        ...(location.entryID ? { entryID: location.entryID } : {}),
        search: location.search ?? "",
      })
      setRightDockVisible(false)
      setPrimaryWorkspaceSurface("space")
    })
    return
  }
  if (location.kind === "project") {
    await selectWorkLedgerProject(location.directory, replaySettingsDismissal(ownsReplay))
    return
  }
  if (location.kind === "launcher") {
    await openGlobalComposer(
      { productPillar: location.productPillar, conversationTarget: location.conversationTarget },
      replaySettingsDismissal(ownsReplay),
    )
    return
  }
  if (location.kind === "conversation") {
    await selectConversationWithUILifecycle(
      location.sessionID, location.directory, location.experience, replaySettingsDismissal(ownsReplay),
    )
    return
  }
  const selectionEpoch = boardStore.selectEpoch
  const workspaceEpoch = settingsStore.workspaceEpoch
  const owns = () =>
    ownsReplay() && isApiAuthorityCurrent(authority) &&
    boardStore.selectEpoch === selectionEpoch &&
    settingsStore.workspaceEpoch === workspaceEpoch
  if (location.kind === "task") {
    const directory = await resolveTaskLocationDirectory(location.taskID, authority, selectionEpoch).catch(error => {
      if (owns()) throw error
      return undefined
    })
    if (!directory || !owns()) return
    await selectTaskWithUILifecycle(location.taskID, directory, replaySettingsDismissal(ownsReplay))
    return
  }
  let mission: Awaited<ReturnType<typeof loadMissionStatus>>
  try {
    const session = await apiJson<{ kind: string; metadata?: { mission?: { id?: string } } }>(
      directoryScopedPath(`session/${encodeURIComponent(location.sessionID)}`, location.directory),
      { authority },
    )
    if (!owns()) return
    const missionID = session.metadata?.mission?.id
    if (session.kind !== "mission" || !missionID)
      throw new Error("Mission workspace location requires a persisted Mission session")
    mission = await loadMissionStatus({ missionID, directory: location.directory, authority })
    if (!owns()) return
    if (mission.sessionID !== location.sessionID)
      throw new Error("Mission workspace location differs from its persisted Mission")
  } catch (error) {
    if (!owns()) return
    throw error
  }
  await openMissionWithUILifecycle(mission, mission.directory, replaySettingsDismissal(ownsReplay))
}

export function installWorkspaceHistoryNavigation(): () => void {
  if (typeof window === "undefined") return () => {}
  const onPopState = () => {
    let location: WorkspaceLocation | null
    try {
      location = workspaceLocationFromSearch(window.location.search)
    } catch {
      return
    }
    const authority = captureApiAuthority()
    runUserNavigation("workspace-history.popstate", () =>
      withWorkspaceHistoryNavigation(async (ownsReplay) => {
        if (!location || location.kind === "space" || location.kind === "mission-board") {
          supersedePendingWorkspaceSelection()
          // Retiring a partial selection can clear the URL. Keep this popstate destination.
          replaceWorkspaceLocation(location)
        }
        if (!location) {
          setPrimaryWorkspaceSurface("conversation")
          return
        }
        await restoreClientLocation(location, authority, ownsReplay)
      }),
    )
  }
  window.addEventListener("popstate", onPopState)
  return () => window.removeEventListener("popstate", onPopState)
}
