import type { Accessor } from "solid-js"
import type { TaskSelectionError } from "../../store/board"
import { t } from "../../utils/i18n"
import type { ConversationCardScrollRequest } from "../../services/conversation-scroll"
import type { WorkLedgerItemRow, WorkLedgerMissionRow } from "../../services/work-ledger"
import type { SubagentConversationItem } from "../../utils/subagent-presentation"
import type {
  WelcomeSuggestionItem,
  WelcomeSuggestionLaunchMode,
  WelcomeSuggestionsPayload,
} from "../../services/welcome-suggestions"
import type { ComposerIntent } from "@opencorvus-ai/transport-protocol"

export interface ConversationProps {
  container: HTMLElement
  item: () => WorkLedgerItemRow | null
  selectionReadFailed: boolean
  homeActive: boolean
  launcherIntent: ComposerIntent
  composerDraftKey: string
  onComposerIntentChange?: (intent: ComposerIntent) => void | number | undefined | Promise<void | number | undefined>
  acceptedSubmissionRevision: number
  activeSubagentSessionID?: () => string
  onOpenSubagentConversation: (sessionID: string) => void
  onOpenMissionBoard: () => void
}

export interface ConversationController {
  el: HTMLElement
  hasItems: Accessor<boolean>
  tracking: Accessor<boolean>
  hasOverflowBelow: Accessor<boolean>
  measuredContentChanged: () => void
  artifactContentChanged: () => void
  historyAnchorPinID: Accessor<string | null>
  beginCardNavigation: (request: ConversationCardScrollRequest) => {
    settle: (target: () => HTMLElement | null) => Promise<boolean>
    finish: () => void
  }
  scrollButtonMount: Accessor<HTMLElement | null>
  scrollToBottom: () => void
  scrollToBottomFromButton: (event: MouseEvent) => void

  missionContextItem: Accessor<WorkLedgerMissionRow | null>
  taskContextID: Accessor<string>
  selectedTaskTitle: Accessor<string>
  selectedTaskStatus: Accessor<string>
  selectedTaskPresentationStatus: Accessor<string>
  selectedTaskDirectoryText: Accessor<string>
  selectedTaskLoadError: Accessor<TaskSelectionError | null>
  retryTaskLoad: () => void

  homeContentActive: Accessor<boolean>
  homeProjectDirectory: Accessor<string>
  homeProjectLabel: Accessor<string>
  homePromptMount: Accessor<HTMLElement | null>
  homeAfterMount: Accessor<HTMLElement | null>
  setSuggestionsBar: (element: HTMLDivElement) => void
  setSuggestionsPointerInside: (inside: boolean) => void
  flushDeferredSuggestions: () => void
  suggestionLoadFailure: Accessor<{ error: unknown } | undefined>
  homeSuggestionFailure: Accessor<{ error: unknown } | null>
  welcomeSuggestionsPayload: Accessor<WelcomeSuggestionsPayload | undefined>
  homeSuggestions: Accessor<WelcomeSuggestionItem[]>
  refreshingSuggestions: Accessor<boolean | undefined>
  handleManualRefreshSuggestions: () => Promise<void>
  fillHomeSuggestionPrompt: (item: WelcomeSuggestionItem) => Promise<void>
}

export const ESTIMATED_CARD_HEIGHT = 320
export const VIRTUAL_BUFFER_PIXELS = ESTIMATED_CARD_HEIGHT
export const CARD_SCROLL_TARGET_MAX_FRAMES = 12

export function clipText(value: string, limit = 96): string {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
  if (!text) return ""
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 3)).trim()}...`
}

export function compactPath(value: string): string {
  const normalized = String(value || "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
  if (!normalized) return ""
  const parts = normalized.split("/").filter(Boolean)
  if (parts.length <= 4) return normalized
  return `.../${parts.slice(-3).join("/")}`
}

export function firstVisibleConversationAnchor(container: HTMLElement): { id: string; top: number } | null {
  const containerTop = container.getBoundingClientRect().top
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(".conversation-virtual-item > [data-card-id]"))
  for (const node of nodes) {
    const rect = node.getBoundingClientRect()
    if (rect.bottom <= containerTop) continue
    const id = node.dataset.cardId || ""
    if (!id) continue
    return { id, top: rect.top - containerTop }
  }
  return null
}

export function waitForAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

export function renderErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  return String(error || t("chat.render_error_unknown"))
}

export function equalConversationItems(
  previous: readonly SubagentConversationItem[],
  next: readonly SubagentConversationItem[],
): boolean {
  if (previous.length !== next.length) return false
  return previous.every((previousItem, index) => {
    const nextItem = next[index]
    if (!nextItem || previousItem.id !== nextItem.id || previousItem.kind !== nextItem.kind) return false
    if (previousItem.kind === "card") {
      return nextItem.kind === "card" && previousItem.cardID === nextItem.cardID
    }
    return (
      nextItem.kind === "subagent-grid" &&
      previousItem.sessionIDs.length === nextItem.sessionIDs.length &&
      previousItem.sessionIDs.every((sessionID, sessionIndex) => sessionID === nextItem.sessionIDs[sessionIndex])
    )
  })
}

export function rankStarterSuggestions(items: WelcomeSuggestionItem[], mode: WelcomeSuggestionLaunchMode) {
  const rank = (item: WelcomeSuggestionItem) => item.launchMode === mode ? 0 : item.launchMode === "mission" ? 1 : 2
  return [...items].sort((left, right) => rank(left) - rank(right))
}

export function starterSuggestions(mode: WelcomeSuggestionLaunchMode): WelcomeSuggestionItem[] {
  const base: WelcomeSuggestionItem[] = [
    {
      id: "long-range-orchestration",
      category: "starter",
      icon: "mission",
      label: t("chat.home_suggestion.long_range_orchestration"),
      prompt: t("chat.home_suggestion.long_range_orchestration_prompt"),
      launchMode: "mission",
    },
    {
      id: "bug",
      category: "starter",
      icon: "bug",
      label: t("chat.home_suggestion.bug"),
      prompt: t("chat.home_suggestion.bug_prompt"),
      launchMode: "code",
    },
    {
      id: "expert-squad",
      category: "starter",
      icon: "avatar-assistant",
      label: t("chat.home_suggestion.expert_squad"),
      prompt: t("chat.home_suggestion.expert_squad_prompt"),
      launchMode: "code",
    },
    {
      id: "research",
      category: "starter",
      icon: "avatar-deep-research",
      label: t("chat.home_suggestion.research"),
      prompt: t("chat.home_suggestion.research_prompt"),
      launchMode: "work",
    },
    {
      id: "webpage",
      category: "starter",
      icon: "web-search",
      label: t("chat.home_suggestion.webpage"),
      prompt: t("chat.home_suggestion.webpage_prompt"),
      launchMode: "work",
    },
    {
      id: "presentation",
      category: "starter",
      icon: "presentation",
      label: t("chat.home_suggestion.presentation"),
      prompt: t("chat.home_suggestion.presentation_prompt"),
      launchMode: "work",
    },
  ]
  return rankStarterSuggestions(base, mode)
}
