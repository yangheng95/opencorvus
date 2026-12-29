import z from "zod"
import { createHash } from "node:crypto"
import { NamedError } from "@opencorvus-ai/util/error"
import { Provider } from "@/provider/provider"
import { ProviderError } from "@/provider/error"
import { Message, Session, SessionStatus } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPrompt } from "@/session/prompt/execution"
import { Identifier } from "@/id/id"
import { MessageStore } from "@/session/message-store"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { Database, NotFoundError, and, eq, or, sql } from "@/storage/db"
import { assertSessionExecutionNotArchivedInTransaction } from "@/session/archive-target"
import { activeSessionDeletionFenceInTransaction } from "@/session/deletion-cleanup"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { ControlMessageInput, ControlMessageResult, PanelMessageStreamEvent } from "./message-schema"
import { ControlPromptContext, withControlPromptContext } from "./prompt"
import { Bus } from "@/bus"
import { Log } from "@/util/log"
import { Instance } from "@/project/instance"
import { ChannelId } from "@/channel/catalog"
import { createExecutionCancellationOrigin, isExecutionCancellationError } from "@/session/prompt/cancellation"
import { ProjectMemory } from "@/memory/project-memory"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { assistantAcceptsInputSql, isCompletedReplyToUserMessage, isSettledReplyToUserMessage } from "@/session/completed-reply"
import { rawToolResultOutput } from "@/session/tool-result-normalization"
import path from "node:path"
import { Global } from "@/global"
import { withProcessLock, CROSS_PROCESS_LOCK_RETRY } from "@/util/process-lock"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { provideInitializedProjectExecution } from "@/project/independent-project-execution"
import {
  claimPreparedUserMessageRuntime, materializeUserMessage, persistMaterializedUserMessageBatchInTransaction,
  preflightUserMessageModel, preparedUserMessageFromPreflight, bindMaterializedUserMessagePersistenceAuthority,
} from "@/session/prompt/parts"

const log = Log.create({ service: "control-message" })

export const ControlProviderError = NamedError.create(
  "ControlProviderError",
  z
    .object({
      message: z.string(),
      providerID: z.string(),
      modelID: z.string(),
      errorName: z.string(),
      statusCode: z.number().int().optional(),
      isRetryable: z.boolean().optional(),
    })
    .strict(),
)

export const ControlMessageOwnerDeletedError = NamedError.create(
  "ControlMessageOwnerDeletedError",
  z
    .object({
      requestID: z.string(),
      surface: z.string(),
      sessionID: z.string(),
      message: z.string(),
    })
    .strict(),
)

export const ControlExecutionInterruptedError = NamedError.create(
  "ControlExecutionInterruptedError",
  z
    .object({
      message: z.string(),
      sessionID: z.string(),
      reason: z.enum(["aborted", "process_interrupted"]),
      errorName: z.string(),
    })
    .strict(),
)

const ControlSessionBusyError = NamedError.create(
  "PublicSessionExecutionBusyError",
  z.object({
    sessionID: z.string(),
    messageID: z.string(),
    message: z.string(),
  }),
)

type StreamCallback = (event: z.output<typeof PanelMessageStreamEvent>) => void
type RunResult = { type: "completed"; result: z.infer<typeof ControlMessageResult> } | { type: "aborted" }
type SessionInfo = Awaited<ReturnType<typeof Session.create>>
type ControlSession = {
  info: SessionInfo
  created: boolean
}

function acceptsInput(inputID: string) {
  return assistantAcceptsInputSql({ data: sql`${MessageTable.data}`, userMessageID: sql`${inputID}` })
}

function controlReplies(sessionID: string, inputID: string) {
  return MessageStore.matching({ sessionID, condition: acceptsInput(inputID) })
}

