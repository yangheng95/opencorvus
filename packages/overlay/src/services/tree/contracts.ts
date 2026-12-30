import type { MessageFacts } from "./event-identity"
import type { EventMessagePartDelta, HabitGuardReview, SessionConversationResponse, TaskConversationResponse, VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { type ResolvedStepThroughput } from "@opencorvus-ai/util/token-throughput"
import { type ContextKind } from "../../utils/message-origin"
import { type CardRetryState, type CardStatus, type CardTerminalReason, type CardUsageBilling } from "../../store/card-tree"

/** A part's exact display target: which card owns it and at which index in
 *  that card's `parts` array. Carrying the cardID (not just the index) is
 *  mandatory — a long-lived session has many turn cards, and a late delta
 *  for an older message must land on the card that owns the original part,
 *  not on whatever turn is currently active (spec §3.3 / §11.1). */
export interface PartTarget {
  cardID: string
  index: number
}

export interface SessionInfo {
  sessionID: string
  agentID?: string
  stage: string
  parentSessionID: string
  /** ids of messages that landed in this session's bucket, preserved to derive status. */
  messageIDs: Set<string>
  /** messageID → the ordinary display card that owns that message. */
  messageCardIDs: Map<string, string>
  /** Exact execution occurrence input message → the card owned by that
   * occurrence. This is independent from the card that renders the input
   * user message itself. */
  occurrenceCardIDs: Map<string, string>
  occurrenceIdentities: Map<
    string,
    {
      agentID: string
      stage: string
      lifecycle?: ProjectedSessionStatus
      lifecycleOrderKey?: string
      lifecycleAt?: number
    }
  >
  activeOccurrenceInputMessageID?: string
  activeOccurrenceOrderKey?: string
  /** The message turn currently receiving session-level events
   *  (agent.execution.lifecycle / session.error). The newest `message.updated` for
   *  this session sets it. */
  activeMessageID?: string
  /** Display card for `activeMessageID`. Session lifecycle events
   *  mutate THIS card only — older turn cards are frozen history. */
  activeCardID?: string
  /** Per-message cumulative usage observed for assistant messages in
   *  this session. A segment card can own multiple adjacent messages, so the
   *  projection records per-message totals and writes the sum onto the
   *  resolved owner card. */
  messageUsage: Map<string, MessageUsageProjection>
  /** Per-message actual model observed from assistant Message info. A
   *  multi-message owner displays a card-level model only when all
   *  model-bearing messages agree. */
  messageModels: Map<string, MessageModelProjection>
  /** part id → its exact {cardID,index} target — O(1) lookup for updates. */
  partIndex: Map<string, PartTarget>
  /** Last known top-level visibility; avoids rebuilding order when content
   *  changes do not alter whether this session has a visible turn card. */
  topLevelVisible: boolean
}

export interface ProjectedMessageFacts {
  readonly id: string
  readonly sessionID: string
  readonly sessionAgentID: string
  readonly agentID: string
  readonly role: string
  readonly orderKey: string
  readonly time: number
  readonly acceptedInputMessageIDs?: readonly string[]
  readonly completed?: number
  readonly finish?: string
  readonly hasError?: boolean
  readonly structuredResponse?: string
  readonly stepParts?: readonly ProjectedStepPartFacts[]
  readonly toolParts?: readonly ProjectedToolPartFacts[]
}

export interface ProjectedStepPartFacts {
  readonly id: string
  readonly orderKey: string
  readonly type: "step-start" | "step-finish"
  readonly reason?: string
  readonly throughput?: ResolvedStepThroughput
}

export interface ProjectedToolPartFacts {
  readonly id: string
  readonly orderKey: string
  readonly tool: string
  readonly status?: string
  readonly start?: number
  readonly end?: number
}

export interface MessageInfo extends ProjectedMessageFacts {
  habitGuard?: HabitGuardReview
  summary?: boolean
  /** Canonical pending-delivery fact, retained only for card presentation. */
  pendingDelivery?: boolean
  /** Canonical SessionInbox admission lane (`next_turn` or mid-turn `next_step`). */
  deliveryLane?: "next_turn" | "next_step"
  /** Authoritative SessionInbox client request ID projected onto admitted user messages. */
  sessionInboxRequestID?: string
  stepParts?: readonly ProjectedStepPartFacts[]
  toolParts?: readonly ProjectedToolPartFacts[]
  /** Actual facts retained without a dedicated message-body row. */
  metadataOnly?: boolean
  id: string
  sessionID: string
  /** Canonical execution-session owner projected by the backend bridge. */
  sessionAgentID: string
  /** Truthful participant identity for this exact message. */
  agentID: string
  stage: string
  role: string
  author: string
  channel: string
  source: string
  resolvedRole: string
  agent: string
  parentSessionID: string
  parentMessageID: string
  orderKey: string
  time: number
  serverTimeConfirmed: boolean
  settlement?: ProjectedSessionStatus
  contextKind: ContextKind | undefined
}

export interface PendingPartFirstMessageInfo extends MessageInfo {
  pendingPartFirst: true
}

export interface MessageUsageProjection {
  providerID: string
  modelID: string
  display: string
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
  costUSD: number
  billing: CardUsageBilling
  orderKey: string
}

export interface MessageModelProjection {
  providerID: string
  modelID: string
  display: string
}

/** Integrity events that arrived before their owning session's first
 *  message.updated. Keyed by sessionID so ensureSessionCard can drain a
 *  single pending payload per session. Holding the raw payload here (NOT in
 *  cardTreeStore.cards) preserves the invariant "every entry in
 *  cardTreeStore.cards is reachable via order or some parent's childIDs" —
 *  an integrity event that never finds its session stays in this map until
 *  resetWriter() clears it, never materializing into an unreachable ghost. */
/** Session lifecycle status buffered until the owning session card materializes.
 *  `agent.execution.lifecycle` events from packages/opencorvus/src/session/status.ts may
 *  reach the writer before the session's first `message.updated` in the
 *  normalized SSE stream order (especially on reconnect replay). Same pattern
 *  Single source of truth for every session's lifecycle, including the
 *  orchestrator root and all dynamically projected agents. */
export interface ProjectedSessionStatus {
  sessionID?: string
  inputMessageID?: string
  cardStatus: CardStatus
  retry?: CardRetryState
  terminalReason?: CardTerminalReason
  errorReason?: string
  errorDetails?: string
  timeCompleted?: number
}

export interface TerminalCardProjection {
  cardStatus: Extract<CardStatus, "completed" | "error">
  terminalReason: CardTerminalReason
}

export interface MutableLiveSessionThroughput {
  active: boolean
  messageID: string
  firstDeltaAt: number | null
  lastDeltaAt: number | null
  partWeights: Map<string, number>
  totalWeight: number
}

export interface LiveSessionThroughputSnapshot {
  readonly active: boolean
  readonly messageID: string
  readonly firstDeltaAt: number | null
  readonly lastDeltaAt: number | null
  readonly estimatedTokens: number
}

export interface SettledSessionThroughputSnapshot extends ResolvedStepThroughput {
  readonly partID: string
  readonly messageID: string
  readonly orderKey: string
  readonly source: "sse" | "hydrated"
  readonly receivedAt: number
}

export interface SessionThroughputRuntimeState {
  readonly live: LiveSessionThroughputSnapshot | null
  readonly latestSettled: SettledSessionThroughputSnapshot | null
}

export type BufferedPartDelta = Readonly<Pick<EventMessagePartDelta["properties"],
  "sessionID" | "messageID" | "partID" | "partType" | "field" | "value"
>>

export type ProjectionPrerequisiteEntity = "session" | "message" | "part"

export interface EnsuredPartProjection {
  session: SessionInfo
  cardID: string
  partID: string
  messageID: string
  sessionID: string
  displayRole: string
  /** True only when this part arrived before its `message.updated` and had to
   *  create the message turn itself. That is the one part-driven way message
   *  segmentation can change, so it is the one case that must regroup. */
  createdMessageTurn: boolean
}

export type PartEventRouteMeta = {
  agentID?: unknown
  sessionAgentID?: unknown
  channel?: unknown
  resolvedRole?: unknown
  role?: unknown
  author?: unknown
  originSource?: unknown
  parentSessionID?: unknown
  parentMessageID?: unknown
  orderKey?: unknown
}

export type ReviewStreamPhase = "integrity"

export type ReviewStreamStep = "manifest" | "runtime" | "visual" | "specialist" | "agent" | "post_repair"

export interface RunningReviewPayload {
  taskID: string
  reviewID: string
  phase: ReviewStreamPhase
  sessionID?: string
  agentID: string
  orderKey: string
  lastChunk?: { orderKey: string; attempt: number; partID: string }
  startedAt: number
  attempt: number
  elapsedMs: number
  currentStep?: ReviewStreamStep
  activity?: string
  reviewerID?: string
  roundID?: string
  summary?: string
}

export interface EnsureSessionOpts {
  agentID?: string
  stage: string
  parentSessionID: string
}

export interface EnsureTurnCardOpts {
  stage: string
  author: string
  agentID?: string
  contextKind: ContextKind | undefined
  orderKey: string
  time: number
  /** message.updated carries the authoritative server time; a part-before-
   *  message projection uses the backend message orderKey time and must not
   *  overwrite a server time already on the card. */
  stampServerTime: boolean
  /** Hydrate replays many turns then rebuilds once at the end. */
  deferHierarchy?: boolean
  occurrenceInputMessageID?: string
}

export interface TimelineSegment {
  key: string
  cardID: string
  session: SessionInfo
  stage: string
  /** Visible members and exact-occurrence execution metadata in natural order. */
  messages: MessageInfo[]
}

export type TimelineProjectionItem = { orderKey: string; message: MessageInfo }

export interface RenderedConversationCardTarget {
  cardID?: string
  renderedCardID: string
  orderKey: string
  time: number
  sessionID?: string
  messageID?: string
}

export interface HydrateMessageMeta {
  messageID: string
  inputMessageID: string
  sessionID: string
  sessionAgentID: string
  agentID: string
  stage: string
  parentSessionID: string
  orderKey: string
  time: number
}

export type ConversationView = TaskConversationResponse["view"] | SessionConversationResponse["view"]

export interface PreparedConversationView {
  transcriptByMessageID: Map<string, VisibleMessageWithParts & { info: MessageFacts }>
  ordered: HydrateMessageMeta[]
  metadataOnlyMessages: MessageInfo[]
}
