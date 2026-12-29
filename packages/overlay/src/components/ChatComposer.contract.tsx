import type { QueueDockProps } from "./QueueDock"
import type { panelMessage } from "../services/chat"
import type { ComposerExpertSquadPackage, ComposerExpertSquadSearch } from "../services/composer-expert-squad-catalog"
import type { JSX } from "solid-js"
import { type AcceptedSessionInput } from "../store/messages"
import { type ComposerProjectOperation } from "../services/workspace"
import type { ConversationExperience } from "../store/conversation-session"
import { type ApiAuthority } from "../services/api"
import { type VisibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { sameDraftAttachments, type ComposerDraftRevision } from "../services/composer-draft"
import type {
  ExpertSquadMarketIndexItem, ExpertSquadMarketInstallOutcome, ExpertSquadOption,
} from "../services/expert-squad"
import { type SessionInboxLane } from "../store/session-inbox"
import { type ComposerReferenceOrigin } from "./ComposerReferenceSelector"
import type { ChatAttachment } from "../services/attachment-reference"
import type { ComposerIntent, ProductPillar } from "@opencorvus-ai/transport-protocol"
import type { WorkLedgerKind } from "../services/work-ledger"
import { ComposerMentionDirectiveError } from "../services/composer-mention"
import {
  ComposerCommandError, composerSlashQueryKey, slashOptionRunsOnEnter,
  type ComposerSlashOption, type ComposerSlashQuery,
} from "../services/composer-command"
import { isPlainEscapeKey } from "../utils/keyboard"

export type { ChatAttachment }

type ResolvedSquadSelection = { status: "ready"; unavailableIDs: string[] }

export type ComposerSquadSelection =
  | { status: "pending"; promise?: Promise<ResolvedSquadSelection | undefined> }
  | { status: "failed"; error: string }
  | ResolvedSquadSelection

/** Exact zero-argument commands fall through to each surface's normal submit handler. */
export function handleComposerSlashKeyDown(event: KeyboardEvent, menu: {
  activeSlashQuery: () => ComposerSlashQuery | null
  selectedSlashOption: () => ComposerSlashOption | null
  moveSlashHighlight: (delta: number) => void
  selectSlashOption: (option: ComposerSlashOption) => void
  setDismissedSlashQueryKey: (key: string) => void
}): boolean {
  const query = menu.activeSlashQuery()
  if (!query || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault()
    menu.moveSlashHighlight(event.key === "ArrowDown" ? 1 : -1)
    return true
  }
  if (event.key === "Tab" || event.key === "Enter") {
    const option = menu.selectedSlashOption()
    if (event.key === "Enter" && (!option || slashOptionRunsOnEnter(option, query))) {
      menu.setDismissedSlashQueryKey(composerSlashQueryKey(query))
      return false
    }
    event.preventDefault()
    if (option) menu.selectSlashOption(option)
    return true
  }
  if (isPlainEscapeKey(event)) {
    event.preventDefault()
    event.stopPropagation()
    menu.setDismissedSlashQueryKey(composerSlashQueryKey(query))
    return true
  }
  return false
}

export const sameAttachmentReferences = sameDraftAttachments

export interface ActiveComposerSubmission {
  generation: number
  key: string
  epoch: number
}

/**
 * Scope an in-flight submission lock strictly to the draft key and selection
 * epoch that own it so switching to another session or launching a new chat
 * while an earlier request streams never disables the newly selected composer.
 */
export function isComposerSubmissionActiveForScope(
  active: ActiveComposerSubmission | undefined,
  currentKey: string,
  currentEpoch: number,
): boolean {
  return Boolean(active && active.key === currentKey && active.epoch === currentEpoch)
}

/**
 * Decides which composer inputs belong to an accepted submission and may be
 * cleared without clobbering newly authored text or newly staged attachments.
 */
export function planAcceptedComposerCleanup(input: {
  ownsCurrentScope: boolean
  authorityCurrent: boolean
  authoredText: string
  revision: ComposerDraftRevision | undefined
  currentRevision?: ComposerDraftRevision
  currentAttachments: readonly ChatAttachment[]
  sentAttachments: readonly ChatAttachment[]
}): {
  clearSentAttachments: boolean
  clearDraftRevision: boolean
} {
  const submitted = input.revision?.entry
  const current = input.currentRevision?.entry
  const attachmentsUnchanged = sameAttachmentReferences(input.currentAttachments, input.sentAttachments) &&
    submitted?.attachments?.every((item, i) =>
      item.attachmentRevision === current?.attachments?.[i]?.attachmentRevision) !== false
  const clearSentAttachments = input.authorityCurrent && input.ownsCurrentScope &&
    input.sentAttachments.length > 0 && attachmentsUnchanged
  const clearDraftRevision = input.authorityCurrent && submitted?.text === input.authoredText &&
    submitted.draftEpoch === current?.draftEpoch && (!input.ownsCurrentScope || attachmentsUnchanged)
  return { clearSentAttachments, clearDraftRevision }
}

export interface ComposerSubmissionError {
  cause: unknown
  outcome: "preparation_failed" | "receipt_unconfirmed" | "accepted"
  authoredText?: string
  acceptedInput?: AcceptedSessionInput
  unconfirmedRequest?: { sessionID: string; requestID: string }
}

/**
 * Pre-dispatch mention directive validation errors strictly describe the
 * failed draft text; clear them as soon as the operator edits the draft so
 * stale validation banners do not linger over corrected text.
 */
export function shouldClearComposerSubmissionErrorOnTextEdit(
  failure: ComposerSubmissionError | undefined,
  currentText: string,
): boolean {
  return Boolean(
    failure &&
      (failure.cause instanceof ComposerMentionDirectiveError || failure.cause instanceof ComposerCommandError) &&
      failure.authoredText !== currentText,
  )
}

export type ComposerLaunchMode = "work" | "code" | "mission"

export interface ComposerLaunchModeOption {
  value: ComposerLaunchMode
  label: string
  description: string
  icon: "work" | "terminal" | "mission"
}

interface ComposerSkillOption {
  name: string
  description?: string
}

interface ComposerSubmitDirectives {
  expertSquadIDs: string[]
  missionSkillNames: string[]
  queueLane?: SessionInboxLane
  slashCommand?: { name: string; arguments: string; quotationText?: string }
}

export type ComposerDispatchInfo = string | { sessionID: string; requestID: string }

export interface ComposerSubmissionCallbacks {
  onScope: (draftKey: string, selectionEpoch: number) => void
  onDispatch: (dispatched?: ComposerDispatchInfo) => void
  onAccepted: (input?: AcceptedSessionInput) => void
}

export const COMPOSER_STOP_COPY = {
  task: { label: "chat.stop_task", description: "chat.stop_task_description" },
  mission: { label: "chat.stop_mission", description: "chat.stop_mission_description" },
  conversation: { label: "chat.stop_conversation", description: "chat.stop_conversation_description" },
} as const

export type ComposerStopAction = {
  scope: keyof typeof COMPOSER_STOP_COPY
  run: () => void
}

export interface ChatComposerProps {
  /**
   * Availability derived by the existing connection and launcher owners.
   */
  availability: "ready" | "submitting" | "unavailable"
  unavailableReason?: string
  /** The same exact operation owns the Stop control and its explanation. */
  stopAction?: ComposerStopAction
  /**
   * Whether the busy request is being stopped (transitional state).
   */
  stopping?: boolean
  /** Called when the user submits a message. */
  onSubmit: (
    text: string,
    attachments: ChatAttachment[],
    webSearch: boolean,
    directives: ComposerSubmitDirectives,
    submission: ComposerSubmissionCallbacks,
    authority: ApiAuthority,
  ) => void | Promise<void> | ReturnType<typeof panelMessage>
  /** A real accepted input still owned by this displayed composer. */
  onAcceptedSubmit: () => void
  /** Resolve and activate the Project that owns a real attachment upload. */
  resolveAttachmentDirectory: (selectionEpoch: number, authority: ApiAuthority) => ComposerProjectOperation
  onSideChat?: (prompt: string, sourceDraft: ComposerDraftRevision | undefined) => Promise<void>
  onForkConversation?: (prompt: string, sourceDraft: ComposerDraftRevision | undefined) => Promise<void>
  onCompactConversation?: () => Promise<void>
  onGoal?: () => void
  goalHud?: () => JSX.Element
  formID?: string
  textareaID?: string
  sendID?: string
  stopID?: string
  textareaDataUI?: string
  sendDataUI?: string
  /** Stable task/mission scoped key used to save and restore draft text. */
  draftKey?: string
  /** Optional single prompt hint for scoped composers such as Mission launch. */
  placeholder?: string
  skills: ComposerSkillOption[]
  missionSkills: ComposerSkillOption[]
  referenceCatalogError?: string
  onReferenceCatalogRetry?: (query: string, selectedExpertSquadIDs: readonly string[]) => void
  expertSquads: ExpertSquadOption[]
  expertSquadSelection: ComposerSquadSelection
  expertSquadSearch: ComposerExpertSquadSearch
  referenceCatalogKey: string
  referenceCatalogScopeKey: string
  onMarketExpertSquadQuery?: (query: string) => Promise<readonly ExpertSquadMarketIndexItem[]>
  onInstallMarketExpertSquad?: (item: ExpertSquadMarketIndexItem) => Promise<ExpertSquadMarketInstallOutcome>
  onExpertSquadQuery?: (query: string, selectedExpertSquadIDs: readonly string[], cursor?: string) => void
  onInstallMoreExpertSquads?: () => void
  activeExpertSquadPackage: ComposerExpertSquadPackage | null
  conversationActive: boolean
  launchContext: { origin: ComposerReferenceOrigin; references: VisibleComposerReferences }
  conversationExperience?: ConversationExperience
  composerIntent: ComposerIntent
  activeComposerContext?: { kind: WorkLedgerKind; productPillar?: ProductPillar }
  onComposerIntentChange: (intent: ComposerIntent) => void
  /** Active interactive Session supporting durable QueueDock & busy queue/steer lanes. */
  sessionInbox?: Pick<QueueDockProps, "sessionID" | "directory">
}
