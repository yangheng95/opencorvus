import { isDeepStrictEqual } from "node:util"
import { syncPartInTransaction } from "@/memory/history/projection"
import { syncMessageInTransaction } from "@/artifact-space/indexer"
import z from "zod"
import { Identifier } from "@/id/id"
import { Database, NotFoundError, asc, eq, inArray, sql } from "@/storage/db"
import {
  InteractiveArtifactTable,
  MessageTable,
  PartTable,
  SessionEventTable,
  SessionTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
  type ToolOutcomePartData,
} from "./session.sql"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { completedToolOutcomeOutputs, copiedToolResultBindings, toolOutcomePartIdentity } from "./tool-outcome-facts"
import { fileSource } from "@/tool/source"
import { copiedMcpAppMetadata, prepareInteractiveArtifactCopies } from "@/interactive-artifact/copy"
import { settleMcpAppsInTransaction } from "@/interactive-artifact/mcp-app-settlement"
import {
  invalidRollout,
  prepareRolloutResources,
  packRolloutResources,
  readRolloutArtifacts,
  rebindRolloutMetadata,
  RolloutImportError,
  RolloutResources,
} from "./rollout-resources"
import { packRolloutOutputs, prepareRolloutOutputs, rebindRolloutOutput, RolloutOutputs } from "./rollout-outputs"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { bindImportedAttachmentLocators } from "./attachment-index"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionHandoff } from "./compaction-handoff"
import { Message } from "./message"
import {
  assembleToolPart,
  insertCopiedProgress,
  isToolRequestPartData,
  safeToolProgress,
  toolProgressHistory,
  type ToolProgressFact,
} from "./tool-part-facts"
import { assertOrdinaryPartStorable, assertToolFactsStorable } from "./part-storage"
import { validateSessionMessageRole } from "./message-role-invariant"
import { TodoStore } from "./todo-store"

export const SessionEventKindSchema = z.enum([
  "user_input",
  "assistant_turn",
  "tool_call",
  "tool_result",
  "compaction_checkpoint",
  "permission_decision",
  "session_control",
])