export namespace ControlMessage {
  /** Read the exact completed turn authored by this original request. This
   * shares the normal result projection and never starts a prompt or a Tool. */
  export async function recover(input: { projectID: string; causation: Bus.Causation }) {
    const events = BusPublicationOutboxTable
    const sources = Database.use(db => db
      .select({ event_type: events.event_type, properties: events.properties })
      .from(events)
      .where(and(
        eq(events.project_id, input.projectID),
        sql`json_extract(${events.causation}, '$.source') = ${input.causation.source}`,
        sql`json_extract(${events.causation}, '$.occurrenceID') = ${input.causation.occurrenceID}`,
        or(
          eq(events.event_type, Session.Event.Created.type),
          and(eq(events.event_type, Message.Event.Created.type), sql`json_extract(${events.properties}, '$.info.role') = 'user'`),
          and(eq(events.event_type, Message.Event.Updated.type), sql`json_extract(${events.properties}, '$.info.time.completed') IS NOT NULL`),
        ),
      ))
      .all())
    const users = new Map<string, Message.User>()
    for (const source of sources) {
      if (source.event_type !== Message.Event.Created.type) continue
      const parsed = Message.User.safeParse((source.properties as { info?: unknown })?.info)
      if (parsed.success && parsed.data.agent === "control" && parsed.data.author === "user")
        users.set(parsed.data.id, parsed.data)
    }
    if (users.size === 0) return
    if (users.size !== 1)
      throw new Error(`Control request ${input.causation.occurrenceID} has multiple original user Messages`)
    const originalUser = [...users.values()][0]!
    const sessionSources = sources.filter(
      (source) =>
        source.event_type === Session.Event.Created.type &&
        (source.properties as { info?: { id?: string } })?.info?.id === originalUser.sessionID,
    )
    if (sessionSources.length !== 1)
      throw new Error(`Control request ${input.causation.occurrenceID} has no exact original Session creation`)
    const originalSession = Session.Info.parse((sessionSources[0]!.properties as { info: unknown }).info)
    if (originalSession.kind !== "assistant" || originalSession.projectID !== input.projectID)
      throw new Error(`Control request ${input.causation.occurrenceID} original Session has conflicting ownership`)
    const session = await Session.getInProject({ sessionID: originalSession.id, projectID: input.projectID }).catch(
      (error) => {
        if (error instanceof NotFoundError) return
        throw error
      },
    )
    if (!session || session.kind !== originalSession.kind) return
    const [user] = MessageStore.matching({ sessionID: session.id, messageIDs: [originalUser.id], partIDs: [] })
    if (user?.info.role !== "user" || user.info.agent !== "control" || user.info.author !== "user") return
    const turnMessages = controlReplies(session.id, originalUser.id)
    const completed = turnMessages.filter((message) => isCompletedReplyToUserMessage(message, originalUser.id))
    if (completed.length === 0) return
    if (completed.length !== 1)
      throw new Error(
        `Control request ${input.causation.occurrenceID} has multiple completed replies to its original user Message`,
      )
    const finalMessage = completed[0]!
    const terminalSources = sources.filter(
      (source) =>
        source.event_type === Message.Event.Updated.type &&
        (source.properties as { info?: { id?: string; role?: string; time?: { completed?: number } } })?.info?.id ===
          finalMessage.info.id &&
        (source.properties as { info?: { time?: { completed?: number } } }).info?.time?.completed ===
          (finalMessage.info.role === "assistant" ? finalMessage.info.time.completed : undefined),
    )
    if (terminalSources.length === 0)
      throw new Error(`Control request ${input.causation.occurrenceID} has no exact completed Message publication`)
    for (const source of terminalSources) {
      const terminal = Message.Assistant.parse((source.properties as { info: unknown }).info)
      if (
        finalMessage.info.role !== "assistant" ||
        terminal.sessionID !== originalSession.id ||
        terminal.parentID !== finalMessage.info.parentID ||
        terminal.finish !== finalMessage.info.finish ||
        terminal.author !== finalMessage.info.author ||
        terminal.agent !== finalMessage.info.agent
      )
        throw new Error(
          `Control request ${input.causation.occurrenceID} completed publication conflicts with its original reply`,
        )
    }
    return buildResult(finalMessage, turnMessages)
  }

  export async function assertPublicSessionAuthority(raw: z.input<typeof ControlMessageInput>): Promise<void> {
    const input = ControlMessageInput.parse(raw)
    await inspectAdmission(input, buildControlRequestIdentity(Instance.project.id, input))
  }

