import {
  apiJson,
  captureApiAuthority,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  serverSettledRequest,
  type ApiAuthority,
} from "./api"
import { getHostTransport } from "./host-transport-runtime"
import { isMissingSessionStream, STREAM_RECONNECT_DELAY_MS, type StreamHandle } from "./host-transport"
import { scheduleStreamReconnect } from "./stream-reconnect"
import { AppLog } from "../utils/log"
import { formatErrorDetails } from "../utils/error-details"
import { sessionCommandBody } from "./chat"
import { ComposerCommandError, requireServerSlashCommand, type ServerSlashCommand } from "./composer-command"
import { formatQuotation, quotedPrompt, type Quotation } from "./quotation"
import type { ComposerCommand } from "../utils/composer-command"
import { t } from "../utils/i18n"
import { observeContinuousGoalRefresh } from "./continuous-goal"
import type { InteractionData } from "../components/InteractionCard"
import { retireResolvedQuestionDrafts } from "../store/question-draft"
import { permissionInteraction, preparePermissionInteractions, reusePermissionInteraction } from "../utils/permission-interaction"
import { permissionDraft, retireMissingPermissions } from "../store/permission-draft"
import {
  prepareQuestionSnapshot,
  questionInteraction,
  resolveQuestionInteraction,
  reuseQuestionInteraction,
} from "../utils/question-interaction"
import {
  createSubagentConversationLiveProjection,
  observeSubagentConversationLiveEvent,
  parseSubagentConversation,
  projectSubagentConversationLive,
  type SubagentConversationTranscript,
} from "./subagent-conversation"

export interface SideChatSource {
  authority?: ApiAuthority
  sessionID: string
  directory: string
}
export type SideChatConfigOwner = Required<SideChatSource>
type SideChatConfigResult =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; model: string; variant: string; inheritedVariant: string; writing: boolean }

export type SideChatConfig = { owner: SideChatConfigOwner } & SideChatConfigResult

/** Owner reference distinguishes reopening the same directory/session on the same connection. */
export function sideChatConfigFor(owner: SideChatConfigOwner, previous?: SideChatConfig): SideChatConfig {
  return previous?.owner === owner ? previous : { owner, status: "loading" }
}

export function sideChatConfigReceipt(
  owner: SideChatConfigOwner,
  saved: { config: { model?: unknown; variant?: unknown }; origin?: Record<string, unknown> },
): SideChatConfig {
  const model = typeof saved.config.model === "string" ? saved.config.model.trim() : ""
  const variant = typeof saved.config.variant === "string" ? saved.config.variant.trim() : ""
  const inherited = saved.origin?.variant === "project"
  return {
    owner, status: "ready", model, variant: inherited ? "" : variant,
    inheritedVariant: inherited ? variant : "", writing: false,
  }
}

export interface SideChatSession {
  id: string
  title: string
  metadata: { sideChat: { sourceSessionID: string; inheritedMessageIDs: string[] } }
}
export function sideChatPath(target: SideChatSource, suffix: string): string {
  return `session/${encodeURIComponent(target.sessionID)}${suffix}?${new URLSearchParams({ directory: target.directory })}`
}

/** Side Chat has its own transport lifetime. Only the command payload is shared
 * with the foreground composer, never its Stop controller or transcript. */
export function sideChatDispatch(
  target: SideChatSource,
  command: ComposerCommand,
  catalog: readonly ServerSlashCommand[],
  model: string,
  variant?: string,
  quotation?: Quotation,
) {
  if (command.kind === "message") {
    return {
      path: sideChatPath(target, "/message"),
      body: { agent: "chat", variant, parts: [{ type: "text", text: quotedPrompt(command.text, quotation) }] },
    }
  }
  if (command.kind !== "slash") {
    throw new ComposerCommandError({ code: "unavailable", command: command.kind, message: command.kind })
  }
  requireServerSlashCommand(catalog, command.name)
  if (!model) throw new Error(t("chat.disabled_model_required"))
  const body = sessionCommandBody({
    command: command.name,
    arguments: command.arguments,
    quotationText: quotation && formatQuotation(quotation),
  }, model, variant)
  return { path: sideChatPath(target, "/command"), body }
}

export function listSideChats(source: SideChatSource, signal: AbortSignal): Promise<SideChatSession[]> {
  return apiJson(sideChatPath(source, "/side-chat"), { authority: source.authority, signal })
}
export function createSideChat(source: SideChatSource, signal?: AbortSignal): Promise<SideChatSession> {
  return apiJson(sideChatPath(source, "/side-chat"), { method: "POST", authority: source.authority, signal })
}
export async function deleteSideChat(target: SideChatSource, signal?: AbortSignal): Promise<void> {
  await apiJson(
    sideChatPath(target, ""),
    serverSettledRequest({ method: "DELETE", authority: target.authority, signal }),
  )
}

