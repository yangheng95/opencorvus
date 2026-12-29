import { alias } from "drizzle-orm/sqlite-core"
import { CapabilityRules } from "@/capability/rules"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Session } from "@/session"
import { assistantAcceptsInputSql, completedReplyPredicateSql } from "@/session/completed-reply"
import { Message } from "@/session/message"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { type ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { MessageTable, PartTable, SessionTable, type SessionKind } from "@/session/session.sql"
import { readSessionFailures } from "@/session/terminal-receipt"
import { Database, and, asc, desc, eq, inArray, or, sql } from "@/storage/db"
import { AgentRunError, buildHardErrorFromFinalMessage } from "./run-error"

export interface SubagentStreamError {
  readonly reason: string
  readonly name?: string
}

export interface SubagentSessionTarget {
  readonly id: string
  readonly directory: string
}

export interface SubagentCancellationFallback {
  readonly actor: ExecutionCancellationOrigin["actor"]
  readonly source: ExecutionCancellationOrigin["source"]
  readonly surface: string
  readonly reason: string
  readonly requestID?: string
  readonly taskID?: string
  readonly missionID?: string
  readonly messageID?: string
  readonly toolCallID?: string
  readonly toolPartID?: string
  readonly wakeID?: string
  readonly causationEventID?: string
}

export type SubagentCancelSessionFn = (input: {
  session: SubagentSessionTarget
  origin: ExecutionCancellationOrigin
  cascaded: boolean
}) => void | Promise<void>

export interface SubagentCancelOptions {
  readonly session: SubagentSessionTarget
  readonly origin: ExecutionCancellationOrigin
  /**
   * When true (or when `signalReason` satisfies `isTaskWideCancellationReason`),
   * traverses `Session.promptTreeInProject` in bottom-up order so descendants cancel
   * before their parent. Transient wake aborts must keep `cascade: false` so
   * detached workers stay isolated.
   */
  readonly cascade?: boolean
  readonly projectID?: string
  readonly cancelSession?: SubagentCancelSessionFn
}

export interface SubagentAbortBridge {
  readonly [Symbol.dispose]: () => void
  dispose(): void
  trigger(): Promise<void>
}

export interface SubagentPromptReceiptAuthority {
  messageOwner(sessionID: string, messageID: string): AbortSignal | undefined
  hasGeneration(sessionID: string): boolean
}

export interface SubagentTurnOutcome {
  readonly session: Session.Info
  readonly finalMessage: Message.WithParts
  readonly finalMessageID: string
  readonly inputMessageID: string
  readonly handoff: string
  readonly hookFeedback?: readonly string[]
  readonly streamErrors: readonly SubagentStreamError[]
}

export interface TurnReceipt {
  time: Message.Assistant["time"]
  finalMessageID?: string
  cancellationReason?: string
  promptGeneration?: string
}

export interface SubagentRunHandle extends Pick<SubagentTurnExecutionInput, "agent" | "model"> {
  readonly session: Session.Info
  readonly inputMessageID: string
  readonly finalMessageID?: string
  readonly cancellationReason?: string
  readonly promptGeneration?: string
  readonly time: Readonly<Message.Assistant["time"]>
  readonly signal: AbortSignal
  readonly completion: Promise<SubagentTurnOutcome>
  cancel(fallback?: Partial<SubagentCancellationFallback>): Promise<void>
}

export interface SubagentTurnExecutionInput {
  readonly agent: string
  readonly author?: string
  readonly model: { readonly providerID: string; readonly modelID: string }
  readonly promptText: string
  readonly tools?: Readonly<Record<string, boolean>>
  readonly permission?: CapabilityRules.Ruleset
  readonly signal?: AbortSignal
  readonly fallbackCancellation: SubagentCancellationFallback
  readonly onSessionStarted?: (session: Session.Info) => void
  readonly withExecutionContext?: <T>(fn: () => Promise<T>) => Promise<T>
}

export interface SubagentSpawnInput extends SubagentTurnExecutionInput {
  readonly kind?: SessionKind
  readonly parentID?: string
  readonly directory: string
  readonly title: string
  readonly metadata?: Record<string, unknown>
}

export interface SubagentResumeInput extends SubagentTurnExecutionInput {
  readonly sessionID: string
  readonly delegation?: Parameters<typeof Session.setPermission>[0]["delegation"]
}

export interface SubagentForkInput extends SubagentTurnExecutionInput {
  readonly sourceSessionID: string
  readonly directory?: string
  readonly messageID?: string
  readonly throughMessageID?: string
  readonly purpose?: "fork" | "side-chat" | "subagent"
  readonly title?: string
  readonly metadata?: Record<string, unknown>
}

export type ManagedSubagentRunStatus = "running" | "completed" | "error" | "aborted"

export interface ManagedSubagentRunSnapshot {
  readonly sessionID: string
  readonly parentSessionID: string
  readonly title: string
  readonly agent: string
  readonly model: { readonly providerID: string; readonly modelID: string }
  readonly readOnly: boolean
  readonly forked: boolean
  readonly status: ManagedSubagentRunStatus
  readonly startedAt: number
  readonly endedAt?: number
  readonly finalMessageID?: string
  readonly handoff?: string
  readonly hookFeedback?: readonly string[]
  readonly error?: string
}

export interface ManagedSubagentEntry {
  readonly sessionID: string
  readonly parentSessionID: string
  status: ManagedSubagentRunStatus
  readonly startedAt: number
  endedAt?: number
  finalMessageID?: string
  handoff?: string
  hookFeedback?: readonly string[]
  error?: string
  readonly handle: SubagentRunHandle
  readonly waiters: Set<Pick<PromiseWithResolvers<void>, "resolve" | "reject">>
  consumedByParent: boolean
  onSettled?: (snapshot: ManagedSubagentRunSnapshot, isConsumed: () => boolean) => void | Promise<void>
}

export const MAX_MANAGED_RUNS_PER_PARENT = 32

export function handoffText(chunks: readonly string[]) {
  return chunks.filter((chunk) => chunk.trim().length > 0).join("\n\n")
}

export function emptyHandoffError(kind: SessionKind, agent: string) {
  return new AgentRunError(kind, `${agent} returned an empty text handoff`)
}

export function delegationFlags(delegation?: Record<string, unknown>) {
  return { readOnly: delegation?.readOnly === true, forked: delegation?.forked === true }
}

export function toManagedSnapshot(entry: ManagedSubagentEntry, title: string): ManagedSubagentRunSnapshot {
  return {
    sessionID: entry.sessionID,
    parentSessionID: entry.parentSessionID,
    title,
    agent: entry.handle.agent,
    model: entry.handle.model,
    ...delegationFlags(entry.handle.session.metadata?.delegation),
    status: entry.status,
    startedAt: entry.startedAt,
    ...(entry.endedAt !== undefined ? { endedAt: entry.endedAt } : {}),
    ...(entry.finalMessageID !== undefined ? { finalMessageID: entry.finalMessageID } : {}),
    ...(entry.handoff !== undefined ? { handoff: entry.handoff } : {}),
    ...(entry.hookFeedback?.length ? { hookFeedback: entry.hookFeedback } : {}),
    ...(entry.error !== undefined ? { error: entry.error } : {}),
  }
}

export type RunActivity = Pick<ManagedSubagentRunSnapshot, "sessionID" | "agent" | "startedAt"> & {
  status: "running" | "aborted" | "settled"
}
export type ObservedRun = ManagedSubagentRunSnapshot | RunActivity

function parseDelegationModel(raw: unknown): { providerID: string; modelID: string } | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) return undefined
  return {
    providerID: trimmed.slice(0, slash),
    modelID: trimmed.slice(slash + 1),
  }
}

