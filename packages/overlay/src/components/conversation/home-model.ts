import { createMemo, onCleanup, createSignal, createEffect, on } from "solid-js"
import { boardStore, activeTaskID } from "../../store/board"
import { settingsStore } from "../../store/settings"
import { appStore } from "../../store/app"
import { conversationSessionStore } from "../../store/conversation-session"
import { localeTag, t } from "../../utils/i18n"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { showAppDialog } from "../../services/app-dialog"
import { composerDraftAttachments, composerQuotation } from "../../services/composer-draft"
import {
  projectDirectoryHints,
  projectDirectoryKey,
  projectLedgerDisplayName,
} from "../../utils/project-directory"
import { retrySelectedTaskSelection } from "../../services/task"
import {
  workLedgerProject,
  workLedgerProjects,
  workLedgerSessionExecution,
  workLedgerTaskExecution,
} from "../../services/work-ledger"
import {
  createWelcomeSuggestionsController,
  type WelcomeSuggestionItem,
  type WelcomeSuggestionLaunchMode,
} from "../../services/welcome-suggestions"
import type { ComposerIntent } from "@opencorvus-ai/transport-protocol"
import { type ConversationProps, clipText, compactPath, rankStarterSuggestions, starterSuggestions } from "./model"

export function createHomeModel(props: ConversationProps, hasItems: () => boolean, readingKey: () => string) {
  const isSessionSource = () => boardStore.selectedSource?.kind === "session"
  const sessionBoard = () => (isSessionSource() && boardStore.board?.kind === "session" ? boardStore.board : null)
  const selectedMissionSource = createMemo(() => {
    const source = boardStore.selectedSource
    const board = boardStore.board
    if (
      source?.kind !== "session" ||
      source.sessionKind !== "mission" ||
      board?.kind !== "session" ||
      board.sessionID !== source.id ||
      boardStore.taskSwitching
    )
      return null
    return source
  })
  const missionContextItem = createMemo(() => {
    const source = selectedMissionSource()
    const item = props.item()
    if (!source || item?.kind !== "mission" || item.sessionID !== source.id ||
      projectDirectoryKey(item.directory) !== projectDirectoryKey(source.directory || "")) return null
    if (hasItems() && !item.pendingPromptText) return null
    return item
  })
  const missionContextReadingKey = createMemo(() => !hasItems() && missionContextItem() ? readingKey() : "")
  const currentTaskID = () => (isSessionSource() ? "" : String(activeTaskID() || boardStore.board?.task?.id || ""))
  const taskContextItem = () => {
    if (isSessionSource()) return null
    const taskID = currentTaskID()
    const tasks = [...boardStore.tasks, ...boardStore.pendingTasks]
    if (taskID) {
      return tasks.find((item) => item.task.id === taskID) || null
    }
    return null
  }
  const taskContextID = () => {
    const item = taskContextItem()
    return currentTaskID() || String(item?.task?.id || "")
  }
  const selectedTaskItem = () => {
    const taskID = currentTaskID()
    if (!taskID) return null
    return (
      boardStore.tasks.find((item) => item.task.id === taskID) ||
      boardStore.pendingTasks.find((item) => item.task.id === taskID) ||
      null
    )
  }
  const selectedBoardTask = () => boardStore.board?.task ?? null
  const selectedTaskTitle = () => {
    if (isSessionSource()) {
      const sessionID = String(boardStore.selectedSource?.id || "")
      const ledgerSession = sessionID ? workLedgerSessionExecution(sessionID) : null
      return clipText(sessionBoard()?.title || ledgerSession?.title || sessionID)
    }
    const item = selectedTaskItem() || taskContextItem()
    const ledgerTask = currentTaskID() ? workLedgerTaskExecution(currentTaskID()) : null
    return clipText(
      item?.task?.title || selectedBoardTask()?.title || ledgerTask?.title || currentTaskID(),
    )
  }
  const selectedTaskStatus = () => {
    if (isSessionSource()) return String(sessionBoard()?.status || "")
    const item = selectedTaskItem() || taskContextItem()
    if (item && "requestID" in item) return "running"
    return String(item?.task?.status || selectedBoardTask()?.status || "")
  }
  const selectedTaskPresentationStatus = () => selectedTaskStatus().trim() || "idle"
  const selectedTaskDirectoryText = () => {
    if (isSessionSource()) return compactPath(sessionBoard()?.directory || "")
    const item = selectedTaskItem() || taskContextItem()
    return compactPath(item?.task?.directory || selectedBoardTask()?.directory || "")
  }
  const selectedTaskLoadError = () => {
    const failure = boardStore.taskSelectionError
    return failure?.taskID === currentTaskID() ? failure : null
  }
  const homeContentActive = () => props.homeActive && !taskContextID() && !selectedTaskLoadError() && !hasItems()
  const retryTaskLoad = () => {
    void retrySelectedTaskSelection().catch(() => undefined)
  }
  const selectedSessionDirectory = () => {
    if (!isSessionSource()) return ""
    const sessionID = String(boardStore.selectedSource?.id || "")
    const session = conversationSessionStore.sessions.find((item) => item.id === sessionID)
    return String(sessionBoard()?.directory || session?.directory || "").trim()
  }
  const homeProjectDirectory = () => selectedSessionDirectory() || settingsStore.directory.trim()
  const homeProjectName = (directory: string, customName?: string) =>
    projectLedgerDisplayName({
      directory,
      customName,
      unknownName: directory,
      implicitProjectName: t("work_ledger.implicit_project_row"),
    })
  const homeProjectLabel = createMemo(() => {
    if (!homeContentActive()) return ""
    const directory = homeProjectDirectory()
    const project = workLedgerProject(directory)
    const name = homeProjectName(directory, project?.title)
    if (!project) return name
    const projects = workLedgerProjects().map((row) => ({
      directory: row.directory,
      name: homeProjectName(row.directory, row.title),
    }))
    const hint = projectDirectoryHints(projects).get(project.directory)
    return hint ? t("chat.home_project_with_context", { name, hint }) : name
  })
  const currentLaunchMode = createMemo<WelcomeSuggestionLaunchMode>(() =>
    props.launcherIntent.conversationTarget === "mission"
      ? "mission"
      : props.launcherIntent.productPillar === "code"
        ? "code"
        : "work",
  )

  const fallbackHomeSuggestions = createMemo(() => starterSuggestions(currentLaunchMode()))

  const suggestionOwner = createMemo(() => ({
    authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch,
    directory: homeProjectDirectory(), locale: localeTag(), launchMode: currentLaunchMode(),
    active: homeContentActive() && appStore.connected,
  }))
  const [suggestionsPointerInside, setSuggestionsPointerInside] = createSignal(false)
  let suggestionsBarEl: HTMLDivElement | undefined

  // Mission requires text to submit, but staged files and quotes already belong to a draft.
  const hasHomeDraft = (text: string) =>
    Boolean(text.trim() || composerDraftAttachments(props.composerDraftKey).length || composerQuotation(props.composerDraftKey))

  const canHotSwapSuggestions = () => {
    if (suggestionsPointerInside()) return false
    if (suggestionsBarEl && document.activeElement && suggestionsBarEl.contains(document.activeElement)) return false
    const textarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    return !hasHomeDraft(textarea?.value ?? "")
  }

  const suggestionController = createWelcomeSuggestionsController(suggestionOwner, canHotSwapSuggestions)
  const { suggestions, flushDeferredSuggestions } = suggestionController
  const welcomeSuggestionsPayload = () => suggestions()?.accepted
  const refreshingSuggestions = () => suggestions()?.loading
  const handleManualRefreshSuggestions = () => suggestionController.load(true)
  createEffect(on(suggestionOwner, () => {
    void suggestionController.load()
    onCleanup(suggestionController.retire)
  }))

  const homeSuggestions = createMemo<WelcomeSuggestionItem[]>(() => {
    const payload = welcomeSuggestionsPayload()
    if (!payload || payload.items.length === 0) return fallbackHomeSuggestions()
    return payload.source === "starter" ? rankStarterSuggestions(payload.items, currentLaunchMode()) : payload.items
  })

  const homeSuggestionScope = suggestionOwner
  const [homeSuggestionFailure, setHomeSuggestionFailure] = createSignal<{ error: unknown } | null>(null)
  createEffect(on(homeSuggestionScope, () => setHomeSuggestionFailure(null)))
  const fillHomeSuggestionPrompt = async (item: WelcomeSuggestionItem) => {
    const value = item.prompt
    const textarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (!textarea || textarea.disabled || textarea.readOnly) return
    const draft = textarea.value
    const authority = captureApiAuthority()
    const scope = homeSuggestionScope()
    const ownsHome = () =>
      textarea.isConnected &&
      !textarea.disabled &&
      !textarea.readOnly &&
      homeContentActive() &&
      isApiAuthorityCurrent(authority) &&
      homeSuggestionScope() === scope &&
      document.querySelector("#solidChatComposer textarea") === textarea
    const current = () => ownsHome() && textarea.value === draft
    setHomeSuggestionFailure(null)
    if (draft.trim()) {
      try {
        const result = await showAppDialog({
          title: t("chat.home_suggestion.replace_title"),
          message: t("chat.home_suggestion.replace_message", { example: value }),
          okLabel: t("chat.home_suggestion.replace_confirm"),
          cancelLabel: t("chat.home_suggestion.keep_draft"),
          cancel: true,
          openingGuard: current,
          returnFocusTarget: () => ownsHome() ? textarea : null,
        })
        if (!result.confirmed) return
      } catch (error) {
        if (current()) setHomeSuggestionFailure({ error })
        return
      }
    }
    if (!current()) return
    let expectedSelectionEpoch = scope.selectionEpoch
    if (!hasHomeDraft(draft) && item.launchMode && item.launchMode !== currentLaunchMode() && props.onComposerIntentChange) {
      const nextIntent: ComposerIntent =
        item.launchMode === "mission"
          ? { productPillar: props.launcherIntent.productPillar, conversationTarget: "mission" }
          : { productPillar: item.launchMode, conversationTarget: "chat" }
      const acceptedEpoch = await props.onComposerIntentChange(nextIntent)
      if (typeof acceptedEpoch === "number") expectedSelectionEpoch = acceptedEpoch
      const next = suggestionOwner()
      if (!next.active || !isApiAuthorityCurrent(authority) || next.selectionEpoch !== expectedSelectionEpoch ||
          next.directory !== scope.directory || next.locale !== scope.locale || next.launchMode !== item.launchMode) return
    }
    const activeTextarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (!activeTextarea || activeTextarea.disabled || activeTextarea.readOnly) return
    activeTextarea.value = value
    activeTextarea.dispatchEvent(new Event("input", { bubbles: true }))
    activeTextarea.focus()
  }

  return {
    missionContextReadingKey, missionContextItem, taskContextID, selectedTaskTitle, selectedTaskStatus,
    selectedTaskPresentationStatus, selectedTaskDirectoryText, selectedTaskLoadError, retryTaskLoad,
    homeContentActive, homeProjectDirectory, homeProjectLabel,
    setSuggestionsBar: (element: HTMLDivElement) => { suggestionsBarEl = element }, setSuggestionsPointerInside,
    flushDeferredSuggestions, suggestionLoadFailure: () => suggestions()?.failure, homeSuggestionFailure,
    welcomeSuggestionsPayload, homeSuggestions, refreshingSuggestions, handleManualRefreshSuggestions,
    fillHomeSuggestionPrompt,
  }
}
