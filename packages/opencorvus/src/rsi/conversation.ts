import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { Database, eq, sql } from "@/storage/db"
import { Log } from "@/util/log"
import { RsiBudgetLedger } from "./budget-ledger"
import type { DecisionObserver } from "./decision-stream"
import { deployment } from "./operator-policy"
import { projectRsiOperation } from "./operation-view"
import {
  RsiConversationMessageTable as Messages,
  RsiGenomeGenerationTable as Generations,
  RsiOperationTable as Operations,
} from "./rsi.sql"
import {
  RsiDomainError,
  RsiTierSchema,
  rsiScopeKey,
  type RsiConversationMessage as Message,
  type RsiConversationSnapshot,
  type RsiConversationStreamEvent as Event,
  type RsiConversationSummary as Summary,
  type RsiMutation,
  type RsiScope,
} from "./types"

const log = Log.create({ service: "rsi.conversation" })
const secretKey =
  /secret|password|api_?key|authorization|credential|access_?token|refresh_?token|auth_?token|id_?token|bearer|^token$/i

function clean(text: string) {
  return sanitizeMemoryText(text)
}

function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[truncated]"
  if (value instanceof Error) return clean(value.message)
  if (typeof value === "string") return clean(value)
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1))
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, secretKey.test(key) ? "[redacted]" : sanitize(item, depth + 1)]),
    )
  }
  return typeof value === "number" || typeof value === "boolean" ? value : null
}

type Metadata = Record<string, unknown>
type RecordInput = Pick<
  Message,
  "correlationID" | "operationID" | "scopeKey" | "role" | "participant" | "kind" | "status"
> &
  Partial<Pick<Message, "content" | "reasoning" | "metadata">>
type Listener = (event: Event) => void
type BufferState = { message: Message; timer?: ReturnType<typeof setTimeout> }
const buffers = new Map<string, BufferState>()
const listeners = new Map<string, Set<Listener>>()