export const SessionEventRolloutLineSchema = z
  .object({
    version: z.literal(1),
    session_id: z.string().min(1),
    seq: z.number().int().positive(),
    kind: SessionEventKindSchema,
    ref_id: z.string().min(1),
    time_created: z.number().int(),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict()

export type SessionEventRolloutLine = z.infer<typeof SessionEventRolloutLineSchema>

export const ROLLOUT_HYDRATION_KEY = "_rollout_hydration" as const

const HYDRATION_QUERY_CHUNK_SIZE = 200

type RolloutHydrationPart = Omit<typeof PartTable.$inferSelect, "message_id">

type RolloutHydrationToolRequest = Omit<typeof ToolPartRequestTable.$inferSelect, "message_id"> & {
  progress?: ToolProgressFact[]
  outcome?: Omit<typeof ToolPartOutcomeTable.$inferSelect, "request_part_id">
}

export type RolloutHydrationMessage = {
  id: string
  time_created: number
  time_updated: number
  data: Record<string, unknown>
  parts: RolloutHydrationPart[]
  tool_requests: RolloutHydrationToolRequest[]
}

export function buildRolloutHydrationMessages(db: Database.TxOrDb, sessionID: string): RolloutHydrationMessage[] {
  const messageRows = db
    .select()
    .from(MessageTable)
    .where(eq(MessageTable.session_id, sessionID))
    .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
    .all()
  if (messageRows.length === 0) return []

  const messageIDs = messageRows.map((row) => row.id)
  const partsByMessage = new Map<string, RolloutHydrationPart[]>()
  const requestsByMessage = new Map<string, Array<typeof ToolPartRequestTable.$inferSelect>>()
  const allRequestIDs: string[] = []

  for (let idx = 0; idx < messageIDs.length; idx += HYDRATION_QUERY_CHUNK_SIZE) {
    const chunk = messageIDs.slice(idx, idx + HYDRATION_QUERY_CHUNK_SIZE)
    const partRows = db
      .select()
      .from(PartTable)
      .where(inArray(PartTable.message_id, chunk))
      .orderBy(asc(PartTable.time_created), asc(PartTable.id))
      .all()
    for (const part of partRows) {
      let bucket = partsByMessage.get(part.message_id)
      if (!bucket) {
        bucket = []
        partsByMessage.set(part.message_id, bucket)
      }
      bucket.push({
        id: part.id,
        time_created: part.time_created,
        time_updated: part.time_updated,
        data: part.data,
      })
    }

    const requestRows = db
      .select()
      .from(ToolPartRequestTable)
      .where(inArray(ToolPartRequestTable.message_id, chunk))
      .orderBy(asc(ToolPartRequestTable.time_created), asc(ToolPartRequestTable.id))
      .all()
    for (const req of requestRows) {
      let bucket = requestsByMessage.get(req.message_id)
      if (!bucket) {
        bucket = []
        requestsByMessage.set(req.message_id, bucket)
      }
      bucket.push(req)
      allRequestIDs.push(req.id)
    }
  }

  const outcomeRows: Array<typeof ToolPartOutcomeTable.$inferSelect> = []
  for (let idx = 0; idx < allRequestIDs.length; idx += HYDRATION_QUERY_CHUNK_SIZE) {
    const chunk = allRequestIDs.slice(idx, idx + HYDRATION_QUERY_CHUNK_SIZE)
    const rows = db
      .select()
      .from(ToolPartOutcomeTable)
      .where(inArray(ToolPartOutcomeTable.request_part_id, chunk))
      .all()
    outcomeRows.push(...rows)
  }
  const progress = toolProgressHistory(db, allRequestIDs)
  const resolvedOutputs = completedToolOutcomeOutputs(db, outcomeRows)
  const outcomeByRequestID = new Map<string, RolloutHydrationToolRequest["outcome"]>()
  for (const out of outcomeRows) {
    let serializedData: ToolOutcomePartData = out.data
    if (out.data.outcome === "completed") {
      const { resultAttemptID: _deferred, ...rest } = out.data
      serializedData = { ...rest, output: resolvedOutputs.get(out.id) ?? rest.output ?? "" }
    }
    outcomeByRequestID.set(out.request_part_id, {
      id: out.id,
      time_created: out.time_created,
      data: serializedData,
    })
  }

  return messageRows.map((msg) => ({
    id: msg.id,
    time_created: msg.time_created,
    time_updated: msg.time_updated,
    data: msg.data as unknown as Record<string, unknown>,
    parts: partsByMessage.get(msg.id) ?? [],
    tool_requests: (requestsByMessage.get(msg.id) ?? []).map((req) => {
      const outcome = outcomeByRequestID.get(req.id)
      return {
        id: req.id,
        time_created: req.time_created,
        data: req.data,
        progress: progress.get(req.id),
        ...(outcome ? { outcome } : {}),
      }
    }),
  }))
}

const HydrationFact = z.object({
  id: z.string().min(1),
  time_created: z.number().int(),
  data: z.record(z.string(), z.unknown()),
})

const HydrationRow = HydrationFact.extend({ time_updated: z.number().int() })

const HydrationMessageList = z.array(
  HydrationRow.extend({
    parts: z.array(HydrationRow),
    tool_requests: z.array(HydrationFact.extend({
      progress: z.array(z.object({
        title: z.string().nullable(),
        metadata: z.record(z.string(), z.unknown()).nullable(),
        time_created: z.number().int(),
      }).refine((row) => row.title !== null || row.metadata !== null).transform(safeToolProgress))
        .refine((rows) => rows.every((row, i) => i === 0 || rows[i - 1]!.time_created <= row.time_created))
        .optional(),
      outcome: HydrationFact.extend({
        data: z.looseObject({
          outcome: z.enum(["completed", "failed"]),
          time: z.object({ end: z.number() }),
          resultAttemptID: z.never().optional(),
        }),
      }).optional(),
    })),
  }),
)

const HydrationMessages = HydrationMessageList.min(1)

const HydrationBundle = z.discriminatedUnion("version", [
  z.object({ version: z.literal(1), messages: HydrationMessages }).strict(),
  z.object({ version: z.literal(2), messages: HydrationMessages, resources: RolloutResources }).strict(),
  z.object({ version: z.literal(3), messages: HydrationMessages, resources: RolloutResources, outputs: RolloutOutputs }).strict(),
  z.object({
    version: z.literal(4),
    messages: HydrationMessageList,
    resources: RolloutResources,
    outputs: RolloutOutputs,
    event_count: z.number().int().positive().optional(),
  }).strict(),
])

function parseRolloutHydrationMessages(lines: readonly SessionEventRolloutLine[]) {
  const first = lines[0]!
  for (const [position, event] of lines.entries()) {
    if (event.session_id !== first.session_id) invalidRollout('Source Session changed at event ' + (position + 1))
    if (position && event.seq <= lines[position - 1]!.seq) invalidRollout('Non-increasing sequence at event ' + (position + 1))
  }
  const index = lines.findIndex((line) => ROLLOUT_HYDRATION_KEY in line.payload)
  if (index !== 0 || lines.some((line, i) =>
    i > 0 && ROLLOUT_HYDRATION_KEY in line.payload
  )) invalidRollout("A full rollout must contain one Session with its message bundle on the first event")
  const bundle = HydrationBundle.safeParse(first.payload[ROLLOUT_HYDRATION_KEY])
  if (!bundle.success) invalidRollout(`Invalid rollout bundle at ${bundle.error.issues[0]!.path.join(".")}`)
  if (bundle.data.version === 4) {
    if (bundle.data.event_count !== undefined && lines.length !== bundle.data.event_count) {
      invalidRollout(`Rollout expected ${bundle.data.event_count} events, found ${lines.length}`)
    }
    for (const [position, event] of lines.entries()) {
      if (event.seq !== first.seq + position) {
        invalidRollout(`Non-contiguous rollout sequence at event ${position + 1}: expected ${first.seq + position}, got ${event.seq}`)
      }
    }
  }
  // The importer rebinds all reference IDs through the same two maps.
  // Reject ambiguous identities before preparing or publishing resources.
  const identities = new Set<string>()
  function claim(id: string) {
    if (identities.has(id)) invalidRollout(`Duplicate rollout identity ${id}`)
    identities.add(id)
  }
  const messages = new Map<string, Message.Info>()
  const parts = new Map<string, Message.Part>()
  type Request = z.infer<typeof HydrationMessages>[number]["tool_requests"][number]
  const requests = new Map<string, { messageID: string; tool: string; callID: string; outcome: Request["outcome"] }>()
  for (const msg of bundle.data.messages) {
    const info = Message.Info.safeParse({ ...msg.data, id: msg.id, sessionID: first.session_id })
    if (!info.success) invalidRollout(`Invalid Message ${msg.id}`)
    claim(msg.id)
    messages.set(msg.id, info.data)
    if (info.data.role === "user" && msg.tool_requests.length) invalidRollout(`Tool request on user Message ${msg.id}`)
    for (const part of msg.parts) {
      const value = Message.Part.safeParse({ ...part.data, id: part.id, messageID: msg.id, sessionID: first.session_id })
      if (!value.success || value.data.type === "tool") invalidRollout(`Invalid ordinary Part ${part.id}`)
      claim(part.id)
      parts.set(part.id, value.data)
      assertOrdinaryPartStorable(part.id, part.data, info.data)
    }
    for (const request of msg.tool_requests) {
      if (!isToolRequestPartData(request.data) || typeof request.data.time?.start !== "number") {
        invalidRollout(`Invalid Tool request ${request.id}`)
      }
      const outcome = request.outcome?.data
      const state = Message.ToolState.safeParse({
        ...(outcome ?? request.data),
        status: !outcome ? "running" : outcome.outcome === "completed" ? "completed" : "error",
        input: request.data.input,
        time: { start: request.data.time.start, end: outcome?.time.end },
      })
      if (!state.success) invalidRollout(`Invalid Tool state on request ${request.id}`)
      assertToolFactsStorable(request.id, request.data, outcome)
      claim(request.id)
      if (request.outcome) claim(request.outcome.id)
      requests.set(request.id, {
        messageID: msg.id, tool: request.data.tool, callID: request.data.callID, outcome: request.outcome,
      })
    }
  }

  const calls = new Set<string>()
  const results = new Map<string, SessionEventRolloutLine["payload"]>()
  for (const [position, event] of lines.entries()) {
    const { ref_id: ref, payload: p } = event
    function fail(field: string): never {
      invalidRollout(`Rollout event ${position + 1} (${event.kind}) has invalid ${field} for ${ref}`)
    }
    if (event.kind === "user_input" || event.kind === "assistant_turn") {
      const info = messages.get(ref) ?? fail("ref_id")
      if (p.message_id !== ref) fail("message_id")
      const role = event.kind === "user_input" ? "user" : "assistant"
      if (info.role !== role || p.role !== role) fail("role")
      if (info.role === "assistant" && (p.parent_id !== info.parentID || messages.get(info.parentID)?.role !== "user")) {
        fail("parent_id")
      }
    } else if (event.kind === "tool_call" || event.kind === "tool_result") {
      const request = requests.get(ref) ?? fail("ref_id")
      if (p.part_id !== ref) fail("part_id")
      if (p.message_id !== request.messageID || messages.get(request.messageID)?.role !== "assistant") fail("message_id")
      if (p.tool !== request.tool) fail("tool")
      if ((event.kind === "tool_call" || p.call_id !== undefined) && p.call_id !== request.callID) fail("call_id")
      if (event.kind === "tool_call") {
        if (calls.has(ref)) fail("tool_call (duplicate)")
        calls.add(ref)
      } else {
        const outcome = request.outcome ?? fail("outcome")
        if (p.outcome_id !== outcome.id || p.outcome !== outcome.data.outcome) fail("outcome_id or outcome")
        const { [ROLLOUT_HYDRATION_KEY]: _bundle, ...result } = p
        const prior = results.get(ref)
        if (prior && !isDeepStrictEqual(prior, result)) fail("tool result (conflicting duplicate)")
        results.set(ref, result)
      }
    } else if (event.kind === "compaction_checkpoint") {
      const part = parts.get(ref) ?? fail("ref_id")
      if (part.type !== "compaction" || p.part_id !== ref) fail("part_id")
      if (p.message_id !== part.messageID || messages.get(part.messageID)?.role !== "assistant") fail("message_id")
      for (const field of ["anchor_id", "tail_start_id"] as const) {
        const id = part[field]
        if (p[field] !== id || (id !== undefined && !messages.has(id))) fail(field)
      }
    } else {
      if (p.message_id !== undefined && (typeof p.message_id !== "string" || !messages.has(p.message_id))) fail("message_id")
      if (p.part_id !== undefined) {
        const id = p.part_id
        if (typeof id !== "string") fail("part_id")
        const owner = parts.get(id)?.messageID ?? requests.get(id)?.messageID
        if (!owner || (p.message_id !== undefined && owner !== p.message_id)) fail("part_id")
      }
    }
  }
  for (const [partID, request] of requests.entries()) {
    if (!calls.has(partID)) {
      invalidRollout(`Rollout bundle is missing tool_call event for ${partID}`)
    }
    if (request.outcome && !results.has(partID)) {
      invalidRollout(`Rollout bundle is missing tool_result event for settled outcome ${request.outcome.id} on ${partID}`)
    }
  }
  for (const msg of bundle.data.messages) {
    if (msg.data.role === "assistant" && msg.data.summary === true && !msg.data.error) {
      const hasVisibleText = msg.parts.some(
        (part) => part.data.type === "text" && typeof part.data.text === "string" && part.data.text.trim().length > 0,
      )
      if (!hasVisibleText) {
        invalidRollout(`Compaction summary message ${msg.id} must contain final-step visible text`)
      }
    }
  }
  return {
    messages: bundle.data.messages as RolloutHydrationMessage[],
    version: bundle.data.version,
    resources: bundle.data.version === 1 ? undefined : bundle.data.resources,
    outputs: "outputs" in bundle.data ? bundle.data.outputs : undefined,
  }
}

function rolloutEvidence(
  info: Message.Info,
  parts: RolloutHydrationPart[],
  requests: RolloutHydrationToolRequest[],
): Message.WithParts {
  const { sessionID, id: message_id } = info
  return {
    info,
    parts: [
      ...parts.map(({ id, data }) => Message.Part.parse({ ...data, id, sessionID, messageID: message_id })),
      ...requests.map(({ id, data, outcome, progress }) =>
        assembleToolPart({
          row: { id, message_id },
          request: data,
          sessionID,
          outcome,
          progress: progress?.at(-1),
          output: outcome?.data.outcome === "completed" ? outcome.data.output : undefined,
        }),
      ),
    ],
  }
}

export function emptyRolloutProject(db: Database.TxOrDb, sessionID: string) {
  const target = db
    .select({
      projectID: SessionTable.project_id,
      timeArchived: SessionTable.time_archived,
      hasMessages: sql<number>`exists(select 1 from ${MessageTable} where ${MessageTable.session_id} = ${sessionID})`,
      hasEvents: sql<number>`exists(select 1 from ${SessionEventTable} where ${SessionEventTable.session_id} = ${sessionID})`,
    })
    .from(SessionTable)
    .where(eq(SessionTable.id, sessionID))
    .get()
  if (!target) throw new NotFoundError({ message: `Session not found: ${sessionID}` })
  if (target.timeArchived !== null) {
    invalidRollout(`Archived Session cannot receive rollout import until restored: ${sessionID}`)
  }
  if (target.hasMessages || target.hasEvents) {
    throw new RolloutImportError({
      code: "target_not_empty",
      message: `Full rollout import requires an empty Session: ${sessionID}`,
    })
  }
  return target.projectID
}

function prepareRolloutMessages(
  sourceSessionID: string,
  targetSessionID: string,
  messages: readonly RolloutHydrationMessage[],
  resources: Awaited<ReturnType<typeof prepareRolloutResources>>,
  outputPaths: ReadonlyMap<string, string>,
) {
  const msgIdMap = new Map<string, string>()
  const partIdMap = new Map<string, string>()
  const users = new Set<string>()
  for (const msg of messages) {
    if (msgIdMap.has(msg.id)) invalidRollout(`Duplicate Message ${msg.id}`)
    if (msg.data.role === "user") users.add(msg.id)
    msgIdMap.set(msg.id, Identifier.ascending("message"))
    // MessageStore merges ordinary parts and tool requests on this same
    // timeline. Preserve their relative order when timestamps tie.
    const timeline = [...msg.parts, ...msg.tool_requests]
      .sort((a, b) => a.time_created - b.time_created || compareCanonicalStrings(a.id, b.id))
    for (const part of timeline) {
      if (partIdMap.has(part.id)) invalidRollout(`Duplicate Part ${part.id}`)
      partIdMap.set(part.id, Identifier.ascending("part"))
    }
    const copiedHistoricalAssistant =
      msg.data.role === "assistant" && msg.data.copySources !== undefined
    for (const req of msg.tool_requests) {
      if (!req.outcome) {
        if (copiedHistoricalAssistant) continue
        invalidRollout(
          `Unsettled Tool request ${req.id} (${req.data.tool}) on Message ${msg.id} cannot be imported without a settled outcome`,
        )
      }
      if (partIdMap.has(req.outcome.id)) invalidRollout(`Duplicate outcome ${req.outcome.id}`)
      partIdMap.set(req.outcome.id, toolOutcomePartIdentity(partIdMap.get(req.id)!))
    }
  }

  function copiedUser(id: string) {
    if (!users.has(id)) invalidRollout(`Missing user Message ${id}`)
    return msgIdMap.get(id)!
  }
  function copiedMessage(id: string) {
    return msgIdMap.get(id) ?? invalidRollout(`Missing Message ${id}`)
  }

  function copiedAssistant(id: string) {
    if (users.has(id)) invalidRollout(`Expected assistant Message ${id}`)
    return copiedMessage(id)
  }
  function rebindUser(source: Message.User, id: string): Message.User {
    const { orderKey: _orderKey, pendingDelivery: _pendingDelivery, ...rest } = source
    const user = { ...rest, id, sessionID: targetSessionID }
    if (user.extra) {
      const { controlRequest: _controlRequest, ...history } = user.extra
      if (Object.keys(history).length) user.extra = history
      else delete user.extra
    }
    if (source.copySources) return user
    const extra = user.extra
    const enforcement = extra?.structured_output_enforcement
    const hook = extra?.stop_hook
    if (source.author === "orchestrator" && enforcement) {
      user.extra = { ...extra, structured_output_enforcement: {
        ...enforcement,
        origin_user_message_id: copiedUser(enforcement.origin_user_message_id),
        previous_assistant_id: copiedAssistant(enforcement.previous_assistant_id),
      } }
    } else if (source.author === "hook" && hook) {
      user.extra = { ...extra, stop_hook: {
        ...hook,
        origin_user_message_id: copiedUser(hook.origin_user_message_id),
        blocked_message_id: copiedAssistant(hook.blocked_message_id),
      } }
    }
    return user
  }

  const prepared = new Map(messages.map((msg) => {
    const source = { ...msg.data, id: msg.id, sessionID: sourceSessionID } as Message.Info
    const id = msgIdMap.get(msg.id)!
    const info = source.role === "assistant"
      ? AssistantDiagnostics.rebind(source, {
          sessionID: targetSessionID,
          messageID: id,
          parentID: copiedUser(source.parentID),
          acceptedInputMessageIDs: source.acceptedInputMessageIDs?.map(copiedUser),
        })
      : rebindUser(source, id)
    const tools = new Map(msg.tool_requests.map((req) => [req.id, req]))
    if (source.copySources) {
      const local = new Set([...tools.keys(), ...msg.parts.map((part) => part.id)])
      info.copySources = source.copySources.map((entry) => {
        if ("field" in entry) return entry
        if (!local.has(entry.partID)) invalidRollout(`Copied Part ${entry.partID} is outside Message ${msg.id}`)
        return { ...entry, partID: partIdMap.get(entry.partID)! }
      })
    } else if (info.role === "assistant") {
      // Imported rollout assistant messages are historical evidence from their source bundle,
      // never unfinished local executions owned by the target session (session.sql.ts:localAssistantSql).
      info.copySources = []
    }
    const artifacts = prepareInteractiveArtifactCopies(msg.parts.flatMap(({ data }) =>
      data.type === "interactive-artifact" ? [data.artifactID] : [],
    ))
    const checkpoint = info.role === "assistant" && info.time.completed !== undefined &&
      CompactionHandoff.isValidSummaryMessage(info) && msg.parts.some(part => part.data.type === "compaction")
    const parts = msg.parts.map((part) => {
      const { orderKey: _partOrderKey, ...data } = part.data as typeof part.data & { orderKey?: string }
      if (checkpoint && data.type === "text") bindImportedAttachmentLocators(data, partIdMap)
      if (data.type === "text" && data.metadata) data.metadata = copiedMcpAppMetadata(data.metadata, artifacts)
      if (data.type === "interactive-artifact") data.artifactID = artifacts.get(data.artifactID)!
      if (data.type === "file") data.url = resources.urls.get(data.url)!
      if (data.type === "source-file" && data.origin === "attachment") {
        const local = fileSource({ ...data, path: resources.sourcePaths.get(data.path)! })
        data.path = local.path
        data.sourceId = local.sourceId
      }
      if ("toolPartID" in data && data.toolPartID) {
        if (tools.get(data.toolPartID)?.outcome?.data.outcome !== "completed") {
          invalidRollout(`Missing completed Tool ${data.toolPartID} on Message ${msg.id}`)
        }
        data.toolPartID = partIdMap.get(data.toolPartID)!
      }
      if (data.type === "compaction") {
        if (data.anchor_id) data.anchor_id = copiedMessage(data.anchor_id)
        if (data.tail_start_id) data.tail_start_id = copiedMessage(data.tail_start_id)
      }
      return { ...part, id: partIdMap.get(part.id)!, data }
    })
    const requests = msg.tool_requests.map((req) => {
      const request = { ...req, id: partIdMap.get(req.id)! }
      const rebind = <T extends Record<string, unknown> | null | undefined>(metadata: T) =>
        copiedMcpAppMetadata(rebindRolloutMetadata(req.data.tool, metadata, resources.urls), artifacts)
      if (req.data.metadata) request.data = { ...req.data, metadata: copiedMcpAppMetadata(req.data.metadata, artifacts) }
      if (req.progress) request.progress = req.progress.map(row => ({ ...row, metadata: rebind(row.metadata) }))
      if (req.outcome) {
        let data = req.outcome.data
        if (data.metadata) data = { ...data, metadata: rebind(data.metadata) }
        if (data.outcome === "completed") {
          if (data.output === undefined) invalidRollout("Missing completed tool output")
          const bindings = copiedToolResultBindings(req.data.tool, data, info, msgIdMap, resources.urls, artifacts)
          data = {
            ...data,
            ...bindings,
            ...rebindRolloutOutput({ output: bindings.output ?? data.output, metadata: bindings.metadata }, outputPaths, req.data.tool),
          }
        }
        request.outcome = { ...req.outcome, id: partIdMap.get(req.outcome.id)!, data }
      }
      return request
    })
    return [msg.id, { msg, source, info, parts, requests, artifacts }] as const
  }))

  // Materialize only owners referenced by a checkpoint. Both views use
  // the persisted outcome projection, including visible session notices.
  const views = new Map<string, { source: Message.WithParts; target: Message.WithParts }>()
  function copyCoverage(entry: CompactionCoverage.Entry) {
    let pair = views.get(entry.messageID)
    if (!pair) {
      const owner = prepared.get(entry.messageID)
      if (!owner) {
        throw new CompactionCoverage.IntegrityError({
          message: "Covered assistant Message is missing",
          messageID: entry.messageID,
        })
      }
      pair = {
        source: rolloutEvidence(owner.source, owner.msg.parts, owner.msg.tool_requests),
        target: rolloutEvidence(owner.info, owner.parts, owner.requests),
      }
      views.set(entry.messageID, pair)
    }
    return CompactionCoverage.copy(entry, pair.source, pair.target, partIdMap)
  }

  const rows = [...prepared.values()]
  for (const { parts } of rows) {
    for (const { data } of parts) {
      if (data.type === "compaction" && data.covered_parts) {
        data.covered_parts = data.covered_parts.map(copyCoverage)
      }
    }
  }
  // User rows must exist before their assistants reference them.
  const ordered = [...rows.filter(({ info }) => info.role === "user"), ...rows.filter(({ info }) => info.role === "assistant")]
  return { msgIdMap, partIdMap, ordered, resources }
}

export function insertRolloutMessages(db: Database.TxOrDb, prepared: ReturnType<typeof prepareRolloutMessages>) {
  const targetSessions = new Map<string, { kind: typeof SessionTable.$inferSelect.kind; parent_id: string | null }>()
  for (const { info } of prepared.ordered) {
    let target = targetSessions.get(info.sessionID)
    if (!target) {
      const row = db
        .select({ kind: SessionTable.kind, parent_id: SessionTable.parent_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, info.sessionID))
        .get()
      if (!row) throw new NotFoundError({ message: `Session not found: ${info.sessionID}` })
      target = row
      targetSessions.set(info.sessionID, target)
    }
    const violation = validateSessionMessageRole({
      sessionID: info.sessionID,
      kind: target.kind,
      parentID: target.parent_id ?? undefined,
      role: info.role,
      author: info.author,
    })
    if (violation) invalidRollout(violation)
  }
  for (const { msg, info, parts, requests, artifacts } of prepared.ordered) {
    const { id, sessionID, orderKey: _orderKey, ...data } = info
    let initial: typeof MessageTable.$inferInsert["data"] = data
    if (data.role === "assistant" && data.time.completed !== undefined) {
      const {
        finish: _finish,
        error: _error,
        failureOccurrence: _failure,
        convergenceFailure: _convergence,
        observationFailures: _observations,
        time: { completed: _completed, ...time },
        ...draft
      } = data
      initial = { ...draft, time }
    }
    db.insert(MessageTable)
      .values({ id, session_id: sessionID, time_created: msg.time_created, time_updated: msg.time_updated, data: initial })
      .run()

    for (const [original, artifactID] of artifacts) {
      db.insert(InteractiveArtifactTable)
        .values({ ...prepared.resources.artifacts.get(original)!, id: artifactID, message_id: id })
        .run()
    }
    for (const { outcome, progress, ...request } of requests) {
      db.insert(ToolPartRequestTable).values({ ...request, message_id: id }).run()
      if (progress) insertCopiedProgress(db, request.id, progress)
      if (outcome) db.insert(ToolPartOutcomeTable).values({ ...outcome, request_part_id: request.id }).run()
    }
    for (const part of parts) {
      db.insert(PartTable).values({ ...part, message_id: id }).run()
      syncPartInTransaction(db, {
        partID: part.id,
        messageID: id,
        sessionID,
        messageData: data,
        partData: part.data,
        isNewPart: true,
      })
    }
    if (artifacts.size) {
      settleMcpAppsInTransaction(db, { sessionID, messageID: id }, {
        reason: "Rollout restored without a live MCP App tool execution",
      })
    }
    if (initial !== data) {
      db.update(MessageTable)
        .set({ data, time_updated: msg.time_updated })
        .where(eq(MessageTable.id, id))
        .run()
    }
    syncMessageInTransaction(db, id)
  }
  if (prepared.ordered.length > 0) {
    const targetSessionID = prepared.ordered[0]!.info.sessionID
    const existingSession = db
      .select({ metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(eq(SessionTable.id, targetSessionID))
      .get()
    const priorIDs = Array.isArray(existingSession?.metadata?.rolloutImportedMessageIDs)
      ? existingSession.metadata.rolloutImportedMessageIDs.filter((id): id is string => typeof id === "string")
      : []
    const rolloutImportedMessageIDs = [...new Set([...priorIDs, ...prepared.ordered.map(({ info }) => info.id)])]
    db.update(SessionTable)
      .set({
        metadata: {
          ...(existingSession?.metadata ?? {}),
          rolloutImportedMessageIDs,
        },
      })
      .where(eq(SessionTable.id, targetSessionID))
      .run()
    const chronological = [...prepared.ordered].sort(
      (left, right) => left.msg.time_created - right.msg.time_created || compareCanonicalStrings(left.info.id, right.info.id),
    )
    const historical = TodoStore.extractHistoricalTodos(
      chronological.map(({ info, parts, requests }) => rolloutEvidence(info, parts, requests)),
    )
    if (historical.found) {
      const revision = chronological.reduce((max, entry) => Math.max(max, entry.msg.time_updated), Date.now())
      TodoStore.persistProjectionInTransaction(db, {
        sessionID: targetSessionID,
        revision,
        todos: historical.todos,
      })
    }
  }
}

export async function prepareRolloutImport(targetSessionID: string, lines: SessionEventRolloutLine[]) {
  const { messages, version, resources, outputs } = parseRolloutHydrationMessages(lines)
  const sourceSessionID = lines[0]!.session_id
  const projectID = Database.use((db) => emptyRolloutProject(db, targetSessionID))
  // Version 1 omitted resource bodies. Upgrade only from the destination project's own facts.
  const bundle = resources ?? await packRolloutResources(
    projectID, messages, Database.transaction((db) => readRolloutArtifacts(db, sourceSessionID, projectID, messages)), true,
  )
  const assets = await prepareRolloutResources(projectID, messages, bundle, version)
  const originals = outputs ?? await packRolloutOutputs(projectID, sourceSessionID, messages, () =>
    Database.transaction(db => {
      const source = db.select({ projectID: SessionTable.project_id }).from(SessionTable)
        .where(eq(SessionTable.id, sourceSessionID)).get()
      if (source?.projectID !== projectID) invalidRollout("Missing project source for legacy tool output")
      return buildRolloutHydrationMessages(db, sourceSessionID)
    }),
  )
  const files = await prepareRolloutOutputs(projectID, targetSessionID, messages, originals)
  const prepared = prepareRolloutMessages(sourceSessionID, targetSessionID, messages, assets, files.paths)
  await files.publish()
  return { ...prepared, projectID, commitAttachments: assets.commitAttachments }
}