/** Owns only this Session's stream. Its ordered connection snapshot repairs reconnect gaps. */
export function connectSideChat(
  target: SideChatSource,
  handlers: {
    transcript: (value: SubagentConversationTranscript) => void
    connection: (connected: boolean) => void
    error: (error: unknown) => void
    activity: (active: boolean) => void
    interactions: (pending: InteractionData[]) => void
  },
) {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  let disposed = false
  let releaseReader: (() => void) | undefined
  let cancelRetry: (() => void) | undefined
  let retryAttempts = 0
  let connectionGeneration = 0
  const interactionFacts = new Map<string, InteractionData>()
  const publishPending = () => {
    retireResolvedQuestionDrafts(interactionFacts.values(), target.directory)
    handlers.interactions([...interactionFacts.values()].filter((interaction) => interaction.status === "pending"))
  }
  const owns = () => !disposed && isApiAuthorityCurrent(authority)
  async function refreshActivity(signal: AbortSignal) {
    try {
      const statuses = (await apiJson(`session/status?${new URLSearchParams({ directory: target.directory })}`, {
        authority,
        signal,
      })) as Record<string, { type: string }>
      if (owns() && !signal.aborted)
        handlers.activity(["streaming", "retry"].includes(statuses[target.sessionID]?.type))
    } catch (error) {
      if (owns() && !signal.aborted) handlers.error(error)
    }
  }
  function connect() {
    if (!owns()) return
    cancelRetry = undefined
    const generation = ++connectionGeneration
    const current = () => generation === connectionGeneration && owns()
    let base: SubagentConversationTranscript | undefined
    let live = createSubagentConversationLiveProjection(target.sessionID)
    let activity: AbortController | undefined
    let handle: StreamHandle | undefined
    let closing: Parameters<StreamHandle["close"]>[0] | undefined

    // Retire before closing. A transport can report its close synchronously,
    // even during openStream, and a failed reader must never schedule twice.
    function retire(reason?: Parameters<StreamHandle["close"]>[0], terminal = false) {
      if (generation !== connectionGeneration) return
      connectionGeneration++
      releaseReader = undefined
      activity?.abort()
      closing = reason
      if (reason) handle?.close(reason)
      if (!owns()) return
      if (terminal) disposed = true
      else {
        cancelRetry?.()
        cancelRetry = scheduleStreamReconnect({
          authority,
          attempt: retryAttempts++,
          baseDelayMs: STREAM_RECONNECT_DELAY_MS,
          reconnect: connect,
        })
      }
      handlers.connection(false)
    }
    function retireMissingSession() {
      if (!current()) return
      retire("consumer-dispose", true)
      handlers.activity(false)
      handlers.interactions([])
    }
    releaseReader = () => retire("consumer-dispose")
    handle = getHostTransport().openStream(
      {
        path: `session/${encodeURIComponent(target.sessionID)}/events`,
        query: { directory: target.directory },
        authority,
      },
      {
        onEvent(data) {
          if (!current()) return
          try {
            const event = JSON.parse(data)
            if (!event || typeof event.type !== "string" || !event.type.trim())
              throw new TypeError("Missing stream event type")
            if (event.type === "session.deleted") return retireMissingSession()
            if (event.type === "session.snapshot.overflow") {
              const { bytes, maxBytes } = event
              retire("consumer-error", true)
              handlers.error(Object.assign(
                new Error(`session.snapshot.overflow: bytes=${bytes}, maxBytes=${maxBytes}`),
                { type: event.type, bytes, maxBytes },
              ))
              return
            }
            if (!base && event.type !== "session.connected") return
            observeContinuousGoalRefresh(
              { kind: "chat", id: target.sessionID, directory: target.directory },
              authority,
              event,
            )
            if (event.type === "session.connected") {
              if (event.payload.sessionID !== target.sessionID)
                throw new Error("Side chat connection snapshot Session identity conflict")
              const snapshot = event.payload.conversationSnapshot
              const preparedConversation = parseSubagentConversation(
                { ...target, authority, source: { kind: "session", id: target.sessionID } },
                snapshot,
              )
              const preparedPermissions = preparePermissionInteractions(
                snapshot.pendingPermissions,
                target.directory,
              ).filter((interaction) => interaction.sessionID === target.sessionID)
              const preparedQuestions = prepareQuestionSnapshot(
                snapshot.pendingQuestions,
                snapshot.resolvedQuestions,
                target.directory,
              )
                .filter((interaction) => interaction.sessionID === target.sessionID)
                .map((question) => reuseQuestionInteraction(interactionFacts.get(question.id), question))
              const next = new Map<string, InteractionData>(
                preparedQuestions.map((question) => [question.id, question]),
              )
              for (const permission of preparedPermissions) {
                if (next.has(permission.id))
                  throw new Error(`permission ${permission.id} conflicts with a Question interaction`)
                next.set(permission.id, reusePermissionInteraction(interactionFacts.get(permission.id), permission))
              }
              retireMissingPermissions(interactionFacts.values(), next)
              interactionFacts.clear()
              for (const [id, interaction] of next) interactionFacts.set(id, interaction)
              publishPending()
              if (!current()) return
              live = createSubagentConversationLiveProjection(target.sessionID)
              handlers.transcript(projectSubagentConversationLive(preparedConversation, live))
              base = preparedConversation
              if (!current()) return
              retryAttempts = 0
              handlers.connection(true)
              if (!current()) return
              activity?.abort()
              activity = new AbortController()
              void refreshActivity(activity.signal)
              return
            } else {
              live = observeSubagentConversationLiveEvent(live, event)
            }
            const transcript =
              base && event.type !== "session.heartbeat" ? projectSubagentConversationLive(base, live) : undefined
            if (event.type === "agent.execution.lifecycle" && event.session_id === target.sessionID) {
              const latestInput = transcript?.messages.findLast((message) => message.info.role === "user")
              if (event.payload.inputMessageID === latestInput?.messageID) {
                activity?.abort()
                handlers.activity(["streaming", "retry"].includes(event.payload.status?.type))
              }
            }
            if (event.type === "session.error") {
              const payload = event.payload
              const occurrence = payload?.failureOccurrence
              const original = transcript?.messages.find(
                (message) =>
                  message.messageID === occurrence?.assistant_message_id &&
                  message.sessionID === occurrence?.session_id,
              )
              const latest =
                original && transcript?.messages.findLast((message) => message.sessionID === original.sessionID)
              const request = payload?.streamRequest
              const input =
                request &&
                transcript?.messages.find(
                  (message) => message.info.role === "user" && message.messageID === request.requestID,
                )
              // Helpers share this Session's transport. A known input's actor,
              // rather than its Session alone, owns a raw request failure.
              const belongsToInput = !!occurrence || !input || input.info.agent === request.agentID
              // Reconnection replays historical diagnostics. Their original
              // Message keeps the reason; only the current occurrence owns a
              // conversation-wide notice. Unsettled persistence faults still
              // require attention even after a subsequent Message arrives.
              if (
                (belongsToInput && (!original || latest?.messageID === original.messageID)) ||
                payload.convergenceFailure ||
                payload.observationFailures?.length
              )
                handlers.error(payload)
            }
            if (event.session_id === target.sessionID) {
              const payload = event.payload
              const id = payload?.id ?? payload?.requestID
              if (event.type === "question.asked") {
                const question = questionInteraction({ ...payload, orderKey: event.orderKey }, target.directory)
                if (question.sessionID !== target.sessionID)
                  throw new Error(`question ${question.id} session identity conflict`)
                interactionFacts.set(question.id, reuseQuestionInteraction(interactionFacts.get(question.id), question))
                publishPending()
              } else if (event.type === "permission.asked") {
                const interaction = permissionInteraction({ ...payload, orderKey: event.orderKey }, target.directory)
                if (interaction.sessionID !== target.sessionID) {
                  throw new Error(`permission ${interaction.id} session identity conflict`)
                }
                interactionFacts.set(interaction.id, reusePermissionInteraction(interactionFacts.get(interaction.id), interaction))
                publishPending()
              } else if (
                ["question.replied", "question.rejected", "question.expired", "question.abandoned"].includes(event.type)
              ) {
                if (payload.sessionID !== target.sessionID)
                  throw new Error(`${event.type} ${id} session identity conflict`)
                interactionFacts.set(
                  id,
                  resolveQuestionInteraction(
                    interactionFacts.get(id),
                    event.type,
                    payload,
                    event.orderKey,
                    target.directory,
                  ),
                )
                publishPending()
              } else if (event.type === "permission.replied" || event.type === "permission.terminated") {
                if (interactionFacts.get(id)?.type === "permission") {
                  permissionDraft({ id, directory: target.directory }, "permission").clear()
                  interactionFacts.delete(id)
                  publishPending()
                }
              }
            }
            if (transcript && current()) handlers.transcript(transcript)
          } catch (error) {
            if (!current()) return
            retire("consumer-error")
            handlers.error(error)
          }
        },
        onError(error) {
          if (!current()) return
          if (isMissingSessionStream(error)) {
            retireMissingSession()
            handlers.error(error)
            return
          }
          retire("transport-error")
          AppLog.warn("side-chat", "Conversation stream interrupted", {
            sessionID: target.sessionID,
            directory: target.directory,
            connectionGeneration: generation,
            error: formatErrorDetails(error),
          })
        },
        onClose(_reason, info) {
          if (generation !== connectionGeneration) return
          if (info?.current === false) disposed = true
          retire()
        },
      },
    )
    if (closing) handle.close(closing)
  }
  connect()
  return () => {
    disposed = true
    cancelRetry?.()
    cancelRetry = undefined
    releaseReader?.()
  }
}
