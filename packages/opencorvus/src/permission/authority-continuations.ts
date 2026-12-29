import { sessionExecution } from "@/application/execution"
import { permissionAttemptIdentity as attemptID, readPermissionRequestFacts, type PermissionRequestFacts } from "./ledger-facts"
import { TaskRootActivationSupersededError } from "@/engine/task-root-ingress-integrity"
import { Instance } from "@/project/instance"
import { Database, NotFoundError, and, asc, eq, or, sql } from "@/storage/db"
import { PermissionLedgerTable } from "./permission.sql"
import { SessionTable, MessageTable, ToolPartRequestTable, ToolPartOutcomeTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { observeProcessLiveness } from "@/engine/process-liveness"
import { ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import type { SessionLoop } from "@/session/loop"
import { Request, log, StaleContinuationError, exactContinuation } from "./authority-contracts"
import { settlePendingTerminationInTransaction, type LedgerRow, appendEvent, staleFor, requestFacts } from "./authority-ledger"
import { currentTaskForAttempt } from "./authority-effects"
import { hasLiveWaiter, permissionSessionOwner, settlePendingTermination } from "./authority-waiters"

type SessionLoopContinuationOutcome = SessionLoop.PermissionContinuationOutcome

export function requireRequestFacts(requestID: string): PermissionRequestFacts {
  const [row] = requestedRows({ projectID: Instance.project.id, requestID })
  if (!row) throw new NotFoundError({ message: `Permission request not found: ${requestID}` })
  return requestFacts(row)
}

export function requireRequest(requestID: string): Request {
  return requireRequestFacts(requestID).request
}

export async function list(projectID = Instance.project.id): Promise<Request[]> {
  return pendingRequests(projectID)
}

function pendingRequests(projectID: string): Request[] {
  return requestedRows({ projectID }, "pending").flatMap(row => {
    const facts = requestFacts(row)
    return facts.authority ? [] : [facts.request]
  })
}

/** Preselect candidates within the owning Project before qualifying their ledger facts. */
function requestedRows(
  input: { projectID: string; requestID?: string; sessionID?: string; messageID?: string; taskID?: string },
  candidates?: "pending" | "recoverable",
): LedgerRow[] {
  const pending = sql`NOT EXISTS (
    SELECT 1 FROM permission_ledger d WHERE d.decision_slot = ${PermissionLedgerTable.request_id}
  )`
  const unsettledDenied = sql`(
    EXISTS (
      SELECT 1 FROM permission_ledger d
      WHERE d.decision_slot = ${PermissionLedgerTable.request_id}
        AND d.event_type IN ('denied', 'cancelled')
    )
    AND ${sessionNotDeletedSql(PermissionLedgerTable.session_id)}
    AND NOT EXISTS (
      SELECT 1 FROM permission_ledger s
      WHERE s.request_id = ${PermissionLedgerTable.request_id}
        AND s.event_type IN ('stale', 'execution_started')
    )
    AND EXISTS (
      SELECT 1 FROM tool_part_request r
      INNER JOIN message m
        ON m.id = r.message_id
        AND m.session_id = ${PermissionLedgerTable.session_id}
      WHERE r.message_id = ${PermissionLedgerTable.message_id}
        AND json_extract(r.data, '$.callID') = ${PermissionLedgerTable.tool_call_id}
        AND json_extract(r.data, '$.tool') = ${PermissionLedgerTable.tool_name}
        AND (
          NOT EXISTS (SELECT 1 FROM tool_part_outcome o WHERE o.request_part_id = r.id)
          OR json_extract(m.data, '$.time.completed') IS NULL
        )
    )
  )`
  const rows = Database.use((db) => db.select().from(PermissionLedgerTable).where(and(
    eq(PermissionLedgerTable.event_type, "requested"),
    eq(PermissionLedgerTable.project_id, input.projectID),
    input.requestID === undefined ? undefined : eq(PermissionLedgerTable.request_id, input.requestID),
    input.sessionID === undefined ? undefined : eq(PermissionLedgerTable.session_id, input.sessionID),
    input.messageID === undefined ? undefined : eq(PermissionLedgerTable.message_id, input.messageID),
    input.taskID === undefined ? undefined : eq(PermissionLedgerTable.task_id, input.taskID),
    candidates === "pending" ? pending : undefined,
    candidates === "recoverable" ? or(pending, unsettledDenied, sql`NOT EXISTS (
      SELECT 1 FROM permission_ledger t
      WHERE t.request_id = ${PermissionLedgerTable.request_id}
        AND t.event_type IN ('stale', 'denied', 'cancelled', 'execution_failed', 'outcome_unknown')
    )`) : undefined,
  )).orderBy(asc(sql`rowid`)).all())
  // Repeated observations of a request still represent a single invocation.
  const seen = new Set<string>()
  return rows.filter(row => {
    if (seen.has(row.request_id)) return false
    seen.add(row.request_id)
    return true
  })
}

export function undecidedToolRequests(input: { projectID: string; sessionID: string; messageID: string }) {
  return requestedRows(input, "pending").flatMap(row => {
    const facts = requestFacts(row)
    // Nested sandbox tool permissions (such as run_script RPCs) cannot resume
    // across process termination and must not keep an interrupted parent part open.
    if (facts.request.parentToolCallID) return []
    return !facts.authority && !facts.retirement && !facts.start && !facts.outcome
      ? [{ callID: row.tool_call_id, tool: row.tool_name }]
      : []
  })
}

/**
 * Standalone (non-Task, non-Mission) permission-bearing tool calls that must
 * survive interrupted-assistant startup reconciliation: either still awaiting an
 * operator decision, or already authorized (`allowed_once` / `grant_created` /
 * `grant_used`) and ready for `resumeApprovedContinuations()` to replay.
 */
export function recoverableStandalonePermissionToolRequests(input: {
  projectID: string
  sessionID: string
  messageID: string
}) {
  return requestedRows(input, "recoverable").flatMap((row) => {
    const facts = requestFacts(row)
    if (facts.request.parentToolCallID) return []
    const undecided = !facts.authority && !facts.retirement && !facts.start && !facts.outcome
    const authorizedContinuation =
      Boolean(facts.authority) &&
      ALLOWING_PERMISSION_EVENTS.has(facts.authority!.event_type) &&
      continuationReady(facts)
    return undecided || authorizedContinuation ? [{ callID: row.tool_call_id, tool: row.tool_name }] : []
  })
}

const ALLOWING_PERMISSION_EVENTS = new Set(["allowed_once", "grant_created", "grant_used"])

/**
 * Determine whether an interrupted tool invocation has recorded permission
 * authority permitting frontier replay.
 *
 * - `"blocked"`: at least one matching permission request exists that is still
 *   undecided, denied, cancelled, stale, or retired — recovery must never
 *   execute the tool or launch delegated workers.
 * - `"authorized"`: matching permission request(s) exist and every one holds
 *   an active allowing decision (`allowed_once` / `grant_created` / `grant_used`).
 * - `"untracked"`: no permission ledger `requested` row exists for this exact
 *   tool call (callers must still require committed lineage before replay).
 */
export function permissionRecoveryDisposition(input: {
  projectID: string
  sessionID: string
  messageID: string
  callID: string
  tool: string
}): "authorized" | "blocked" | "untracked" {
  const matching = requestedRows({
    projectID: input.projectID,
    sessionID: input.sessionID,
    messageID: input.messageID,
  }).filter((row) => row.tool_call_id === input.callID && row.tool_name === input.tool)
  if (matching.length === 0) return "untracked"
  let authorized = false
  for (const row of matching) {
    const facts = requestFacts(row)
    if (
      !facts.authority ||
      facts.retirement ||
      !ALLOWING_PERMISSION_EVENTS.has(facts.authority.event_type)
    ) {
      return "blocked"
    }
    authorized = true
  }
  return authorized ? "authorized" : "untracked"
}

/**
 * Single source of truth for whether a standalone (non-Task, non-Mission)
 * session currently has an undecided permission request attached to an
 * uncompleted assistant tool invocation. Recovery wake and inbox drain must
 * preserve queued inputs and refrain from starting duplicate replies until
 * this permission wait is decided or cancelled.
 */
export function hasUndecidedStandalonePermissionWait(input: {
  sessionID: string
  projectID?: string
  messageID?: string
}): boolean {
  return Boolean(
    Database.use((db) =>
      db
        .select({ requestID: PermissionLedgerTable.request_id })
        .from(PermissionLedgerTable)
        .innerJoin(SessionTable, eq(SessionTable.id, PermissionLedgerTable.session_id))
        .innerJoin(
          MessageTable,
          and(
            eq(MessageTable.id, PermissionLedgerTable.message_id),
            eq(MessageTable.session_id, PermissionLedgerTable.session_id),
          ),
        )
        .innerJoin(
          ToolPartRequestTable,
          and(
            eq(ToolPartRequestTable.message_id, PermissionLedgerTable.message_id),
            eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.callID')`, PermissionLedgerTable.tool_call_id),
            eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`, PermissionLedgerTable.tool_name),
          ),
        )
        .where(
          and(
            eq(PermissionLedgerTable.event_type, "requested"),
            eq(PermissionLedgerTable.session_id, input.sessionID),
            input.projectID === undefined ? undefined : eq(PermissionLedgerTable.project_id, input.projectID),
            input.messageID === undefined ? undefined : eq(PermissionLedgerTable.message_id, input.messageID),
            sql`${PermissionLedgerTable.task_id} IS NULL`,
            sql`${SessionTable.kind} != 'mission'`,
            sql`json_extract(${MessageTable.data}, '$.time.completed') IS NULL`,
            sql`NOT EXISTS (
              SELECT 1 FROM permission_nested_owner pno
              WHERE pno.request_id = ${PermissionLedgerTable.request_id}
            )`,
            sql`NOT EXISTS (
              SELECT 1 FROM permission_ledger d
              WHERE d.decision_slot = ${PermissionLedgerTable.request_id}
            )`,
            sql`NOT EXISTS (
              SELECT 1 FROM tool_part_outcome o
              WHERE o.request_part_id = ${ToolPartRequestTable.id}
            )`,
          ),
        )
        .limit(1)
        .get(),
    ),
  )
}

export function pendingOrRequestedRequest(requestIDValue: string): Request | undefined {
  return Database.use(db => readPermissionRequestFacts(db, requestIDValue)?.request)
}

export async function resumeRequest(
  request: Request,
  options?: { backgroundLoop?: boolean },
): Promise<SessionLoopContinuationOutcome> {
  return sessionExecution.get().resumePermission(request, options)
}

/** Exact approval identity belongs to one invocation, not its next model Turn. */
export async function resumeExactContinuation(
  request: Request,
  resume: () => Promise<SessionLoopContinuationOutcome>,
): Promise<SessionLoopContinuationOutcome> {
  let outcome: SessionLoopContinuationOutcome
  try {
    outcome = await exactContinuation.run(request.id, resume)
  } catch (error) {
    if (error instanceof StaleContinuationError || error instanceof TaskRootActivationSupersededError) {
      try {
        retireContinuation(request, error.message)
      } catch (retirementError) {
        throw new AggregateError([error, retirementError], `Permission continuation ${request.id} failed to retire`)
      }
    }
    throw error
  }
  if (outcome === "unresumable") {
    const terminated = Database.use((db) => {
      const type = readPermissionRequestFacts(db, request.id)?.authority?.event_type
      return type === "denied" || type === "cancelled"
    })
    if (!terminated) {
      retireContinuation(request, "The persisted ToolPart is already terminal; no continuation can advance it")
    }
    return outcome
  }
  // `live` is not a conclusion: the owning Prompt is still writing.
  // The request stays open so a scan after the Turn releases ownership can
  // settle it; retiring here would discard a continuation the owner may
  // still need recovered if it dies before persisting the outcome.
  if (outcome === "live") return outcome
  // The Tool can settle before its Message. Keep the request discoverable
  // across that process cut; the completed Message makes retirement safe.
  retireMessageContinuations(request)
  return outcome
}

export function retireMessageContinuations(input: { sessionID: string; messageID: string }): void {
  Database.immediateTransaction((db) => {
    const message = db.select({ data: MessageTable.data, projectID: SessionTable.project_id,
      directory: SessionTable.directory }).from(MessageTable)
      .innerJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id)).where(and(
      eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID),
    )).get()
    if (!message) return
    const data = message.data as { role?: string; time?: { completed?: number }; error?: { data?: { cancellation?: unknown } } }
    if (data.role !== "assistant" || data.time?.completed === undefined) return
    const cancellation = ExecutionCancellationOrigin.safeParse(data.error?.data?.cancellation)
    for (const row of requestedRows({ ...input, projectID: message.projectID })) {
      const facts = requestFacts(row)
      if (facts.authority && !continuationReady(facts)) continue
      const ownerCallID = facts.request.parentToolCallID ?? row.tool_call_id!
      const ownerToolName = facts.request.parentToolName ?? row.tool_name!
      const outcome = db.select({ id: ToolPartOutcomeTable.id }).from(ToolPartRequestTable)
        .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
        .where(and(eq(ToolPartRequestTable.message_id, input.messageID),
          eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.callID')`, ownerCallID),
          eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`, ownerToolName))).get()
      if (!outcome) continue
      const { request } = facts
      if (facts.authority) {
        if (facts.authority.event_type !== "denied" && facts.authority.event_type !== "cancelled") {
          retireContinuation(request, "The continuation reached its persisted conclusion")
        }
      } else {
        settlePendingTerminationInTransaction(db, request, cancellation.success ? "cancelled" : "stale", {
          decision_scope: "invocation",
          actor_id: cancellation.success ? cancellation.data.actor : "system",
          reason: cancellation.success
            ? cancellation.data.reason
            : request.parentToolCallID
              ? "The parent run_script sandbox ended before this nested permission could be answered and cannot resume safely."
              : "The continuation reached its persisted conclusion",
        }, message)
      }
    }
  })
}

/**
 * Append the terminal ledger fact that closes a continuation which can never
 * run again. Retirement is what keeps recovery convergent: without it the
 * same dead request is rescanned by every later bootstrap.
 */
function retireContinuation(request: Request, reason: string): void {
  Database.immediateTransaction(() => {
    if (staleFor(request.id)) return
    appendEvent(request, "stale", { reason })
  })
}

function hasUnsettledDeniedInvocation(request: Request): boolean {
  if (request.parentToolCallID) return false
  return Boolean(
    Database.use((db) =>
      db
        .select({ id: ToolPartRequestTable.id })
        .from(ToolPartRequestTable)
        .innerJoin(
          MessageTable,
          and(eq(MessageTable.id, ToolPartRequestTable.message_id), eq(MessageTable.session_id, request.sessionID)),
        )
        .where(
          and(
            eq(ToolPartRequestTable.message_id, request.messageID),
            eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.callID')`, request.toolCallID),
            eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`, request.toolName),
            sessionNotDeletedSql(MessageTable.session_id),
            sql`(
              NOT EXISTS (SELECT 1 FROM tool_part_outcome o WHERE o.request_part_id = ${ToolPartRequestTable.id})
              OR json_extract(${MessageTable.data}, '$.time.completed') IS NULL
            )`,
          ),
        )
        .get(),
    ),
  )
}

function continuationReady(facts: PermissionRequestFacts): boolean {
  if (facts.retirement || !facts.authority) return false
  if (facts.decision === "deny") {
    return (
      (facts.authority.event_type === "denied" || facts.authority.event_type === "cancelled") &&
      !facts.start &&
      hasUnsettledDeniedInvocation(facts.request)
    )
  }
  if (!facts.start) return true
  if (facts.outcome) return facts.outcome.event_type === "execution_succeeded"
  return Boolean(currentTaskForAttempt(attemptID(facts.request.id)))
}

/** Capture request order, but qualify each decision only when its turn arrives. */
export function* approvedMessageContinuations(
  input: { sessionID: string; messageID: string },
  visited?: ReadonlySet<string>,
): Generator<Request, undefined> {
  for (const row of requestedRows({ ...input, projectID: Instance.project.id })) {
    if (visited?.has(row.request_id)) continue
    const facts = requestFacts(row)
    if (continuationReady(facts)) yield facts.request
  }
}

/**
 * Recovery is deliberately fault-isolated: one continuation that cannot run
 * must leave the remaining continuations — and the project bootstrap that
 * triggered recovery — intact.
 *
 * Every conclusion retires the request, because every conclusion is a
 * determinate fact about persisted state: `resumed` carried the continuation
 * to its end, `unresumable` says the ToolPart already holds a terminal fact,
 * and a stale continuation says the Tool surface, identity, classification or
 * input no longer matches what was approved, which nothing later can undo.
 * Leaving any of them open made recovery non-convergent: every project open
 * replayed the whole concluded backlog serially, and a few hundred of them
 * hold the first project-scoped request — the one the UI makes to open a
 * Task — for minutes.
 *
 * Any other fault is recorded and left open, because recovery cannot tell a
 * permanent fault from a transient one and must never discard a continuation
 * that a later attempt could still complete.
 */
async function recoverContinuation(request: Request): Promise<"resumed" | "live" | "retired" | "retryable"> {
  try {
    const outcome = await resumeRequest(request)
    return outcome === "unresumable" ? "retired" : outcome
  } catch (error) {
    let retired: boolean | "unknown" = "unknown"
    let retirementReadError: unknown
    try {
      retired = Boolean(staleFor(request.id))
    } catch (readError) {
      retirementReadError = readError
    }
    log.error("permission continuation recovery failed", {
      requestID: request.id,
      sessionID: request.sessionID,
      toolName: request.toolName,
      retired,
      error,
      retirementReadError,
    })
    return retired === true ? "retired" : "retryable"
  }
}

/**
 * Replay every approved continuation owned by the active project. The scan is
 * project-scoped because a ledger request only means anything inside the
 * project that produced it; a foreign project's evidence must never be
 * replayed here, and must never decide whether this project can open.
 *
 * Project open awaits this scan, so its cost is the first project-scoped
 * request's latency. Retirement is what bounds it: a converged ledger replays
 * nothing. The summary below is the observable that says whether it converged
 * — a `replayed` count that does not fall to zero across restarts is the
 * signature of a continuation class that concludes without being retired.
 * A live physical Prompt leaves its requests open. A completed Tool also
 * remains discoverable until its Message closes, so a process cut between
 * these two commits cannot strand the Message. Pending authorization is a
 * real unfinished frontier; terminal Messages converge to retired requests.
 */
export async function resumeApprovedContinuations() {
  const scanStarted = Date.now()
  const projectID = Instance.project.id
  const requested = requestedRows({ projectID }, "recoverable")
  const outcome = { resumed: 0, live: 0, retired: 0, retryable: 0 }
  let replayed = 0
  const retiredMessages = new Map<string, boolean>()
  for (const row of requested) {
    try {
      const facts = requestFacts(row)
      if (!facts.authority && !retiredMessages.has(row.message_id!)) {
        try {
          retireMessageContinuations({ sessionID: row.session_id!, messageID: row.message_id! })
          retiredMessages.set(row.message_id!, true)
        } catch (error) {
          retiredMessages.set(row.message_id!, false)
          log.error("permission message retirement failed", { projectID, messageID: row.message_id, error })
        }
      }
      if (retiredMessages.get(row.message_id!) === false) {
        outcome.retryable++
        continue
      }
      const currentFacts = requestFacts(row)
      if (!currentFacts.authority && currentFacts.request.parentToolCallID) {
        const owner = permissionSessionOwner(currentFacts.request)
        const promptOwner = SessionPromptOwner.current(currentFacts.request.sessionID)
        const promptAlive =
          Boolean(promptOwner) && observeProcessLiveness(promptOwner!.owner_occurrence_id) !== "dead_or_reused"
        if (!promptAlive && !(await hasLiveWaiter(currentFacts.request, owner))) {
          await settlePendingTermination(
            currentFacts.request,
            "stale",
            {
              decision_scope: "invocation",
              actor_id: "system",
              reason:
                "The parent run_script sandbox ended before this nested permission could be answered and cannot resume safely.",
            },
            owner ?? { projectID, directory: Instance.directory },
          )
          outcome.retired++
          continue
        }
      }
      if (!continuationReady(currentFacts)) {
        if (currentFacts.retirement || staleFor(currentFacts.request.id)) outcome.retired++
        continue
      }
      replayed++
      outcome[await recoverContinuation(currentFacts.request)]++
    } catch (error) {
      outcome.retryable++
      log.error("permission continuation qualification or recovery failed", { projectID, requestID: row.request_id, error })
    }
  }
  log.info("permission continuation recovery", {
    projectID,
    requested: requested.length,
    replayed,
    ...outcome,
    duration: Date.now() - scanStarted,
  })
  return outcome
}