function fromRow(row: typeof Messages.$inferSelect): Message {
  return {
    seq: row.seq,
    id: row.id,
    correlationID: row.correlation_id,
    operationID: row.operation_id,
    scopeKey: row.scope_key,
    role: row.role,
    participant: row.participant,
    kind: row.kind,
    status: row.status,
    content: row.content,
    reasoning: row.reasoning,
    metadata: row.metadata ?? {},
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

function emit(correlationID: string, event: Event) {
  const subscribers = listeners.get(correlationID)
  if (!subscribers) return
  for (const listener of subscribers) {
    try {
      listener(event)
    } catch {
      log.warn("Conversation listener failed", { correlationID })
    }
  }
}

function emitUpsert(message: Message) {
  emit(message.correlationID, { type: "message.upsert", message })
}

function retire(id: string) {
  clearTimeout(buffers.get(id)?.timer)
  buffers.delete(id)
}

function scheduleFlush(buffer: BufferState) {
  if (buffer.timer) return
  buffer.timer = setTimeout(() => {
    buffer.timer = undefined
    const { id, content, reasoning, timeUpdated } = buffer.message
    try {
      const result = Database.runOutsideContext(() =>
        Database.use((db) =>
          db
            .update(Messages)
            .set({ content, reasoning, time_updated: timeUpdated })
            .where(sql`id=${id} AND status='streaming'`)
            .returning({ id: Messages.id })
            .get(),
        ),
      )
      if (!result) retire(id)
    } catch {
      // The full buffer is retained for the next write and synchronous settlement.
      log.warn("Conversation checkpoint failed", { id })
    }
  }, 250)
  buffer.timer.unref?.()
}

// Guard every write against a terminal update by another gateway. Retire local
// state only on commit so a rolled-back publication keeps its live buffer.
function settle(
  db: Database.TxOrDb,
  row: typeof Messages.$inferSelect,
  status: "completed" | "error",
  metadata?: Metadata,
) {
  const buffer = buffers.get(row.id)?.message
  const updated = db
    .update(Messages)
    .set({
      status,
      content: buffer?.content ?? row.content,
      reasoning: buffer?.reasoning ?? row.reasoning,
      metadata: { ...row.metadata, ...(sanitize(metadata ?? {}) as Metadata) },
      time_updated: Date.now(),
    })
    .where(sql`id=${row.id} AND status='streaming'`)
    .returning()
    .get()
  Database.effect(() => {
    retire(row.id)
    if (updated) emitUpsert(fromRow(updated))
  })
}

function finishMessage(id: string, status: "completed" | "error", metadata?: Metadata) {
  Database.immediateTransaction((db) => {
    const row = db.select().from(Messages).where(eq(Messages.id, id)).get()
    if (!row) throw new RsiDomainError("operation_not_found")
    settle(db, row, status, metadata)
  })
}

export namespace RsiConversation {
  export type Context = Pick<Message, "correlationID" | "operationID" | "scopeKey"> & {
    research?: { arm: "base" | "candidate"; generation: number; purpose: "critic_regression" | "successor" | "review" }
  }

  export function subscribe(correlationID: string, listener: Listener) {
    const group = listeners.get(correlationID) ?? new Set<Listener>()
    listeners.set(correlationID, group)
    group.add(listener)
    return () => {
      group.delete(listener)
      if (!group.size && listeners.get(correlationID) === group) listeners.delete(correlationID)
    }
  }

  export function notifyStateInTransaction(_db: Database.TxOrDb, correlationID: string) {
    Database.effect(() => {
      if (listeners.has(correlationID)) emit(correlationID, { type: "state.updated", snapshot: get(correlationID) })
    })
  }

  export function hasMessages(db: Database.TxOrDb, correlationID: string) {
    return Boolean(db.get(sql`SELECT 1 FROM rsi_conversation_message WHERE correlation_id=${correlationID} LIMIT 1`))
  }

  export function recordInTransaction(db: Database.TxOrDb, input: RecordInput) {
    const now = Date.now()
    const message = fromRow(
      db
        .insert(Messages)
        .values({
          id: crypto.randomUUID(),
          correlation_id: input.correlationID,
          operation_id: input.operationID,
          scope_key: input.scopeKey,
          role: input.role,
          participant: input.participant,
          kind: input.kind,
          status: input.status,
          content: clean(input.content ?? ""),
          reasoning: clean(input.reasoning ?? ""),
          metadata: sanitize(input.metadata ?? {}) as Metadata,
          time_created: now,
          time_updated: now,
        })
        .returning()
        .get(),
    )
    Database.effect(() => emitUpsert(message))
    return message
  }

  export function startStream(input: Omit<RecordInput, "status" | "content" | "reasoning">) {
    const buffer: BufferState = Database.immediateTransaction((db) => {
      // Publish the buffer before the upsert so even a synchronous listener
      // that cancels on first sight can retire it during settlement.
      Database.effect(() => buffers.set(state.message.id, state))
      const state = { message: recordInTransaction(db, { ...input, status: "streaming" }) }
      return state
    })
    const { id, correlationID } = buffer.message
    // Incrementally sanitize with a bounded overlap tail so long streams stay O(L)
    // while still redacting credentials and PEM private keys split across deltas.
    const UNCLOSED_PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?![\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----)[\s\S]*$/i
    const STREAM_TAIL_OVERLAP = 512
    const STREAM_FREEZE_THRESHOLD = 4096
    const streamState = {
      content: { rawTail: "", frozenClean: "" },
      reasoning: { rawTail: "", frozenClean: "" },
    }
    function sanitizeTail(tail: string) {
      return clean(tail.replace(UNCLOSED_PEM, "<redacted>"))
    }
    function append(field: "content" | "reasoning", delta: string) {
      if (!delta || buffers.get(id) !== buffer) return
      const s = streamState[field]
      s.rawTail += delta
      if (s.rawTail.length > STREAM_FREEZE_THRESHOLD && !UNCLOSED_PEM.test(s.rawTail)) {
        const searchEnd = s.rawTail.length - STREAM_TAIL_OVERLAP
        const cut = s.rawTail.lastIndexOf("\n", searchEnd)
        if (cut > 0) {
          const head = s.rawTail.slice(0, cut + 1)
          // Avoid splitting across an open inline data URI that spans lines without whitespace
          if (!/data:[^\s]{0,64}$/i.test(head)) {
            s.frozenClean += clean(head)
            s.rawTail = s.rawTail.slice(cut + 1)
          }
        }
      }
      const next = s.frozenClean + sanitizeTail(s.rawTail)
      const prev = buffer.message[field]
      if (next === prev) return
      const timeUpdated = Date.now()
      buffer.message = { ...buffer.message, [field]: next, timeUpdated }
      scheduleFlush(buffer)
      if (next.startsWith(prev)) {
        emit(correlationID, {
          type: "message.delta",
          id,
          correlationID,
          field,
          delta: next.slice(prev.length),
          timeUpdated,
        })
      } else {
        emitUpsert(buffer.message)
      }
    }
    return {
      id,
      appendText: (delta: string) => append("content", delta),
      appendReasoning: (delta: string) => append("reasoning", delta),
      complete(options?: { metadata?: Metadata }) {
        if (buffers.has(id)) finishMessage(id, "completed", options?.metadata)
      },
      fail(error: unknown, options?: { metadata?: Metadata }) {
        if (buffers.has(id)) finishMessage(id, "error", { ...options?.metadata, error })
      },
    }
  }

  export function recordToolCall(input: Context & { toolCallID: string; toolName: string; input: unknown }) {
    const { toolCallID, toolName, input: args, ...context } = input
    return Database.immediateTransaction((db) =>
      recordInTransaction(db, {
        ...context,
        role: "tool",
        participant: "tool",
        kind: "tool_call",
        status: "streaming",
        metadata: { ...context.research, toolCallID, toolName, input: args },
      }),
    )
  }

  export function completeToolCall(input: {
    id: string
    status: "completed" | "error"
    output?: unknown
    error?: unknown
  }) {
    const { id, status, ...metadata } = input
    finishMessage(id, status, metadata)
  }

  export function settleStreamingInTransaction(
    db: Database.TxOrDb,
    operationID: string,
    status: "completed" | "error",
    correlationID?: string,
  ) {
    const scope = correlationID ? sql`AND correlation_id=${correlationID}` : sql.empty()
    const rows = db
      .select()
      .from(Messages)
      .where(sql`operation_id=${operationID} AND status='streaming' ${scope}`)
      .orderBy(Messages.seq)
      .all()
    for (const row of rows) settle(db, row, status)
  }

  // One assistant turn per actual model step. Tools keep their own identities
  // even when multiple inspections from the same step complete out of order.
  export async function observeDecision<T>(
    context: Context,
    participant: "curator" | "proposer" | "crystallizer" | "critic",
    model: { providerID: string; id: string },
    collect: (observer: DecisionObserver) => Promise<T>,
  ): Promise<T> {
    const begin = () =>
      startStream({
        ...context,
        role: "assistant",
        participant,
        kind: "assistant_turn",
        metadata: { ...context.research, modelProviderID: model.providerID, modelID: model.id },
      })
    let turn = begin()
    const calls = new Map<string, string>()
    function result(chunk: Record<string, unknown>, status: "completed" | "error") {
      if (typeof chunk.toolCallId !== "string" || chunk.preliminary === true) return
      const id = calls.get(chunk.toolCallId)
      if (!id) return
      completeToolCall({ id, status, ...(status === "error" ? { error: chunk.error } : { output: chunk.output }) })
      calls.delete(chunk.toolCallId)
    }
    try {
      const parsed = await collect({
        onTextDelta: (delta) => turn.appendText(delta),
        onReasoningDelta: (delta) => turn.appendReasoning(delta),
        onStepStart(step) {
          if (step === 1) return
          turn.complete()
          turn = begin()
        },
        onToolCall(chunk) {
          if (typeof chunk.toolCallId !== "string" || typeof chunk.toolName !== "string") return
          const { id } = recordToolCall({
            ...context,
            toolCallID: chunk.toolCallId,
            toolName: chunk.toolName,
            input: chunk.input,
          })
          calls.set(chunk.toolCallId, id)
        },
        onToolResult: (chunk) => result(chunk, "completed"),
        onToolError: (chunk) => result(chunk, "error"),
      })
      turn.complete({ metadata: { structuredDecision: parsed } })
      return parsed
    } catch (error) {
      turn.fail(error)
      throw error
    }
  }

  type Activity = {
    correlationID: string
    scopeKey: string
    createdAt: number
    updatedAt: number
    messageCount: number
  }

  function activity(db: Database.TxOrDb, filter: { correlationID?: string; key?: string; limit: number }) {
    const where =
      filter.correlationID !== undefined
        ? sql`WHERE correlation_id=${filter.correlationID}`
        : filter.key
          ? sql`WHERE scope_key=${filter.key}`
          : sql.empty()
    // Include active buffers even if a checkpoint hasn't reached disk yet.
    const live = [...buffers.values()].map(({ message }) => [message.id, message.timeUpdated])
    return db.all<Activity>(sql`WITH live AS (
      SELECT json_extract(value,'$[0]') id,json_extract(value,'$[1]') updated FROM json_each(${JSON.stringify(live)})
    )
    SELECT correlation_id correlationID,scope_key scopeKey,min(time_created) createdAt,
      max(max(time_updated),coalesce(max(live.updated),0),
        coalesce((SELECT max(updated_ms) FROM rsi_operation o WHERE o.correlation_id=m.correlation_id),0)) updatedAt,
      count(*) messageCount
    FROM rsi_conversation_message m LEFT JOIN live USING(id) ${where}
    GROUP BY correlation_id ORDER BY updatedAt DESC,max(seq) DESC LIMIT ${filter.limit}`)
  }

  function describe(db: Database.TxOrDb, correlationID: string, activity?: Activity) {
    const chain = db
      .select()
      .from(Operations)
      .where(eq(Operations.correlation_id, correlationID))
      .orderBy(sql`rowid`)
      .all()
    const first = chain[0]
    if (!first && !activity) throw new RsiDomainError("operation_not_found")
    const scopeKey = first?.scope_key ?? activity!.scopeKey
    const active = chain.findLast((op) => ["queued", "running", "cancelling", "reconciling"].includes(op.state))
    const staged = chain.find((op) => op.state === "staged")
    const activated = chain.findLast((op) => op.state === "activated")
    const latest = chain.at(-1)
    const current = active ?? staged ?? latest
    const ref = deployment(db, scopeKey)
    const activationID = activated?.id ?? null
    const prior =
      ref && ref.activationID === activationID
        ? db.get<{ priorID: string | null; commitSha: string | null }>(sql`
          SELECT a.prior_id priorID,p.commit_sha commitSha FROM rsi_activation a
          LEFT JOIN rsi_activation p ON p.scope_key=a.scope_key AND p.id=a.prior_id
          WHERE a.scope_key=${scopeKey} AND a.id=${activationID}`)
        : undefined
    const rollbackTarget =
      ref && prior && (prior.priorID !== null || ref.commitSha !== "factory")
        ? {
            activationID: ref.activationID,
            targetActivationID: prior.priorID ?? "factory",
            targetCommitSha: prior.commitSha ?? "factory",
            currentCommitSha: ref.commitSha,
            deployment: ref,
          }
        : null
    const commitSha = staged?.commit_sha ?? chain.findLast((op) => op.commit_sha)?.commit_sha ?? null
    const generation = commitSha
      ? db
          .select()
          .from(Generations)
          .where(sql`scope_key=${scopeKey} AND commit_sha=${commitSha}`)
          .get()
      : undefined
    const baseCommitSha = (first?.request as (RsiMutation & Record<string, unknown>) | undefined)?.expected?.commitSha ?? null
    const audit = generation
      ? undefined
      : db.get<{ title: string; summary: string }>(sql`
      SELECT a.title,a.summary FROM rsi_event e JOIN rsi_audit_log a ON e.audit_id=a.id
      WHERE e.op_id=${current?.id ?? null} ORDER BY e.seq DESC LIMIT 1`)
    const reasonCode = String(current?.result?.reasonCode ?? current?.phase ?? "")
    function status(): Summary["status"] {
      if (active || !latest) return "running"
      if (staged) return "staged"
      if (activated) return "activated"
      if (latest.state === "failed" || latest.state === "conflict") return "failed"
      if (latest.state === "rejected" || latest.state === "superseded") return "rejected"
      return latest.state === "cancelled" ? "cancelled" : "noop"
    }
    const summary: Summary = {
      correlationID,
      scope: scopeKey === "global" ? "global" : "project",
      scopeKey,
      projectID: scopeKey === "global" ? null : scopeKey.slice("project:".length),
      status: status(),
      automatic: first?.request.automatic === true,
      title: clean(generation?.title ?? audit?.title ?? String(first?.request.mode ?? first?.kind ?? "")),
      summary: clean(generation?.version_notes ?? audit?.summary ?? reasonCode),
      reasonCode,
      commitSha,
      baseCommitSha,
      activationID,
      canRollback: rollbackTarget !== null,
      stagedOperationID: staged?.id ?? null,
      messageCount: activity?.messageCount ?? 0,
      costMicro: chain.reduce((cost, op) => cost + RsiBudgetLedger.totals(db, { operationID: op.id }).cost, 0),
      createdAt: first?.created_ms ?? activity!.createdAt,
      updatedAt: Math.max(activity?.updatedAt ?? 0, ...chain.map((op) => op.updated_ms)),
    }
    const stagedOperation =
      staged && generation && ref
        ? {
            operationID: staged.id,
            candidateCommit: generation.commit_sha,
            baseCommitSha: baseCommitSha ?? ref.commitSha,
            title: summary.title,
            versionNotes: summary.summary,
            tier: RsiTierSchema.parse(generation.tier),
            changedAssets: generation.changed_assets,
            deployment: ref,
          }
        : null
    return { summary, stagedOperation, rollbackTarget, activeOperationID: active?.id ?? null, latest }
  }

  export function list(input: { scope?: RsiScope; projectID?: string | null; limit?: number } = {}) {
    if (input.scope === "global" && input.projectID != null) throw new RsiDomainError("invalid_request")
    if ((input.scope === "project" || input.projectID != null) && !input.projectID?.trim())
      throw new RsiDomainError("project_identity_required")
    const key = input.projectID ? rsiScopeKey("project", input.projectID) : input.scope
    return Database.transaction((db) => ({
      conversations: activity(db, { key, limit: input.limit ?? 20 }).map(
        (item) => describe(db, item.correlationID, item).summary,
      ),
    }))
  }

  export function assertExists(correlationID: string) {
    Database.use((db) => {
      if (
        !hasMessages(db, correlationID) &&
        !db.get(sql`SELECT 1 FROM rsi_operation WHERE correlation_id=${correlationID} LIMIT 1`)
      )
        throw new RsiDomainError("operation_not_found")
    })
  }

  export function pollCommittedUpdates(
    correlationID: string,
    cursor: { maxSeq: number; maxMessageUpdatedAt: number; lastOpUpdatedAt: number },
  ):
    | {
        messages: Message[]
        snapshot?: RsiConversationSnapshot
        maxSeq: number
        maxMessageUpdatedAt: number
        lastOpUpdatedAt: number
      }
    | undefined {
    return Database.transaction((db) => {
      const probe = db.get<{ maxSeq: number; maxMessageUpdatedAt: number; lastOpUpdatedAt: number }>(sql`
        SELECT
          coalesce((SELECT max(seq) FROM rsi_conversation_message WHERE correlation_id=${correlationID}), 0) maxSeq,
          coalesce((SELECT max(time_updated) FROM rsi_conversation_message WHERE correlation_id=${correlationID}), 0) maxMessageUpdatedAt,
          coalesce((SELECT max(updated_ms) FROM rsi_operation WHERE correlation_id=${correlationID}), 0) lastOpUpdatedAt`)!
      if (
        probe.maxSeq <= cursor.maxSeq &&
        probe.maxMessageUpdatedAt <= cursor.maxMessageUpdatedAt &&
        probe.lastOpUpdatedAt <= cursor.lastOpUpdatedAt
      )
        return undefined
      const messages = db
        .select()
        .from(Messages)
        .where(
          sql`correlation_id=${correlationID} AND (seq>${cursor.maxSeq} OR time_updated>${cursor.maxMessageUpdatedAt})`,
        )
        .orderBy(Messages.seq)
        .all()
        .map((row) => (row.status === "streaming" ? (buffers.get(row.id)?.message ?? fromRow(row)) : fromRow(row)))
      const stateChanged = probe.lastOpUpdatedAt > cursor.lastOpUpdatedAt
      let snapshot: RsiConversationSnapshot | undefined
      if (stateChanged) {
        const [stats] = activity(db, { correlationID, limit: 1 })
        const { summary, latest, ...state } = describe(db, correlationID, stats)
        const allMessages = db
          .select()
          .from(Messages)
          .where(eq(Messages.correlation_id, correlationID))
          .orderBy(Messages.seq)
          .all()
          .map((row) => (row.status === "streaming" ? (buffers.get(row.id)?.message ?? fromRow(row)) : fromRow(row)))
        snapshot = {
          ...summary,
          ...state,
          latestOperation: latest ? projectRsiOperation(db, latest) : null,
          messages: allMessages,
        }
      }
      return {
        messages,
        snapshot,
        maxSeq: Math.max(cursor.maxSeq, probe.maxSeq),
        maxMessageUpdatedAt: Math.max(cursor.maxMessageUpdatedAt, probe.maxMessageUpdatedAt),
        lastOpUpdatedAt: Math.max(cursor.lastOpUpdatedAt, probe.lastOpUpdatedAt),
      }
    })
  }

  export function get(correlationID: string): RsiConversationSnapshot {
    return Database.transaction((db) => {
      const [stats] = activity(db, { correlationID, limit: 1 })
      const { summary, latest, ...state } = describe(db, correlationID, stats)
      const messages = db
        .select()
        .from(Messages)
        .where(eq(Messages.correlation_id, correlationID))
        .orderBy(Messages.seq)
        .all()
        .map((row) => (row.status === "streaming" ? (buffers.get(row.id)?.message ?? fromRow(row)) : fromRow(row)))
      return {
        ...summary,
        ...state,
        latestOperation: latest ? projectRsiOperation(db, latest) : null,
        messages,
      }
    })
  }
}