const delegatedInput = alias(MessageTable, "delegated_input")
const delegatedReply = alias(MessageTable, "delegated_reply")

type RunQuery = {
  includeRunning?: boolean
  waitInputs?: Map<string, string>
  local?: ReadonlyMap<string, ManagedSubagentEntry>
}

/** The list tool pages sessions, with one current run per persisted identity. */
export function readPersistedManagedRuns(
  parentSessionID: string,
  targetSessionIDs: undefined,
  options: RunQuery & { pageOffset: number },
): { total: number; runs: ManagedSubagentRunSnapshot[] }
/** Recover one turn per child and, for full snapshots, its text in the same transaction. */
export function readPersistedManagedRuns(
  parentSessionID: string,
  targetSessionIDs: readonly string[] | undefined,
  options: RunQuery & { activityOnly: true },
): ObservedRun[]
export function readPersistedManagedRuns(
  parentSessionID: string,
  targetSessionIDs?: readonly string[],
  options?: RunQuery,
): ManagedSubagentRunSnapshot[]
export function readPersistedManagedRuns(
  parentSessionID: string,
  targetSessionIDs?: readonly string[],
  options: RunQuery & { activityOnly?: boolean; pageOffset?: number } = {},
): ObservedRun[] | { total: number; runs: ObservedRun[] } {
  if (!options.includeRunning && targetSessionIDs?.length === 0) return []
  const activeProjectID = ProjectInstanceContext.use().project.id
  const scope = and(
    eq(SessionTable.parent_id, parentSessionID),
    // Siblings normally share a project. Prefer the selective parent or child key.
    sql`likely(${eq(SessionTable.project_id, activeProjectID)})`,
    sql`json_extract(${SessionTable.metadata}, '$.delegation.kind') = 'session-local'`,
    sessionNotDeletedSql(SessionTable.id),
  )
  // Check physical ownership outside the read transaction. A standby lease
  // alone is not an active execution, and an unfinished step can outlive its process.
  const candidates = Database.use((db) =>
    db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(
        and(
          scope,
          !options.includeRunning && targetSessionIDs ? inArray(SessionTable.id, [...targetSessionIDs]) : undefined,
          SessionPromptOwner.executionCandidate(db, sql`${SessionTable.id}`),
        ),
      )
      .all(),
  )
  const active = new Set<string>()
  const liveReplies = new Map<string, string | undefined>()
  const preparing: string[] = []
  // The latest user row may be queued for a later turn. A wait keeps the
  // input it first observed even after that owner becomes idle or advances.
  const inputs = options.waitInputs ?? new Map<string, string>()
  for (const { id } of candidates) {
    if (options.local?.get(id)?.status === "running") continue
    const execution = SessionPromptOwner.activeExecution(id)
    if (!execution) continue
    const inputID = execution.inputMessageID
    if (execution.assistantMessageID) {
      const owner = execution.authority
      liveReplies.set(execution.assistantMessageID, owner.inbox_closing ? owner.generation : undefined)
    }
    if (inputID && !inputs.has(id)) inputs.set(id, inputID)
    if (!inputs.has(id) || inputs.get(id) === inputID) active.add(id)
    else if (inputID && !execution.assistantMessageID) preparing.push(inputID)
  }
  const selected = targetSessionIDs && [...new Set([...targetSessionIDs, ...active])]
  if (selected?.length === 0) return []
  const paging = options.pageOffset !== undefined
  const live = new Set(active)
  if (paging) {
    for (const [id, entry] of options.local ?? []) {
      if (entry.status === "running") live.add(id)
    }
  }
  const running = live.size ? inArray(SessionTable.id, [...live]) : undefined
  // A queued follow-up is not a new run. An owner or waiter can already
  // identify its exact input before the assistant commits acceptance.
  const delivered = sql`json_extract(m.data, '$.pendingDelivery') IS NOT 1`
  const matchInput = inputs.size
    ? sql`CASE WHEN ${inArray(SessionTable.id, [...inputs.keys()])}
        THEN ${inArray(sql`m.id`, [...inputs.values()])} ELSE ${delivered} END`
    : delivered
  return Database.transaction((db) => {
    // Steering can own the final step. Order the run by the last independent
    // input in that reply's accepted batch, before applying the history limit.
    const startedAt = sql<number>`coalesce(
      CASE WHEN json_extract(${delegatedInput.data}, '$.deliveryLane') = 'next_step' THEN (
        SELECT origin.time_created
        FROM json_each(${delegatedReply.data}, '$.acceptedInputMessageIDs') AS accepted
        CROSS JOIN message AS origin ON origin.id = accepted.value
        WHERE origin.session_id = ${SessionTable.id} AND json_extract(origin.data, '$.role') = 'user'
          AND json_type(origin.data, '$.copySources') IS NULL
          AND json_extract(origin.data, '$.deliveryLane') IS NOT 'next_step'
        ORDER BY accepted.key DESC LIMIT 1
      ) END, ${delegatedInput.time_created}, ${SessionTable.time_created}
    )`
    // Only a physically observed live step can extend the wait for an earlier
    // input. A later independent reply still has to match its own batch.
    const target = { data: sql`m.data`, userMessageID: sql`${delegatedInput.id}` }
    const reply = or(
      liveReplies.size ? and(inArray(sql`m.id`, [...liveReplies.keys()]), assistantAcceptsInputSql(target)) : undefined,
      completedReplyPredicateSql({ ...target, messageID: sql`m.id`, includeFailedReply: true }),
    )
    // Count the same scoped sessions in this snapshot, including on an exhausted page.
    const total = paging
      ? db.select({ count: sql<number>`count(*)` }).from(SessionTable).where(scope).get()!.count
      : undefined
    const observed = db
      .select({
        id: SessionTable.id,
        title: SessionTable.title,
        kind: SessionTable.kind,
        // Keep per-file worktree baselines out of the run list and wait polls.
        delegation: sql`json_extract(${SessionTable.metadata},
          '$.delegation.parentAgent', '$.delegation.model', '$.delegation.readOnly', '$.delegation.forked'
        )`.mapWith((raw: string) => {
          const [parentAgent, model, readOnly, forked]: unknown[] = JSON.parse(raw)
          return { parentAgent, model, readOnly, forked }
        }),
        updatedAt: SessionTable.time_updated,
        startedAt,
        inputID: delegatedInput.id,
        // A reply owns the model and agent once present. Neither the input's
        // extra fields nor the assistant's structured output describe the run.
        input: sql`CASE WHEN ${delegatedReply.id} IS NULL
          THEN json_extract(${delegatedInput.data}, '$.agent', '$.model') END`.mapWith(
          (raw: string): Pick<Message.User, "agent" | "model"> | null => {
            const [agent, model] = JSON.parse(raw)
            return { agent, model }
          },
        ),
        replyID: delegatedReply.id,
        reply: sql`json_extract(${delegatedReply.data},
          '$.role', '$.agent', '$.providerID', '$.modelID', '$.parentID',
          '$.acceptedInputMessageIDs', '$.time', '$.error', '$.finish'
        )`.mapWith(
          (
            raw: string,
          ): Pick<
            Message.Assistant,
            | "role"
            | "agent"
            | "providerID"
            | "modelID"
            | "parentID"
            | "acceptedInputMessageIDs"
            | "time"
            | "error"
            | "finish"
          > | null => {
            const [role, agent, providerID, modelID, parentID, acceptedInputMessageIDs, time, error, finish] =
              JSON.parse(raw)
            return { role, agent, providerID, modelID, parentID, acceptedInputMessageIDs, time, error, finish }
          },
        ),
      })
      .from(SessionTable)
      // A fork can be committed before the delegate writes its first local input.
      .leftJoin(
        delegatedInput,
        eq(
          delegatedInput.id,
          sql`(
        SELECT m.id FROM message AS m
        WHERE m.session_id = ${SessionTable.id} AND json_extract(m.data, '$.role') = 'user'
          AND json_type(m.data, '$.copySources') IS NULL
          AND ${matchInput}
        ORDER BY m.time_created DESC, m.id DESC LIMIT 1
      )`,
        ),
      )
      .leftJoin(
        delegatedReply,
        eq(
          delegatedReply.id,
          sql`(
        SELECT m.id FROM message AS m
        WHERE m.session_id = ${SessionTable.id}
          AND (m.time_created, m.id) > (${delegatedInput.time_created}, ${delegatedInput.id})
          AND ${reply}
        ORDER BY m.time_created DESC, m.id DESC LIMIT 1
      )`,
        ),
      )
      .where(and(scope, selected ? inArray(SessionTable.id, selected) : undefined))
      .orderBy(...(running ? [desc(running)] : []), desc(startedAt), desc(SessionTable.id))
      .limit(paging
        ? Math.max(MAX_MANAGED_RUNS_PER_PARENT, options.pageOffset === 0 ? live.size : 0)
        : selected?.length ?? MAX_MANAGED_RUNS_PER_PARENT + active.size)
      .offset(options.pageOffset ?? 0)
      .all()
    // Between admitting a correction and opening its assistant step, keep
    // the original waiter only if its input still lacks a settled reply.
    const steering = preparing.length
      ? new Set(
          db
            .select({ sessionID: MessageTable.session_id })
            .from(MessageTable)
            .where(
              and(
                inArray(MessageTable.id, preparing),
                sql`json_extract(${MessageTable.data}, '$.deliveryLane') = 'next_step'`,
              ),
            )
            .all()
            .map((row) => row.sessionID),
        )
      : undefined
    for (const row of observed) {
      if (row.replyID ? liveReplies.has(row.replyID) : steering?.has(row.id)) active.add(row.id)
    }
    const rows = observed.filter((row) => {
      const local = options.local?.get(row.id)
      if (!local) return true
      if (active.has(row.id)) {
        // The cancelled generation still owns cleanup. A retry of the same
        // input under a successor must remain visible as a new live run.
        const closing = row.replyID && liveReplies.get(row.replyID)
        if (!closing || local.status !== "aborted" || closing !== local.handle.promptGeneration) return true
        return !row.reply || !Message.acceptedInputMessageIDs(row.reply).includes(local.handle.inputMessageID)
      }
      if (local.status === "running" || !row.inputID) return false
      // A correction can change the parent input without creating another
      // handoff. Keep its local notification attached to the same reply.
      if (row.replyID && local.finalMessageID) return row.replyID !== local.finalMessageID
      // An aborted handle without a reply still owns its late completion.
      return row.inputID !== local.handle.inputMessageID
    })

    // The step accepting the handoff can belong to a steering input. A late
    // cancellation settles that exact reply even when its text is complete.
    const executions = new Map<string, string>()
    for (const row of rows) {
      if (active.has(row.id) || !row.inputID) continue
      executions.set(row.id, row.reply?.parentID ?? row.inputID)
    }
    const failures = readSessionFailures(db, executions)
    const replyIDs: string[] = []
    const chunks = new Map<string, string[]>()
    const runs = rows.map((row): ObservedRun | (() => ObservedRun) => {
      const { delegation, input: user, reply } = row
      const agent =
        reply?.agent ??
        user?.agent ??
        (typeof delegation.parentAgent === "string" && delegation.parentAgent.trim()
          ? delegation.parentAgent
          : "coding")
      const model = reply
        ? { providerID: reply.providerID, modelID: reply.modelID }
        : (user?.model ?? parseDelegationModel(delegation.model) ?? { providerID: "unknown", modelID: "unknown" })
      const identity = {
        sessionID: row.id,
        parentSessionID,
        title: row.title,
        agent,
        model,
        ...delegationFlags(delegation),
        startedAt: row.startedAt,
      }
      // A retry keeps the user input and can still have a prior failed reply.
      if (active.has(row.id)) return { ...identity, status: "running" }
      const run = {
        ...identity,
        ...(row.replyID && { finalMessageID: row.replyID }),
        endedAt: reply?.time.completed ?? Math.max(row.startedAt, row.updatedAt),
      }
      const terminal = failures.get(row.id)
      if (terminal && terminal.finalMessageID === (row.replyID ?? undefined)) {
        return {
          ...run,
          status: terminal.reason,
          error: terminal.error,
          endedAt: reply?.time.completed ?? terminal.emittedAt,
        }
      }
      if (!reply || !row.replyID) {
        return { ...run, status: "aborted", error: "Subagent run interrupted before completion" }
      }
      if (
        Message.AbortedError.isInstance(reply.error) ||
        Message.ProcessExecutionInterruptedError.isInstance(reply.error)
      ) {
        return { ...run, status: "aborted", error: reply.error.data.message }
      }
      // Reconciliation needs interruptions, but only a full read can tell
      // a successful handoff from an empty one.
      if (options.activityOnly) return { sessionID: row.id, agent, startedAt: row.startedAt, status: "settled" }
      const failure = buildHardErrorFromFinalMessage({
        kind: row.kind,
        agentName: agent,
        finalMessage: { info: reply },
      })
      if (failure) return { ...run, status: "error", error: failure.message }
      // Only an otherwise successful reply needs its text to determine the handoff.
      const replyID = row.replyID
      replyIDs.push(replyID)
      return () => {
        const handoff = handoffText(chunks.get(replyID) ?? [])
        if (!handoff) return { ...run, status: "error", error: emptyHandoffError(row.kind, agent).message }
        return { ...run, status: "completed", handoff }
      }
    })
    if (replyIDs.length) {
      // Drive the lookup by reply ID, not the global Part type index.
      const parts = db
        .select({
          id: PartTable.message_id,
          text: sql<string>`json_extract(${PartTable.data}, '$.text')`,
        })
        .from(sql`json_each(${JSON.stringify(replyIDs)}) AS replies`)
        .crossJoin(PartTable)
        .where(
          and(
            eq(PartTable.message_id, sql`replies.value`),
            sql`json_extract(${PartTable.data}, '$.type') = 'text'`,
            sql`json_type(${PartTable.data}, '$.text') = 'text'`,
          ),
        )
        .orderBy(asc(PartTable.message_id), asc(PartTable.time_created), asc(PartTable.id))
        .all()
      for (const { id, text } of parts) {
        const bucket = chunks.get(id)
        if (bucket) bucket.push(text)
        else chunks.set(id, [text])
      }
    }
    const restored = runs.map((run) => (typeof run === "function" ? run() : run))
    if (total === undefined) return restored
    // The filtered rows are owned by local handles. Overlay only identities
    // selected by this page, preserving the database order and current title.
    const snapshots = new Map(restored.map(run => [run.sessionID, run]))
    return {
      total,
      runs: observed.map(row => snapshots.get(row.id) ?? toManagedSnapshot(options.local!.get(row.id)!, row.title)),
    }
  })
}