  export async function admit(raw: z.input<typeof ControlMessageInput>, signal?: AbortSignal, onStart?: () => void) {
    const input = ControlMessageInput.parse(raw)
    const identity = buildControlRequestIdentity(Instance.project.id, input)
    const accept = async () => {
      signal?.throwIfAborted()
      const inspected = await inspectAdmission(input, identity)
      onStart?.()
      signal?.throwIfAborted()
      if ("accepted" in inspected) return inspected.accepted
      const { reusable, requestedModel } = inspected
      const deterministicSessionID = !reusable && identity ? deterministicControlSessionID(identity) : undefined
      const targetDirectory = reusable?.info.directory ?? Instance.directory
      return await provideInitializedProjectExecution({
        directory: targetDirectory,
        signal,
        fn: async () => {
          signal?.throwIfAborted()
          const session = reusable?.info ?? Session.prepareRootNext({
            id: deterministicSessionID,
            kind: "assistant",
            directory: Instance.directory,
            title: `Panel control (${input.surface})`,
          })
          const inputID = Identifier.ascending("message")
          if (reusable) {
            Database.use((db) => assertSessionExecutionNotArchivedInTransaction(db, session.id, inputID))
          }
          try {
            SessionPromptState.assertLocalPromptIdle(session.id)
          } catch (error) {
            if (error instanceof Session.BusyError) {
              throw new ControlSessionBusyError({
                sessionID: session.id,
                messageID: inputID,
                message: error.message,
              })
            }
            throw error
          }
          const prompt = SessionPrompt.PromptInput.parse({
            sessionID: session.id, messageID: inputID, agent: "control", author: "user",
            model: requestedModel, byteMaterializationProjectID: session.projectID,
            extra: ProjectMemory.userInputExtra({ surface: "control.message", literalText: input.text }),
            parts: buildUserParts(input),
          })
          const layers = await EffectiveConfig.layers(reusable ? { sessionID: session.id } : undefined)
          const config = await layers.effective()
          const agent = await resolveSessionMessageIdentity({ session, requestedAgentID: prompt.agent, config })
          const modelPreflight = await preflightUserMessageModel({ prompt, config, layers, identity: agent })
          if (!reusable && !config.model) {
            session.metadata = {
              ...session.metadata,
              configOverlay: Config.Overlay.parse({
                model: `${modelPreflight.model.providerID}/${modelPreflight.model.modelID}`,
              }),
            }
          }
          const prepared = preparedUserMessageFromPreflight({ prompt, config, identity: agent, modelPreflight, session })
          using _claim = claimPreparedUserMessageRuntime(prepared)
          const message = await materializeUserMessage(prompt, {
            prepared, signal, ...(!reusable && {
              executionAuthorityResolution: { expected: { kind: "conversation" }, pendingSession: session },
            }),
          })
          const bound = identity ? bindMaterializedUserMessagePersistenceAuthority(message, {
            extra: { ...message.info.extra, controlRequest: identity }, inputFingerprint: message.inputFingerprint,
          }) : message
          if (!reusable && input.allow_create !== false) {
            await Instance.ensureRegistered()
          }
          Database.immediateTransaction(db => {
            signal?.throwIfAborted()
            if (identity) {
              const existingInTx = lookupDurableControlRequestInTransaction(db, Instance.project.id, identity, Boolean(input.sessionID))
              if (existingInTx) {
                throw new ControlMessageRequestConflictError({
                  requestID: identity.requestID,
                  surface: identity.surface,
                  sessionID: existingInTx.sessionID,
                  message: "Control request ID was already accepted concurrently.",
                })
              }
            }
            if (reusable) {
              assertSessionExecutionNotArchivedInTransaction(db, session.id, inputID)
            } else if (deterministicSessionID && identity) {
              if (activeSessionDeletionFenceInTransaction(db, deterministicSessionID)) {
                throw new ControlMessageRequestConflictError({
                  requestID: identity.requestID,
                  surface: identity.surface,
                  sessionID: deterministicSessionID,
                  message: "Deletion of the accepted control conversation is in progress.",
                })
              }
              if (Session.deletedInTransaction(db, deterministicSessionID)) {
                throw new ControlMessageOwnerDeletedError({
                  requestID: identity.requestID,
                  surface: identity.surface,
                  sessionID: deterministicSessionID,
                  message: "The accepted control conversation for this request ID was deleted.",
                })
              }
            }
            SessionPromptState.assertLocalPromptIdle(session.id)
            if (!reusable) Session.persistPreparedNextInTransaction(db, session, signal)
            persistMaterializedUserMessageBatchInTransaction([bound], () => ({ signal }))
            if (identity) {
              ProtocolStore.appendEventInTransaction({
                kind: "event",
                type: CONTROL_REQUEST_ACCEPTED_EVENT,
                aggregate: "session",
                aggregate_id: session.id,
                source: "control.message",
                correlation_id: identity.key,
                payload: {
                  requestID: identity.requestID,
                  surface: identity.surface,
                  key: identity.key,
                  fingerprint: identity.fingerprint,
                  messageID: inputID,
                },
              })
            }
          })
          return { input, control: reusable ?? { info: session, created: true }, inputID } satisfies Admission
        },
      })
    }
    if (!identity) return accept()
    const key = createHash("sha256").update(identity.key).digest("hex")
    return withProcessLock(path.join(Global.Path.state, `control-${key}`),
      { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY, signal }, accept)
  }

