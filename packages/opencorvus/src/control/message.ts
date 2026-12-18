import z from "zod"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { Provider } from "@/provider/provider"
import { Message, Session, SessionStatus } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPrompt } from "@/session/prompt"
import { Identifier } from "@/id/id"
import { MessageStore } from "@/session/message-store"
import { MessageTable } from "@/session/session.sql"
import { Database, NotFoundError, and, eq, or, sql } from "@/storage/db"
import { EngineTaskTable } from "@/engine"
import { ControlMessageInput, ControlMessageResult, PanelMessageStreamEvent } from "./message-schema"
import { ControlPromptContext, withControlPromptContext } from "./prompt"
import { Bus } from "@/bus"
import { Log } from "@/util/log"
import { Instance } from "@/project/instance"
import { ChannelId } from "@/channel/catalog"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { ProjectMemory } from "@/memory/project-memory"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { assistantAcceptsInputSql, isCompletedReplyToUserMessage } from "@/session/completed-reply"
import { rawToolResultOutput } from "@/session/tool-result-normalization"

const log = Log.create({ service: "control-message" })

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
    await resolveReusableSession(input)
  }

  export async function handle(raw: z.input<typeof ControlMessageInput>) {
    const input = ControlMessageInput.parse(raw)
    const runResult = await run(input)
    if (runResult.type !== "completed") throw new Error("Non-streaming control message aborted unexpectedly")
    return runResult.result
  }

  export async function handleStream(
    raw: z.input<typeof ControlMessageInput>,
    onEvent: StreamCallback,
    options: { signal: AbortSignal },
  ) {
    const input = ControlMessageInput.parse(raw)
    const runResult = await run(input, onEvent, options)
    return runResult.type === "completed" ? runResult.result : undefined
  }
}

async function run(
  input: z.infer<typeof ControlMessageInput>,
  onEvent?: StreamCallback,
  streamOptions?: { signal: AbortSignal },
) {
  const payload = loggedInput(input)
  log.info("panel request received", {
    input: payload,
    stream: !!onEvent,
  })
  let control: ControlSession | undefined
  let promptOwner: AbortSignal | undefined
  let abortSettle: Promise<boolean> | undefined
  const signal = streamOptions && AbortSignal.any([streamOptions.signal])

  const unsubs: (() => void)[] = []

  try {
    signal?.throwIfAborted()
    const reusableControl = await resolveReusableSession(input)
    const model = await resolveModel(input.model)
    signal?.throwIfAborted()
    control = await resolveSession(input, reusableControl, signal)
    const controlSession = control
    if (signal?.aborted) return { type: "aborted" } satisfies RunResult
    if (signal) SessionPromptState.assertLocalPromptIdle(controlSession.info.id)
    const inputID = Identifier.ascending("message")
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
      onEvent(PanelMessageStreamEvent.parse({ type: "start" }))
    }

    const agent = "control"
    const parts = buildUserParts(input)
    const promptContext = controlPromptContextForMessage(input)

    const executePrompt = () =>
      withControlPromptContext(controlSession.info.id, promptContext, () =>
        SessionPrompt.prompt({
          sessionID: controlSession.info.id,
          messageID: inputID,
          author: "user",
          agent,
          model,
          byteMaterializationProjectID: controlSession.info.projectID,
          extra: ProjectMemory.userInputExtra({ surface: "control.message", literalText: input.text }),
          parts: parts as any,
        }, { signal }),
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
    const providerError = assistantErrorText(result)
    if (providerError) throw new Error(providerError)
    const output = buildResult(result, controlReplies(controlSession.info.id, inputID))
    log.info("panel request completed", {
      input: payload,
      panel_session_id: controlSession.info.id,
      result: loggedResult(output),
    })
    return { type: "completed", result: output } satisfies RunResult
  } catch (error) {
    if (signal?.aborted) return { type: "aborted" } satisfies RunResult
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

async function resolveModel(explicitModel?: string) {
  // Control messages always execute as the fixed control primary. Their model
  // must resolve from that same identity rather than the user's default coding
  // assistant.
  const { resolveAgentModelRef } = await import("@/agent/model")
  const control = await PrimaryAssistantRegistry.get("control")
  return resolveAgentModelRef(control.name, {
    explicitModel: explicitModel ? Provider.parseModel(explicitModel) : null,
  })
}

function buildUserParts(input: z.infer<typeof ControlMessageInput>) {
  const parts: Array<Record<string, unknown>> = [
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

async function resolveReusableSession(input: z.infer<typeof ControlMessageInput>): Promise<ControlSession | undefined> {
  const reusable = input.surface === "panel" && !input.taskID
  if (reusable && input.sessionID) {
    const info = await Session.getInProject({ sessionID: input.sessionID, projectID: Instance.project.id })
    assertPublicSessionOperationAuthority(info, "session.prompt")
    return {
      info,
      created: false,
    } satisfies ControlSession
  }
}

async function resolveSession(
  input: z.infer<typeof ControlMessageInput>,
  reusable: ControlSession | undefined,
  signal?: AbortSignal,
): Promise<ControlSession> {
  if (reusable) return reusable
  const parentID = input.taskID ? taskScope(input.taskID)?.sessionID : undefined
  const info = await Session.createNext({
    kind: "assistant",
    directory: Instance.directory,
    signal,
    title: `Panel control (${input.surface})`,
    ...(parentID ? { parentID } : {}),
  })
  return {
    info,
    created: true,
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

function buildResult(finalMessage: Message.WithParts, turnMessages: Message.WithParts[]): z.infer<typeof ControlMessageResult> {
  const toolResultRefs: z.infer<typeof ControlMessageResult>["tool_result_refs"] = []
  let observation: z.infer<typeof PanelToolObservation> | undefined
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
        if (parsed.success) observation = parsed.data
      } catch {
        // The durable tool part remains the fact even when its output is not a
        // panel action projection. Do not turn a completed physical call into
        // a Control Agent failure.
      }
    }
  }

  return ControlMessageResult.parse({
    kind: observation?.kind ?? "panel_response",
    message_id: finalMessage.info.id,
    control_session_id: finalMessage.info.sessionID,
    tool_result_refs: toolResultRefs,
    ...(observation?.task_id ? { task_id: observation.task_id } : {}),
    ...(observation?.interaction_id ? { interaction_id: observation.interaction_id } : {}),
    ...(observation?.session_id ? { session_id: observation.session_id } : {}),
    ...(observation?.local_action ? { local_action: observation.local_action } : {}),
    ...(observation?.attachments ? { attachments: observation.attachments } : {}),
  })
}

function taskScope(taskID?: string) {
  if (!taskID) return
  const row = Database.use((db) =>
    db
      .select({ taskID: EngineTaskTable.id, sessionID: EngineTaskTable.session_id })
      .from(EngineTaskTable)
      .where(and(eq(EngineTaskTable.id, taskID), eq(EngineTaskTable.project_id, Instance.project.id)))
      .get(),
  )
  return row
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

export async function controlFinalMessageText(
  result: Pick<z.infer<typeof ControlMessageResult>, "control_session_id" | "message_id">,
): Promise<string> {
  const message = await MessageStore.get({
    sessionID: result.control_session_id,
    messageID: result.message_id,
  })
  if (message.info.role !== "assistant") {
    throw new Error(`Control final message ${result.message_id} is not an assistant message`)
  }
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim()
}