  export async function handle(raw: z.input<typeof ControlMessageInput>) {
    const admission = await admit(raw)
    const runResult = await run(admission)
    if (runResult.type !== "completed") {
      throw new ControlExecutionInterruptedError({
        message: "Control message execution was interrupted before completion",
        sessionID: admission.control.info.id,
        reason: "aborted",
        errorName: "ControlExecutionInterruptedError",
      })
    }
    return runResult.result
  }

  export async function handleStream(
    raw: z.input<typeof ControlMessageInput>,
    onEvent: StreamCallback,
    options: { signal: AbortSignal },
  ) {
    try {
      const admission = await admit(raw, options.signal, () => onEvent(PanelMessageStreamEvent.parse({ type: "start" })))
      return await executeStream(admission, onEvent, options, true)
    } catch (error) {
      if (!options.signal.aborted) throw error
    }
  }

  export async function executeStream(
    admission: Admission, onEvent: StreamCallback, options: { signal: AbortSignal }, started = false,
  ) {
    if (!started) onEvent(PanelMessageStreamEvent.parse({ type: "start" }))
    const runResult = await run(admission, onEvent, options)
    if (runResult.type !== "completed") {
      if (options.signal.aborted) return undefined
      throw new ControlExecutionInterruptedError({
        message: "Control message execution was interrupted before completion",
        sessionID: admission.control.info.id,
        reason: "aborted",
        errorName: "ControlExecutionInterruptedError",
      })
    }
    return runResult.result
  }
}

export const ControlMessageRequestConflictError = NamedError.create(
  "ControlMessageRequestConflictError",
  z.object({
    requestID: z.string(),
    surface: z.string(),
    sessionID: z.string(),
    message: z.string(),
  }),
)

type ControlRequestIdentity = {
  key: string
  requestID: string
  surface: string
  fingerprint: string
}

type Admission = {
  input: z.infer<typeof ControlMessageInput>
  control: ControlSession
  inputID: string
  replay?: { settled: Message.WithParts; messages: Message.WithParts[] }
}

// Share execution listeners only. The durable input is the request authority.
const inflightControlRequests = new Map<string, Promise<RunResult>>()

function buildControlRequestIdentity(
  projectID: string,
  input: z.infer<typeof ControlMessageInput>,
): ControlRequestIdentity | undefined {
  const requestID = input.request_id?.trim()
  if (!requestID) return undefined
  const key = JSON.stringify([projectID, input.surface, input.sessionID ?? "", input.taskID ?? "", requestID])
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify(
        canonicalJSONValue({
          surface: input.surface,
          sessionID: input.sessionID ?? null,
          taskID: input.taskID ?? null,
          model: input.model ?? null,
          text: input.text,
          attachments: input.attachments ?? [],
          channel: input.channel ?? null,
          thread: input.thread ?? null,
          user_id: input.user_id ?? null,
          source: input.source ?? null,
          allow_create: input.allow_create ?? null,
        }),
      ),
    )
    .digest("hex")
  return { key, requestID, surface: input.surface, fingerprint }
}

const CONTROL_REQUEST_ACCEPTED_EVENT = "control.request.accepted"

function deterministicControlSessionID(identity: ControlRequestIdentity): string {
  return Identifier.deterministic("session", JSON.stringify(["control-message-session-v1", identity.key]))
}

function lookupDurableControlRequestInTransaction(
  db: Database.TxOrDb,
  projectID: string,
  identity: ControlRequestIdentity,
  hasExplicitSession: boolean,
): { sessionID: string; messageID: string; fingerprint: string } | undefined {
  const acceptedRows = db
    .select({
      sessionID: ProtocolEventTable.aggregate_id,
      payload: ProtocolEventTable.payload,
    })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "session"),
        eq(ProtocolEventTable.type, CONTROL_REQUEST_ACCEPTED_EVENT),
        eq(ProtocolEventTable.correlation_id, identity.key),
      ),
    )
    .limit(2)
    .all()
  const [accepted] = acceptedRows
  if (accepted) {
    const payload = accepted.payload && typeof accepted.payload === "object" ? accepted.payload : undefined
    const fingerprint = typeof payload?.fingerprint === "string" ? payload.fingerprint : ""
    const messageID = typeof payload?.messageID === "string" ? payload.messageID : ""
    if (acceptedRows.length > 1 || fingerprint !== identity.fingerprint) {
      throw new ControlMessageRequestConflictError({
        requestID: identity.requestID,
        surface: identity.surface,
        sessionID: accepted.sessionID,
        message:
          acceptedRows.length > 1
            ? "Multiple original control request owners"
            : "Control request ID already has a different payload",
      })
    }
    if (activeSessionDeletionFenceInTransaction(db, accepted.sessionID)) {
      throw new ControlMessageRequestConflictError({
        requestID: identity.requestID,
        surface: identity.surface,
        sessionID: accepted.sessionID,
        message: "Deletion of the accepted control conversation is in progress.",
      })
    }
    const ownerExists = Boolean(
      db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(and(eq(SessionTable.id, accepted.sessionID), eq(SessionTable.project_id, projectID)))
        .get(),
    )
    if (!ownerExists || Session.deletedInTransaction(db, accepted.sessionID)) {
      throw new ControlMessageOwnerDeletedError({
        requestID: identity.requestID,
        surface: identity.surface,
        sessionID: accepted.sessionID,
        message: "The accepted control conversation for this request ID was deleted.",
      })
    }
    return { sessionID: accepted.sessionID, messageID, fingerprint }
  }

  const rows = db
    .select({
      sessionID: MessageTable.session_id,
      messageID: MessageTable.id,
      fingerprint: sql<string>`json_extract(${MessageTable.data}, '$.extra.controlRequest.fingerprint')`,
    })
    .from(MessageTable)
    .innerJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id))
    .where(
      and(
        eq(SessionTable.project_id, projectID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
        sql`json_extract(${MessageTable.data}, '$.copySources') IS NULL`,
        sql`json_extract(${MessageTable.data}, '$.agent') = 'control'`,
        sql`json_extract(${MessageTable.data}, '$.author') = 'user'`,
        sql`json_extract(${MessageTable.data}, '$.extra.controlRequest.key') = ${identity.key}`,
      ),
    )
    .limit(2)
    .all()
  const [row] = rows
  if (rows.length > 1 || (row && row.fingerprint !== identity.fingerprint)) {
    throw new ControlMessageRequestConflictError({
      requestID: identity.requestID,
      surface: identity.surface,
      sessionID: row.sessionID,
      message:
        rows.length > 1
          ? "Multiple original control request owners"
          : "Control request ID already has a different payload",
    })
  }
  if (row) {
    if (activeSessionDeletionFenceInTransaction(db, row.sessionID)) {
      throw new ControlMessageRequestConflictError({
        requestID: identity.requestID,
        surface: identity.surface,
        sessionID: row.sessionID,
        message: "Deletion of the accepted control conversation is in progress.",
      })
    }
    if (Session.deletedInTransaction(db, row.sessionID)) {
      throw new ControlMessageOwnerDeletedError({
        requestID: identity.requestID,
        surface: identity.surface,
        sessionID: row.sessionID,
        message: "The accepted control conversation for this request ID was deleted.",
      })
    }
    return row
  }
  if (!hasExplicitSession) {
    const deterministicID = deterministicControlSessionID(identity)
    if (activeSessionDeletionFenceInTransaction(db, deterministicID)) {
      throw new ControlMessageRequestConflictError({
        requestID: identity.requestID,
        surface: identity.surface,
        sessionID: deterministicID,
        message: "Deletion of the accepted control conversation is in progress.",
      })
    }
    if (Session.deletedInTransaction(db, deterministicID)) {
      throw new ControlMessageOwnerDeletedError({
        requestID: identity.requestID,
        surface: identity.surface,
        sessionID: deterministicID,
        message: "The accepted control conversation for this request ID was deleted.",
      })
    }
  }
  return undefined
}

function lookupDurableControlRequest(
  projectID: string,
  identity: ControlRequestIdentity,
  hasExplicitSession: boolean,
): { sessionID: string; messageID: string; fingerprint: string } | undefined {
  return Database.use((db) => lookupDurableControlRequestInTransaction(db, projectID, identity, hasExplicitSession))
}

async function inspectAdmission(input: Admission["input"], identity?: ControlRequestIdentity): Promise<
  { accepted: Admission } | { reusable?: ControlSession; requestedModel: Awaited<ReturnType<typeof validateRequestedModel>> }
> {
  assertTaskBindingAuthority(input)
  controlPromptContextForMessage(input)
  // Resolve durable idempotent acceptance facts before live Session lookup so
  // deleted explicit owners classify payload conflict (409) and deleted replay (410).
  const existing = identity && lookupDurableControlRequest(Instance.project.id, identity, Boolean(input.sessionID))
  if (existing) {
    const info = await Session.getInProject({ sessionID: existing.sessionID, projectID: Instance.project.id })
    assertPublicSessionOperationAuthority(info, "session.prompt")
    const messages = controlReplies(info.id, existing.messageID)
    const settled = messages.findLast(message => isSettledReplyToUserMessage(message, existing.messageID))
    return { accepted: {
      input, control: { info, created: false }, inputID: existing.messageID,
      ...(settled && { replay: { settled, messages } }),
    } }
  }
  const reusable = await resolveReusableSession(input)
  return { reusable, requestedModel: await validateRequestedModel(input) }
}

async function run(admission: Admission, onEvent?: StreamCallback, options?: { signal: AbortSignal }): Promise<RunResult> {
  if (options?.signal.aborted) return { type: "aborted" }
  const { inputID, replay } = admission
  if (replay) {
    rethrowAssistantError(replay.settled)
    return { type: "completed", result: buildResult(replay.settled, replay.messages) }
  }
  const inflight = inflightControlRequests.get(inputID)
  if (inflight) return inflight
  const promise = runOwned(admission, onEvent, options)
  inflightControlRequests.set(inputID, promise)
  try {
    return await promise
  } finally {
    inflightControlRequests.delete(inputID)
  }
}

async function runOwned(
  { input, control, inputID }: Admission,
  onEvent?: StreamCallback,
  streamOptions?: { signal: AbortSignal },
): Promise<RunResult> {
  const payload = loggedInput(input)
  log.info("panel request received", {
    input: payload,
    stream: !!onEvent,
  })
  let promptOwner: AbortSignal | undefined
  let abortSettle: Promise<boolean> | undefined
  const signal = streamOptions && AbortSignal.any([streamOptions.signal])

  const unsubs: (() => void)[] = []

  try {
    signal?.throwIfAborted()
    const controlSession = control
    if (signal?.aborted) return { type: "aborted" } satisfies RunResult
    const settleOwnedPrompt = () => {
      const owner = promptOwner
      if (!owner) return
      abortSettle ??= import("@/engine/cancellation-scope").then(({ terminateOwnedSessionPromptInScope }) => {
        const current = SessionStatus.executionOccurrence(controlSession.info.id)
        if (current?.owner === owner && current.inputMessageID !== inputID) return false
        return terminateOwnedSessionPromptInScope({
          session: controlSession.info,
          owner,
          origin: createExecutionCancellationOrigin({
            actor: "control_agent",
            source: "control.message_stream_disconnect",
            surface: input.surface,
            requestID: input.request_id,
            reason: "panel message stream request aborted",
            targetSessionID: controlSession.info.id,
            ...(input.taskID ? { taskID: input.taskID } : {}),
          }),
          handle: "ControlMessage.handleStream.abort",
        })
      })
    }
    if (signal) {
      signal.addEventListener("abort", settleOwnedPrompt, { once: true })
      unsubs.push(() => signal.removeEventListener("abort", settleOwnedPrompt))
    }
    log.info(control.created ? "panel control session created" : "panel control session reused", {
      input: payload,
      panel_session: control.info,
      stream: !!onEvent,
    })

    if (onEvent) {
      // Assistant input ownership is immutable. Reuse it only inside this request.
      let verifiedMessageID: string | undefined
      unsubs.push(
        Bus.subscribe(Message.Event.PartUpdated, (event) => {
          if (signal?.aborted) return
          const part = event.properties.part
          if (part.type !== "tool" || part.sessionID !== controlSession.info.id) return
          if (part.messageID !== verifiedMessageID) {
            const owned = Database.use(db => db.select({ id: MessageTable.id }).from(MessageTable).where(and(
              eq(MessageTable.id, part.messageID), eq(MessageTable.session_id, part.sessionID), acceptsInput(inputID),
            )).get())
            if (!owned) return
            verifiedMessageID = owned.id
          }
          onEvent(PanelMessageStreamEvent.parse({ type: "tool", tool: part.tool }))
        }),
      )
    }

    const executePrompt = () =>
      withControlPromptContext(controlSession.info.id, controlPromptContextForMessage(input), () =>
        provideInitializedProjectExecution({
          directory: controlSession.info.directory, signal,
          fn: () => SessionPrompt.loop({ sessionID: controlSession.info.id, reply_to_message_id: inputID, peer_wait_signal: signal }),
        }),
      )
    const result = await (signal
      ? SessionPrompt.withPromptOwnerCapture(
          controlSession.info.id,
          (owner) => {
            if (promptOwner) return
            promptOwner = owner
            if (signal.aborted) settleOwnedPrompt()
          },
          executePrompt,
        )
      : executePrompt())

    if (result.info.role !== "assistant") {
      throw new Error(`Control message ended with unexpected ${result.info.role} message ${result.info.id}`)
    }
    rethrowAssistantError(result)
    const output = buildResult(result, controlReplies(controlSession.info.id, inputID))
    log.info("panel request completed", {
      input: payload,
      panel_session_id: controlSession.info.id,
      result: loggedResult(output),
    })
    return { type: "completed", result: output } satisfies RunResult
  } catch (error) {
    if (signal?.aborted) return { type: "aborted" } satisfies RunResult
    if (isExecutionCancellationError(error)) {
      const interrupted = new ControlExecutionInterruptedError({
        message: "Control execution was aborted.",
        sessionID: control.info.id,
        reason: "aborted",
        errorName: "MessageAbortedError",
      })
      log.info("panel request aborted locally", {
        input: payload,
        panel_session_id: control.info.id,
        source: error.origin.source,
      })
      throw interrupted
    }
    log.error("panel request failed", {
      input: payload,
      panel_session_id: control?.info.id,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  } finally {
    for (const unsub of unsubs) unsub()
    if (abortSettle) await abortSettle
  }
}

function controlPromptContextForMessage(input: z.infer<typeof ControlMessageInput>) {
  serverChannelBinding(input)
  return ControlPromptContext.parse({
    surface: input.surface,
    taskID: input.taskID,
    sessionID: input.sessionID,
    channel: input.channel,
    thread: input.thread,
    userID: input.user_id,
    source: input.source,
    allowCreate: input.allow_create,
    requestID: input.request_id,
  })
}

function buildUserParts(input: z.infer<typeof ControlMessageInput>) {
  const parts: Parameters<typeof SessionPrompt.prompt>[0]["parts"] = [
    {
      type: "text" as const,
      text: input.text,
    },
  ]
  if (input.attachments?.length) {
    for (const att of input.attachments) {
      parts.push({
        type: "file" as const,
        mime: att.mime,
        url: att.url,
        ...(att.filename ? { filename: att.filename } : {}),
      })
    }
  }
  return parts
}

async function validateRequestedModel(
  input: z.infer<typeof ControlMessageInput>,
): Promise<{ providerID: string; modelID: string } | undefined> {
  if (!input.model) return undefined
  const parsed = Provider.parseModel(input.model)
  await Provider.getModel(parsed.providerID, parsed.modelID)
  return parsed
}

function rethrowAssistantError(message: Message.WithParts): void {
  if (message.info.role !== "assistant" || !message.info.error) return
  const error: unknown = message.info.error
  if (Provider.ModelNotFoundError.isInstance(error)) {
    throw new Provider.ModelNotFoundError(error.data)
  }
  const errObj = message.info.error
  if (errObj.name === "MessageAbortedError") {
    throw new ControlExecutionInterruptedError({
      message: "Control execution was aborted.",
      sessionID: message.info.sessionID,
      reason: "aborted",
      errorName: errObj.name,
    })
  }
  if (errObj.name === "ProcessExecutionInterruptedError") {
    throw new ControlExecutionInterruptedError({
      message: "Control execution was interrupted by a process restart.",
      sessionID: message.info.sessionID,
      reason: "process_interrupted",
      errorName: errObj.name,
    })
  }
  const providerError = assistantErrorText(message)
  if (providerError) {
    const data = errObj.data as Record<string, unknown>
    const statusCode =
      typeof data.statusCode === "number" && Number.isInteger(data.statusCode) ? data.statusCode : undefined
    const isRetryable = typeof data.isRetryable === "boolean" ? data.isRetryable : undefined
    throw new ControlProviderError({
      message: ProviderError.redactSensitiveProviderText(providerError),
      providerID: message.info.providerID,
      modelID: message.info.modelID,
      errorName: errObj.name,
      ...(statusCode !== undefined ? { statusCode } : {}),
      ...(isRetryable !== undefined ? { isRetryable } : {}),
    })
  }
}

function assistantErrorText(message: Message.WithParts) {
  if (message.info.role !== "assistant" || !message.info.error) return
  const source = `${message.info.providerID}/${message.info.modelID}`
  const error = message.info.error
  const status =
    "statusCode" in error.data && typeof error.data.statusCode === "number" ? `, status ${error.data.statusCode}` : ""
  const detail = "message" in error.data && typeof error.data.message === "string" ? error.data.message : undefined
  if (detail) return `Provider error (${source}${status}): ${detail}`
  return `Provider error (${source}): ${error.name}`
}

function serverChannelBinding(input: z.infer<typeof ControlMessageInput>) {
  const platform = ChannelId.safeParse(input.surface)
  if (!platform.success) return undefined
  if (!input.channel || !input.thread) {
    throw new Error(`Control channel surface "${platform.data}" requires channel and thread.`)
  }
  return {
    platform: platform.data,
    channel: input.channel,
    thread: input.thread,
  }
}

function assertTaskBindingAuthority(input: z.infer<typeof ControlMessageInput>): void {
  if (!input.taskID) return
  requireTaskInCurrentProject(input.taskID, Instance.project.id)
}

async function resolveReusableSession(input: z.infer<typeof ControlMessageInput>): Promise<ControlSession | undefined> {
  if (!input.sessionID) return undefined
  const reusable = (input.surface === "panel" || input.surface === "gateway") && !input.taskID
  if (!reusable) {
    throw new Error(
      `Explicit sessionID is not supported for control surface "${input.surface}"${input.taskID ? " with taskID" : ""}.`,
    )
  }
  const info = await Session.getInProject({ sessionID: input.sessionID, projectID: Instance.project.id })
  assertPublicSessionOperationAuthority(info, "session.prompt")
  return {
    info,
    created: false,
  } satisfies ControlSession
}

const PanelToolObservation = z
  .object({
    kind: ControlMessageResult.shape.kind.optional(),
    task_id: z.string().optional(),
    interaction_id: z.string().optional(),
    session_id: z.string().optional(),
    local_action: ControlMessageResult.shape.local_action,
    attachments: ControlMessageResult.shape.attachments,
  })
  .strip()

export function buildResult(finalMessage: Message.WithParts, turnMessages: Message.WithParts[]): z.infer<typeof ControlMessageResult> {
  const toolResultRefs: z.infer<typeof ControlMessageResult>["tool_result_refs"] = []
  const observation: z.infer<typeof PanelToolObservation> = {}
  for (const message of turnMessages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || !part.tool.startsWith("panel_") || part.state.status !== "completed") continue
      toolResultRefs.push({
        session_id: part.sessionID,
        message_id: part.messageID,
        part_id: part.id,
        call_id: part.callID,
        tool_name: part.tool,
      })
      try {
        const parsed = PanelToolObservation.safeParse(
          JSON.parse(rawToolResultOutput(part.state.output, part.state.metadata)),
        )
        if (!parsed.success) continue
        const next = parsed.data
        // Singular fields describe the first substantive action. Later calls
        // can supply missing facts, and all completed calls retain their refs.
        if (next.kind && next.kind !== "panel_response") observation.kind ??= next.kind
        if (next.task_id) observation.task_id ??= next.task_id
        if (next.interaction_id && (!next.task_id || next.task_id === observation.task_id)) {
          observation.interaction_id ??= next.interaction_id
        }
        if (next.session_id) observation.session_id ??= next.session_id
        if (next.local_action) observation.local_action ??= next.local_action
        if (next.attachments?.length) (observation.attachments ??= []).push(...next.attachments)
      } catch {
        // The durable tool part remains the fact even when its output is not a
        // panel action projection. Do not turn a completed physical call into
        // a Control Agent failure.
      }
    }
  }

  return ControlMessageResult.parse({
    ...observation,
    kind: observation.kind ?? "panel_response",
    message_id: finalMessage.info.id,
    control_session_id: finalMessage.info.sessionID,
    tool_result_refs: toolResultRefs,
  })
}

function loggedInput(input: z.infer<typeof ControlMessageInput>) {
  return {
    surface: input.surface,
    text: input.text,
    ...(input.taskID ? { taskID: input.taskID } : {}),
    ...(input.sessionID ? { sessionID: input.sessionID } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.channel ? { channel: input.channel } : {}),
    ...(input.thread ? { thread: input.thread } : {}),
    ...(input.user_id ? { user_id: input.user_id } : {}),
    ...(input.request_id ? { request_id: input.request_id } : {}),
    ...(input.source ? { source: input.source } : {}),
    allow_create: input.allow_create,
  }
}

function loggedResult(result: z.infer<typeof ControlMessageResult>) {
  return {
    kind: result.kind,
    message_id: result.message_id,
    control_session_id: result.control_session_id,
    ...(result.task_id ? { task_id: result.task_id } : {}),
    ...(result.session_id ? { session_id: result.session_id } : {}),
    ...(result.interaction_id ? { interaction_id: result.interaction_id } : {}),
    ...(result.local_action ? { local_action: result.local_action } : {}),
    ...(result.attachments ? { attachments: result.attachments } : {}),
  }
}
