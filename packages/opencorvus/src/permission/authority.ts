import { permissionRequestIdentity as requestIdentity, permissionAttemptIdentity as attemptID,
  permissionChoices as choices, readPermissionRequestFacts, PermissionLedgerIntegrityError } from "./ledger-facts"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { TaskRootActivationSupersededError } from "@/engine/task-root-ingress-integrity"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { Instance, type ProjectDeletionAdmission } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Database, and, asc, desc, eq, inArray, isNotNull, sql } from "@/storage/db"
import { alias } from "drizzle-orm/sqlite-core"
import { fn } from "@/util/fn"
import { Log } from "@/util/log"
import { AwaitTimeoutError, withTimeout } from "@/util/await-with-timeout"
import { createHash } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { InteractionUserInput } from "@/memory/interaction-user-input"
import { Identifier } from "@/id/id"
import {
  permissionDescriptor,
  projectContainsCanonicalPath,
  type InvocationPermissionDescriptor,
  ToolInvocationProviderKind,
} from "./invocation"
import { PermissionExecutionResultTable, PermissionLedgerTable, PermissionPolicyTable } from "./permission.sql"
import { durableExecutionResult, resultFromDurable } from "./execution-result"
import { SessionTable, MessageTable, ToolPartRequestTable, ToolPartOutcomeTable } from "@/session/session.sql"
import { SessionEventLog } from "@/session/event-log"
import { ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { Sandbox, type SandboxBackendInfo } from "@/sandbox"
import {
  acquireControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  currentControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
} from "@/engine/control-lease"
import { EngineControlActivationLeaseGrantTable } from "@/engine/engine.sql"
import {
  joinProcessLiveness,
  observeProcessLiveness,
  ProcessLivenessOwnerUnavailableError,
  type ProcessLivenessReference,
} from "@/engine/process-liveness"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { PermissionDecision } from "./decision"
import { PermissionPolicyRules, type PermissionRulesConfig } from "./policy-rules"
import { PermissionIdentity, PermissionMode, PermissionRequest } from "./types"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { permissionRequestOwnerBelongsToProject } from "./project-authority"
// Type-only: the value import stays dynamic so the runtime module cycle with
// SessionLoop is never created.
import type { SessionLoop } from "@/session/loop"
import {
  assertSessionDeletionAdmissionInTransaction,
  SessionDeletionRuntimeNotSettledError,
} from "@/session/deletion-cleanup"

type SessionLoopContinuationOutcome = SessionLoop.PermissionContinuationOutcome

export namespace PermissionAuthority {
  const log = Log.create({ service: "permission-authority" })
  let afterSessionDeletionBatchSelectedForTest:
    | ((input: { sessionIDs: readonly string[]; requestIDs: readonly string[] }) => void | Promise<void>)
    | undefined
  let afterAuthorizationBeforeExecutionStartForTest:
    | ((request: Request) => void | Promise<void>)
    | undefined
  export const Identity = PermissionIdentity
  export const Mode = PermissionMode
  export type Mode = z.infer<typeof Mode>

  export const Decision = PermissionDecision
  export type Decision = z.infer<typeof Decision>

  export const Request = PermissionRequest
  export type Request = z.infer<typeof Request>

  export const LedgerEvent = z
    .object({
      id: Identity,
      request_id: Identity,
      project_id: z.string().nullable(),
      session_id: z.string().nullable(),
      task_id: z.string().nullable(),
      message_id: z.string().nullable(),
      tool_call_id: z.string().nullable(),
      attempt_id: Identity.nullable(),
      event_type: z.string(),
      mode: Mode.nullable(),
      policy_revision: z.string().nullable(),
      provider_kind: z.string().nullable(),
      provider_id: z.string().nullable(),
      provider_digest: z.string().nullable(),
      tool_name: z.string().nullable(),
      effect_class: z.string().nullable(),
      scope_version: z.string().nullable(),
      scope: z.record(z.string(), z.unknown()).nullable(),
      fingerprint: z.string().nullable(),
      summary: z.string().nullable(),
      decision_scope: z.string().nullable(),
      source_event_id: Identity.nullable(),
      decision_slot: Identity.nullable(),
      outcome_slot: Identity.nullable(),
      actor_id: z.string().nullable(),
      reason: z.string().nullable(),
      time_created: z.number(),
    })
    .passthrough()

  export const Reply = z
    .object({
      requestID: Identity,
      decision: Decision,
      actorID: z.string().min(1).default("local-operator"),
      message: z.string().optional(),
      autoReply: z.boolean().default(false),
    })
    .meta({ ref: "PermissionReply" })
  export type Reply = z.infer<typeof Reply>

  export const UserReply = Reply.extend({ userInput: InteractionUserInput }).omit({ autoReply: true })
  export type UserReply = z.infer<typeof UserReply>

  export const Resolution = z.object({
    request: Request,
    decision: Decision,
    eventID: Identity,
  })
  export type Resolution = z.infer<typeof Resolution>

  export const Reconciliation = z
    .object({
      attemptID: Identity,
      outcome: z.enum(["execution_succeeded", "execution_failed"]),
      actorID: z.string().min(1).default("local-operator"),
      reason: z.string().min(1),
    })
    .meta({ ref: "PermissionExecutionReconciliation" })
  export type Reconciliation = z.infer<typeof Reconciliation>

  export const Event = {
    Asked: BusEvent.define("permission.asked", Request),
    Terminated: BusEvent.define("permission.terminated", z.object({
      projectID: z.string().min(1),
      sessionID: z.string().min(1),
      requestID: Identity,
      ledgerEventID: Identity,
      status: z.enum(["cancelled", "stale"]),
    })),
    Replied: BusEvent.define(
      "permission.replied",
      z.object({
        sessionID: z.string(),
        requestID: Identity,
        decision: Decision,
        actorID: z.string(),
        autoReply: z.boolean(),
        userInput: InteractionUserInput.optional(),
      }),
    ),
  }

  type Waiter = { resolve: () => void; reject: (error: Error) => void }
  const exactContinuation = new AsyncLocalStorage<string>()
  const executionContext = new AsyncLocalStorage<{
    request: Request
    attemptID: string
    recovering: boolean
  }>()
  const MAX_RECORDED_POLICY_SESSIONS = 1_024
  const state = createInstanceState(
    async () => {
      reconcileInterruptedAttempts()
      const waiters = new Map<string, Waiter[]>()
      const recordedPolicySessions = new Set<string>()
      const projectID = Instance.project.id
      const unsubscribe = Bus.subscribe(Event.Terminated, ({ properties }) => {
        if (properties.projectID !== projectID || !waiters.has(properties.requestID)) return
        const settled = decisionFor(properties.requestID)
        if (settled?.id !== properties.ledgerEventID || settled.event_type !== properties.status) return
        releaseWaiters(waiters, properties.requestID, settled)
      })
      return { waiters, recordedPolicySessions, unsubscribe }
    },
    async (current) => {
      current.unsubscribe()
      for (const [requestID, waiters] of current.waiters) {
        for (const waiter of waiters) waiter.reject(new PermissionPausedError(requestID))
      }
      current.waiters.clear()
      current.recordedPolicySessions.clear()
    },
    "permission-authority",
  )

  function rememberRecordedPolicySession(sessions: Set<string>, key: string): void {
    sessions.delete(key)
    sessions.add(key)
    while (sessions.size > MAX_RECORDED_POLICY_SESSIONS) {
      const oldest = sessions.keys().next().value
      if (oldest === undefined) break
      sessions.delete(oldest)
    }
  }

  type LedgerRow = typeof PermissionLedgerTable.$inferSelect

  function digest(value: unknown): string {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex")
  }



  function requestID(input: InvocationIdentity, descriptor: InvocationPermissionDescriptor): string {
    return requestIdentity({ ...input, fingerprint: descriptor.fingerprint })
  }



  function ledgerEventID(): string {
    return Identifier.ascending("permission")
  }

  function policyRevision(projectID: string, sessionID: string, mode: Mode): string {
    return digest({ projectID, sessionID, mode, schema: 1 })
  }

  async function policyForSession(
    input: InvocationIdentity,
    resolvedConfig?: Config.Info,
  ): Promise<{ mode: Mode; revision: string }> {
    const config = resolvedConfig ?? (await Config.get())
    const mode = Mode.parse(config.permission_mode)
    const revision = policyRevision(input.projectID, input.sessionID, mode)
    const current = await state()
    const policyKey = `${Database.Path()}\0${input.sessionID}`
    if (current.recordedPolicySessions.has(policyKey)) {
      rememberRecordedPolicySession(current.recordedPolicySessions, policyKey)
      return { mode, revision }
    }
    const stored = Database.use((db) =>
      db.select().from(PermissionPolicyTable).where(eq(PermissionPolicyTable.session_id, input.sessionID)).get(),
    )
    if (!stored) {
      Database.immediateTransaction((db) => {
        const existing = db
          .select()
          .from(PermissionPolicyTable)
          .where(eq(PermissionPolicyTable.session_id, input.sessionID))
          .get()
        if (existing) return
        db.insert(PermissionPolicyTable)
          .values({
            session_id: input.sessionID,
            project_id: input.projectID,
            mode,
            revision,
            time_created: Date.now(),
          })
          .run()
      })
    }
    rememberRecordedPolicySession(current.recordedPolicySessions, policyKey)
    return { mode, revision }
  }

  function rowBase(request: Request) {
    return {
      request_id: request.id,
      project_id: request.projectID,
      session_id: request.sessionID,
      task_id: request.taskID,
      message_id: request.messageID,
      tool_call_id: request.toolCallID,
      mode: request.mode,
      policy_revision: request.policyRevision,
      provider_kind: request.providerKind,
      provider_id: request.providerID,
      provider_digest: request.providerDigest,
      tool_name: request.toolName,
      effect_class: request.effectClass,
      scope_version: request.scopeVersion,
      scope: request.scope,
      fingerprint: request.fingerprint,
      summary: request.summary,
    }
  }

  function appendEvent(
    request: Request,
    eventType: LedgerRow["event_type"],
    extra: Partial<typeof PermissionLedgerTable.$inferInsert> = {},
  ): LedgerRow {
    const row: typeof PermissionLedgerTable.$inferInsert = {
      id: ledgerEventID(),
      request_id: request.id,
      ...(eventType === "requested" ? rowBase(request) : {}),
      event_type: eventType,
      time_created: Date.now(),
      ...extra,
    }
    Database.immediateTransaction((db) => {
      if (eventType === "requested") assertSessionDeletionAdmissionInTransaction(db, request.sessionID)
      db.insert(PermissionLedgerTable).values(row).run()
    })
    return row as LedgerRow
  }

  type EffectLease = {
    id: string
    ownerOccurrenceID: string
    targetID: string
  }

  function readEffectLease(db: Database.TxOrDb, attempt: string) {
    const lease = currentControlLeaseInTransaction(db, "effect", attempt)
    if (!lease)
      throw new ProcessLivenessOwnerUnavailableError(`Permission execution ${attempt} has no physical effect lease`)
    const grant = db.select().from(EngineControlActivationLeaseGrantTable)
      .where(eq(EngineControlActivationLeaseGrantTable.lease_id, lease.id))
      .orderBy(desc(EngineControlActivationLeaseGrantTable.ordinal)).get()
    if (!grant || lease.expires_at > grant.expires_at)
      throw new ProcessLivenessOwnerUnavailableError(`Permission execution ${attempt} has inconsistent effect lease grants`)
    return { lease, grant, released: lease.expires_at < grant.expires_at }
  }

  function sameEffectLease(current: ReturnType<typeof readEffectLease>, observed: ReturnType<typeof readEffectLease>) {
    return current.lease.id === observed.lease.id &&
      current.lease.owner_occurrence_id === observed.lease.owner_occurrence_id &&
      current.lease.expires_at === observed.lease.expires_at &&
      current.grant.ordinal === observed.grant.ordinal && current.grant.expires_at === observed.grant.expires_at
  }

  /** Recover only the exact MCP task after physical death or a proven handback.
   * Natural expiry never establishes that a live executor released its effect. */
  function acquireEffectLease(attempt: string, owner: ProcessLivenessReference, task: McpTask): EffectLease | undefined {
    for (;;) {
      const observed = Database.use((db) => readEffectLease(db, attempt))
      const liveness = observeProcessLiveness(observed.lease.owner_occurrence_id)
      if (!observed.released && liveness !== "dead_or_reused") return
      const result = Database.immediateTransaction((db) => {
        const current = readEffectLease(db, attempt)
        if (!sameEffectLease(current, observed)) return { retry: true as const }
        const outcome = db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.outcome_slot, attempt)).get()
        if (outcome) return { retry: false as const }
        const currentTask = currentTaskForAttempt(attempt)
        if (currentTask?.taskId !== task.taskId)
          throw new Error(`Permission execution ${attempt} changed its MCP task during effect admission`)
        owner.assertOwnedInTransaction(db, owner.occurrenceID)
        const now = Date.now()
        if (current.lease.expires_at > now) releaseControlLeaseInTransaction(db, {
          target: "effect", targetID: attempt, leaseID: current.lease.id,
          ownerOccurrenceID: current.lease.owner_occurrence_id, now,
        })
        const acquired = acquireControlLeaseInTransaction(db, {
          target: "effect", targetID: attempt, ownerOccurrenceID: owner.occurrenceID, now, leaseMilliseconds: 120_000,
        })
        if (!acquired.acquired) return { retry: false as const }
        return { retry: false as const, lease: { id: acquired.lease.id, ownerOccurrenceID: owner.occurrenceID, targetID: attempt } }
      })
      if (result.retry) continue
      return result.lease
    }
  }

  async function executeUnderEffectLease<T>(lease: EffectLease, execute: () => Promise<T>): Promise<T> {
    let renewalFailure: unknown
    const heartbeat = setInterval(() => {
      if (renewalFailure) {
        clearInterval(heartbeat)
        return
      }
      try {
        const now = Date.now()
        renewControlLease({
          target: "effect",
          targetID: lease.targetID,
          leaseID: lease.id,
          ownerOccurrenceID: lease.ownerOccurrenceID,
          now,
          expiresAt: now + 120_000,
        })
      } catch (error) {
        renewalFailure ??= error
        clearInterval(heartbeat)
      }
    }, 30_000)
    heartbeat.unref?.()
    try {
      const result = await execute()
      if (renewalFailure) throw renewalFailure
      return result
    } finally {
      clearInterval(heartbeat)
    }
  }

  /**
   * Give up ownership of an attempt this process is no longer executing.
   *
   * An attempt can end without a terminal receipt: the durable MCP task is
   * still open, so the effect outcome is genuinely unknown and must stay
   * recoverable. What must not survive is this process's claim on it — the
   * lease otherwise keeps the exact attempt unclaimable for its full duration,
   * and recovery in the next process waits on an owner that no longer exists.
   */
  function abandonEffectLease(lease: EffectLease): void {
    const handback = releaseControlLeaseOnErrorPath({
      target: "effect",
      targetID: lease.targetID,
      leaseID: lease.id,
      ownerOccurrenceID: lease.ownerOccurrenceID,
      now: Date.now(),
    })
    if (handback.error) {
      log.warn("permission effect lease could not be handed back", {
        attempt: lease.targetID,
        error: handback.error instanceof Error ? handback.error.message : String(handback.error),
      })
    }
  }

  function appendEffectOutcome(
    request: Request,
    eventType: "execution_failed" | "outcome_unknown" | "execution_reconciled",
    extra: Partial<typeof PermissionLedgerTable.$inferInsert>,
    lease?: EffectLease,
  ): LedgerRow {
    const row = {
      id: ledgerEventID(),
      request_id: request.id,
      event_type: eventType,
      time_created: Date.now(),
      ...extra,
    } satisfies typeof PermissionLedgerTable.$inferInsert
    Database.immediateTransaction((db) => {
      const settledAt = Date.now()
      if (lease)
        assertControlLeaseInTransaction(db, {
          target: "effect",
          targetID: lease.targetID,
          leaseID: lease.id,
          ownerOccurrenceID: lease.ownerOccurrenceID,
          now: settledAt,
        })
      db.insert(PermissionLedgerTable).values(row).run()
      if (lease)
        releaseControlLeaseInTransaction(db, {
          target: "effect",
          targetID: lease.targetID,
          leaseID: lease.id,
          ownerOccurrenceID: lease.ownerOccurrenceID,
          now: settledAt,
        })
    })
    return row as LedgerRow
  }

  function completeExecution<T>(input: {
    request: Request
    attempt: string
    toolPartID?: string
    result: T
    lease?: EffectLease
  }): T {
    const durable = durableExecutionResult(input.result)
    const event: typeof PermissionLedgerTable.$inferInsert = {
      id: ledgerEventID(),
      request_id: input.request.id,
      event_type: "execution_succeeded",
      attempt_id: input.attempt,
      outcome_slot: input.attempt,
      time_created: Date.now(),
    }
    Database.immediateTransaction((db) => {
      const settledAt = Date.now()
      if (input.lease)
        assertControlLeaseInTransaction(db, {
          target: "effect",
          targetID: input.lease.targetID,
          leaseID: input.lease.id,
          ownerOccurrenceID: input.lease.ownerOccurrenceID,
          now: settledAt,
        })
      db.insert(PermissionExecutionResultTable)
        .values({
          attempt_id: input.attempt,
          result: durable.payload,
          time_created: settledAt,
        })
        .onConflictDoNothing()
        .run()
      db.insert(PermissionLedgerTable).values(event).run()
      // A full-access invocation never has an Ask-me continuation to carry
      // across processes: the decision was policy-settled inline and the
      // durable result is committed in this very transaction. Retiring it here
      // keeps it out of every later recovery scan — an unretired inline
      // success is exactly what let a project open replay a live Turn's own
      // Tool calls back onto its still-streaming assistant Message.
      if (input.request.mode === "full_access") {
        db.insert(PermissionLedgerTable)
          .values({
            id: ledgerEventID(),
            request_id: input.request.id,
            event_type: "stale",
            source_event_id: event.id,
            reason: "Full-access inline execution committed its durable result",
            time_created: Date.now(),
          })
          .run()
      }
      // The durable result is the terminal receipt for this attempt. Its lease
      // ends with it, so nothing else has to wait out the remaining duration.
      // The fence above already proved this owner holds it at `settledAt`.
      if (input.lease)
        releaseControlLeaseInTransaction(db, {
          target: "effect",
          targetID: input.lease.targetID,
          leaseID: input.lease.id,
          ownerOccurrenceID: input.lease.ownerOccurrenceID,
          now: settledAt,
        })
    })
    return input.result
  }

  function requestFromRow(row: LedgerRow): Request {
    const facts = Database.use(db => readPermissionRequestFacts(db, row.request_id))
    if (!facts) throw new PermissionLedgerIntegrityError("request_owner_missing", row.request_id, [row.id])
    return facts.request
  }

  function decisionFor(requestIDValue: string): LedgerRow | undefined {
    return Database.use(db => readPermissionRequestFacts(db, requestIDValue)?.authority)
  }

  function assertRequestIdentity(request: Request): void {
    const existing = Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(and(eq(PermissionLedgerTable.request_id, request.id), eq(PermissionLedgerTable.event_type, "requested")))
        .get(),
    )
    if (!existing) return
    const exact = requestFromRow(existing)
    const existingID = requestIdentity({
      projectID: exact.projectID,
      sessionID: exact.sessionID,
      messageID: exact.messageID,
      toolCallID: exact.toolCallID,
      fingerprint: exact.fingerprint,
    })
    if (existingID !== request.id) throw new PermissionIdentityCollisionError(request.id, "request")
    if (
      existing.project_id !== request.projectID ||
      existing.session_id !== request.sessionID ||
      existing.message_id !== request.messageID ||
      existing.tool_call_id !== request.toolCallID ||
      existing.fingerprint !== request.fingerprint
    )
      throw new PermissionIdentityCollisionError(request.id, "request")
  }

  function assertAttemptIdentity(request: Request, attempt: string): void {
    const existing = Database.use((db) =>
      db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.attempt_id, attempt)).all(),
    )
    if (existing.some((row) => row.request_id !== request.id)) {
      throw new PermissionIdentityCollisionError(attempt, "attempt")
    }
    const storedResult = Database.use((db) =>
      db
        .select()
        .from(PermissionExecutionResultTable)
        .where(eq(PermissionExecutionResultTable.attempt_id, attempt))
        .get(),
    )
    if (!storedResult) return
    const succeeded = existing.find((row) => row.event_type === "execution_succeeded" && row.outcome_slot === attempt)
    if (!succeeded) {
      throw new PermissionIdentityCollisionError(attempt, "attempt")
    }
  }

  function staleFor(requestIDValue: string): LedgerRow | undefined {
    return Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(and(eq(PermissionLedgerTable.request_id, requestIDValue), eq(PermissionLedgerTable.event_type, "stale")))
        .get(),
    )
  }

  function decisionFromRow(row: LedgerRow): Decision {
    const facts = Database.use(db => readPermissionRequestFacts(db, row.request_id))
    if (!facts?.authority || facts.authority.id !== row.id)
      throw new PermissionLedgerIntegrityError("decision_kind_invalid", row.request_id, [row.id])
    return facts.decision
  }

  function appendPermissionDecisionEventInTransaction(
    db: Database.TxOrDb,
    input: {
      request: Request
      ledgerEventID: string
      eventType: "allowed_once" | "grant_created" | "grant_used" | "denied" | "cancelled" | "stale"
      decision: string
      decisionScope?: string | null
      actorID?: string | null
      reason?: string | null
      timeCreated?: number
    },
  ): void {
    // Only project onto `session_event` when the owning Session exists and has
    // not recorded `session.deleted`; historical permission ledger rows outlive
    // deleted Sessions/Projects and trigger `deleted_session_event_no_insert`
    // rejects post-deletion inserts.
    const activeSession = db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.id, input.request.sessionID),
          sql`NOT EXISTS (
            SELECT 1 FROM protocol_event
            WHERE aggregate_type = 'session'
              AND aggregate_id = ${SessionTable.id}
              AND type = 'session.deleted'
          )`,
        ),
      )
      .get()
    if (!activeSession) return
    SessionEventLog.appendInTransaction(db, {
      sessionID: input.request.sessionID,
      kind: "permission_decision",
      refID: input.request.id,
      timeCreated: input.timeCreated,
      payload: {
        request_id: input.request.id,
        ledger_event_id: input.ledgerEventID,
        event_type: input.eventType,
        tool: input.request.toolName,
        decision: input.decision,
        ...(input.decisionScope ? { decision_scope: input.decisionScope } : {}),
        ...(input.actorID ? { actor_id: input.actorID } : {}),
        effect_class: input.request.effectClass,
        mode: input.request.mode,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    })
  }

  function settleDecisionInTransaction(
    db: Database.TxOrDb, request: Request,
    eventType: "allowed_once" | "grant_created" | "grant_used" | "denied" | "cancelled" | "stale",
    extra: Partial<typeof PermissionLedgerTable.$inferInsert>,
  ): { settled: LedgerRow; won: boolean } {
    const now = Date.now()
    const inserted = db.insert(PermissionLedgerTable).values({
      id: ledgerEventID(), request_id: request.id, event_type: eventType, time_created: now,
      ...extra, decision_slot: request.id,
    }).onConflictDoNothing({ target: PermissionLedgerTable.decision_slot }).returning().get()
    const facts = readPermissionRequestFacts(db, request.id)
    if (!facts?.authority) throw new PermissionLedgerIntegrityError("decision_slot_conflict", request.id)
    if (inserted && facts.authority.id !== inserted.id)
      throw new PermissionLedgerIntegrityError("decision_slot_conflict", request.id, [inserted.id, facts.authority.id])
    if (inserted) {
      appendPermissionDecisionEventInTransaction(db, {
        request,
        ledgerEventID: inserted.id,
        eventType,
        decision: eventType === "cancelled" || eventType === "stale" ? eventType : facts.decision,
        decisionScope: inserted.decision_scope,
        actorID: inserted.actor_id,
        reason: inserted.reason,
        timeCreated: inserted.time_created,
      })
    }
    return { settled: facts.authority, won: Boolean(inserted) }
  }

  function settlePendingTerminationInTransaction(
    db: Database.TxOrDb,
    request: Request,
    status: "cancelled" | "stale",
    extra: Partial<typeof PermissionLedgerTable.$inferInsert>,
    owner: { projectID: string; directory: string },
    delivery: "automatic" | "caller" = "automatic",
  ) {
    const decision = settleDecisionInTransaction(db, request, status, extra)
    const publication = decision.won
      ? Bus.publishProjectOwnedInTransaction(Event.Terminated, {
          projectID: request.projectID,
          sessionID: request.sessionID,
          requestID: request.id,
          ledgerEventID: decision.settled.id,
          status,
        }, owner, delivery)
      : undefined
    return { ...decision, publication }
  }

  async function settlePendingTermination(
    request: Request,
    status: "cancelled" | "stale",
    extra: Partial<typeof PermissionLedgerTable.$inferInsert>,
    owner = { projectID: Instance.project.id, directory: Instance.directory },
  ): Promise<{ settled: LedgerRow; won: boolean }> {
    const result = Database.immediateTransaction((db) => settlePendingTerminationInTransaction(
      db, request, status, extra, owner, "caller",
    ))
    if (result.publication) await Bus.deliverIfActive(result.publication)
    return { settled: result.settled, won: result.won }
  }

  function releaseWaiters(registry: Map<string, Waiter[]>, requestID: string, settled: LedgerRow): number {
    const waiters = registry.get(requestID) ?? []
    registry.delete(requestID)
    for (const waiter of waiters) {
      if (["denied", "cancelled", "stale"].includes(settled.event_type)) {
        waiter.reject(new RejectedError(requestID, settled.reason ?? undefined))
      } else {
        waiter.resolve()
      }
    }
    return waiters.length
  }

  async function releaseDecisionWaiters(request: Request, settled: LedgerRow): Promise<number> {
    return releaseWaiters((await state()).waiters, request.id, settled)
  }

  function assertSessionDeletionDeadline(deadline: number | undefined, label: string): void {
    if (deadline === undefined || Date.now() < deadline) return
    throw new SessionDeletionRuntimeNotSettledError(`Session deletion exceeded its deadline while ${label}`)
  }

  async function awaitWithinSessionDeletionDeadline<T>(
    settled: Promise<T>,
    deadline: number | undefined,
    label: string,
  ): Promise<T> {
    if (deadline === undefined) return await settled
    assertSessionDeletionDeadline(deadline, label)
    try {
      return await withTimeout(settled, Math.max(1, deadline - Date.now()), label)
    } catch (error) {
      if (error instanceof AwaitTimeoutError) {
        throw new SessionDeletionRuntimeNotSettledError(`Session deletion exceeded its deadline while ${label}`)
      }
      throw error
    }
  }

  async function awaitExecutionSettlement(request: Request, deadline?: number): Promise<void> {
    const attempt = attemptID(request.id)
    for (let remaining = 0; remaining < 1_000; remaining += 1) {
      assertSessionDeletionDeadline(deadline, `waiting for Permission execution ${attempt}`)
      const outcome = Database.use((db) =>
        db
          .select({ id: PermissionLedgerTable.id })
          .from(PermissionLedgerTable)
          .where(eq(PermissionLedgerTable.outcome_slot, attempt))
          .get(),
      )
      if (outcome) return
      await Bun.sleep(deadline === undefined ? 10 : Math.max(1, Math.min(10, deadline - Date.now())))
    }
    throw new Error(`Permission execution ${attempt} did not settle before Session deletion`)
  }

  function pendingRequest(requestIDValue: string): LedgerRow | undefined {
    const facts = Database.use(db => readPermissionRequestFacts(db, requestIDValue))
    return facts && !facts.authority ? facts.requested : undefined
  }

  function activeGrant(db: Database.TxOrDb, request: Request): LedgerRow | undefined {
    const requestGrantKey =
      request.scopeVersion === "3" && typeof request.scope.grant_key === "string" && request.scope.grant_key.length > 0
        ? request.scope.grant_key
        : undefined
    if (request.scopeVersion === "3" && !requestGrantKey) {
      return undefined
    }
    const owner = alias(PermissionLedgerTable, "owner")
    const ownerFilter =
      request.scopeVersion === "3"
        ? eq(sql<string>`json_extract(${owner.scope}, '$.grant_key')`, requestGrantKey!)
        : eq(owner.fingerprint, request.fingerprint)
    const grantRows = db
      .select({ grant: PermissionLedgerTable })
      .from(owner)
      .innerJoin(
        PermissionLedgerTable,
        and(
          eq(PermissionLedgerTable.request_id, owner.request_id),
          eq(PermissionLedgerTable.event_type, "grant_created"),
        ),
      )
      .where(
        and(
          eq(owner.event_type, "requested"),
          eq(owner.project_id, request.projectID),
          eq(owner.tool_name, request.toolName),
          eq(owner.scope_version, request.scopeVersion),
          eq(owner.provider_kind, request.providerKind),
          eq(owner.provider_id, request.providerID),
          eq(owner.provider_digest, request.providerDigest),
          eq(owner.effect_class, request.effectClass),
          ownerFilter,
        ),
      )
      .orderBy(desc(sql`${PermissionLedgerTable}.rowid`))
      .all()
    const seenGrantIDs = new Set<string>()
    const grants = grantRows
      .map((entry) => entry.grant)
      .filter((grant) => {
        if (seenGrantIDs.has(grant.id)) return false
        seenGrantIDs.add(grant.id)
        return true
      })
    if (grants.length === 0) return undefined
    const grantRequestIDs = [...new Set(grants.map((grant) => grant.request_id))]
    const inactive = new Set<string | null>()
    for (let offset = 0; offset < grantRequestIDs.length; offset += 256) {
      const terminal = db
        .select({ source: PermissionLedgerTable.source_event_id })
        .from(PermissionLedgerTable)
        .where(
          and(
            inArray(PermissionLedgerTable.request_id, grantRequestIDs.slice(offset, offset + 256)),
            inArray(PermissionLedgerTable.event_type, ["revoked", "expired"]),
            isNotNull(PermissionLedgerTable.source_event_id),
          ),
        )
        .all()
      for (const row of terminal) inactive.add(row.source)
    }
    return grants.find(grant => {
      const facts = readPermissionRequestFacts(db, grant.request_id)
      if (!facts?.authority || facts.authority.id !== grant.id)
        throw new PermissionLedgerIntegrityError("grant_source_invalid", grant.request_id, [grant.id])
      if (inactive.has(grant.id)) return false
      const ownerReq = facts.request
      if (
        ownerReq.projectID !== request.projectID ||
        ownerReq.scopeVersion !== request.scopeVersion ||
        ownerReq.providerKind !== request.providerKind ||
        ownerReq.providerID !== request.providerID ||
        ownerReq.providerDigest !== request.providerDigest ||
        ownerReq.toolName !== request.toolName ||
        ownerReq.effectClass !== request.effectClass
      ) {
        return false
      }
      const scopeMatches =
        request.scopeVersion === "3"
          ? ownerReq.scope.grant_key === requestGrantKey &&
            isDeepStrictEqual(ownerReq.scope.grant_pattern, request.scope.grant_pattern)
          : ownerReq.fingerprint === request.fingerprint && isDeepStrictEqual(ownerReq.scope, request.scope)
      return (
        scopeMatches &&
        (grant.decision_scope === "project" ||
          (grant.decision_scope === "task" && Boolean(request.taskID) && ownerReq.taskID === request.taskID))
      )
    })
  }

  async function waitForDecision(request: Request): Promise<void> {
    const projectDir = Instance.directory
    const current = await state()
    const waiting = new Promise<void>((resolve, reject) => {
      const waiters = current.waiters.get(request.id) ?? []
      waiters.push({ resolve, reject })
      current.waiters.set(request.id, waiters)
    })
    // Register before publishing so a reply delivered by an event consumer
    // cannot commit between the durable decision check and waiter creation.
    const existing = decisionFor(request.id)
    if (existing) {
      current.waiters.delete(request.id)
      if (["denied", "cancelled", "stale"].includes(existing.event_type))
        throw new RejectedError(request.id, existing.reason ?? undefined)
      return
    }
    try {
      await Bus.publish(Event.Asked, request)
    } catch (error) {
      current.waiters.delete(request.id)
      throw error
    }
    void dispatchLifecycleHook({
      name: "permission.request",
      projectDir,
      input: {
        sessionID: request.sessionID,
        toolName: request.toolName,
        toolCallID: request.toolCallID,
        summary: request.summary,
        args: request.scope,
      },
      output: {},
    }).catch((hookError) => {
      log.warn("permission.request declarative hook failed", {
        requestID: request.id,
        error: hookError instanceof Error ? hookError.message : String(hookError),
      })
    })
    void dispatchLifecycleHook({
      name: "notification",
      projectDir,
      input: {
        sessionID: request.sessionID,
        toolName: request.toolName,
        message: `Permission approval required for ${request.toolName}: ${request.summary}`,
      },
      output: {},
    }).catch((hookError) => {
      log.warn("notification declarative hook failed", {
        requestID: request.id,
        error: hookError instanceof Error ? hookError.message : String(hookError),
      })
    })
    return waiting
  }

  function isSandboxEscalationDescriptor(descriptor: Pick<InvocationPermissionDescriptor, "providerKind" | "toolName" | "scope">): boolean {
    if (descriptor.providerKind !== "builtin" || descriptor.toolName !== "bash") return false
    const resource = descriptor.scope.resource as Record<string, unknown> | undefined
    return resource?.sandbox_permissions === "require_escalated"
  }

  function requiresExplicitSandboxEscalationApproval(
    descriptor: Pick<InvocationPermissionDescriptor, "providerKind" | "toolName" | "scope">,
    sessionMode: Mode,
    currentConfig?: Config.Info,
  ): boolean {
    if (!isSandboxEscalationDescriptor(descriptor)) return false
    if (sessionMode === "ask") return true
    let workspaceRoot = process.cwd()
    try {
      workspaceRoot = Instance.directory
    } catch {
      // Fallback when evaluated outside an active Instance context.
    }
    const effectiveSandbox = Sandbox.resolvePolicy(workspaceRoot, {
      config: currentConfig?.sandbox,
      securityPreset: currentConfig?.security_preset,
    })
    return effectiveSandbox.mode === "read-only" || effectiveSandbox.mode === "workspace-write"
  }

  /**
   * Evaluate whether a permission-bearing invocation qualifies for automatic
   * admission under `permission_mode: "workspace_auto"` (Codex `on-request`
   * semantics). Never auto-admits destructive, credential-release, external,
   * network, out-of-workspace, raw/unparsed shell, or escalated requests; and
   * on hosts where shell filesystem isolation is degraded (e.g. Windows
   * `windows-restricted-token` in `workspace-write`), keeps non-read-only shell commands under
   * explicit operator approval.
   */
  export function isWorkspaceAutoAdmitted(
    request: Pick<Request, "mode" | "providerKind" | "toolName" | "effectClass" | "scope">,
    options?: {
      config?: Config.Info
      escalationRequiresApproval?: boolean
      backend?: SandboxBackendInfo
    },
  ): boolean {
    if (request.mode !== "workspace_auto") return false
    if (options?.escalationRequiresApproval) return false
    if (request.providerKind !== "builtin") return false
    if (
      request.effectClass === "destructive" ||
      request.effectClass === "credential_release" ||
      request.effectClass === "network_read" ||
      request.effectClass === "external_effect"
    ) {
      return false
    }
    const resource = request.scope.resource
    if (!resource || typeof resource !== "object" || Array.isArray(resource)) return false
    const record = resource as Record<string, unknown>

    if (request.toolName === "delegate_agent" && request.effectClass === "write_local") {
      return true
    }

    if (
      (request.toolName === "edit" || request.toolName === "write" || request.toolName === "apply_patch") &&
      record.scope_type === "filesystem"
    ) {
      const paths = Array.isArray(record.paths)
        ? record.paths.filter((item): item is string => typeof item === "string" && item.length > 0)
        : []
      return paths.length > 0 && paths.every((candidate) => projectContainsCanonicalPath(candidate))
    }

    if (request.toolName === "bash" && record.scope_type === "shell") {
      if (record.parse_mode !== "ast") return false
      if (record.sandbox_permissions === "require_escalated") return false
      const workingDirectory = typeof record.working_directory === "string" ? record.working_directory : ""
      if (!workingDirectory || !projectContainsCanonicalPath(workingDirectory)) return false
      if (record.safety_tier === "read_only_safe") return true
      if (record.safety_tier === "standard") {
        let workspaceRoot = process.cwd()
        try {
          workspaceRoot = Instance.directory
        } catch {
          // Fallback outside active Instance context.
        }
        const effectiveSandbox = Sandbox.resolvePolicy(workspaceRoot, {
          config: options?.config?.sandbox,
          securityPreset: options?.config?.security_preset,
          backend: options?.backend,
        })
        const enforcement = Sandbox.describeEnforcement(effectiveSandbox, options?.backend)
        return !enforcement.degradedShellOnHost
      }
      return false
    }

    return false
  }

  async function authorize(
    request: Request,
    ruleContext?: {
      args: unknown
      rules?: PermissionRulesConfig
      precomputedOutcome?: Awaited<ReturnType<typeof PermissionPolicyRules.evaluatePermissionRules>>
      escalationRequiresApproval?: boolean
      workspaceAutoAdmitted?: boolean
    },
  ): Promise<LedgerRow> {
    const ruleOutcome =
      ruleContext?.precomputedOutcome ??
      (ruleContext?.rules
        ? await PermissionPolicyRules.evaluatePermissionRules(ruleContext.rules, {
            toolName: request.toolName,
            args: ruleContext.args,
            scope: request.scope,
            workspaceRoot: Instance.directory,
          })
        : { decision: "none" as const })
    let publication: Bus.Publication | undefined
    let rejectedReason: string | undefined
    const immediate = Database.immediateTransaction(db => {
      const facts = readPermissionRequestFacts(db, request.id)
      if (!facts) throw new PermissionLedgerIntegrityError("request_owner_missing", request.id)
      if ((request.mode === "ask" || request.mode === "workspace_auto") && facts.retirement)
        throw new StaleContinuationError(request.id, facts.retirement.reason ?? undefined)
      if (facts.authority) {
        if (facts.decision === "deny") throw new RejectedError(request.id, facts.authority.reason ?? undefined)
        return facts.authority
      }
      if (ruleOutcome.decision === "deny") {
        const settled = settleDecisionInTransaction(db, request, "denied", {
          decision_scope: "invocation",
          actor_id: "permission-rule-policy",
          reason: ruleOutcome.reason,
        })
        if (settled.won) {
          publication = Bus.publishOwnedInTransaction(Event.Replied, {
            sessionID: request.sessionID,
            requestID: request.id,
            decision: "deny",
            actorID: "permission-rule-policy",
            autoReply: true,
          })
        }
        rejectedReason = settled.settled.reason ?? ruleOutcome.reason
        return settled.settled
      }
      if (!ruleContext?.escalationRequiresApproval && request.mode === "full_access")
        return settleDecisionInTransaction(db, request, "allowed_once", { actor_id: "full-access-policy" }).settled
      if (!ruleContext?.escalationRequiresApproval && ruleOutcome.decision === "allow") {
        const settled = settleDecisionInTransaction(db, request, "allowed_once", {
          decision_scope: "invocation",
          actor_id: "permission-rule-policy",
          reason: ruleOutcome.reason,
        })
        if (settled.won) {
          publication = Bus.publishOwnedInTransaction(Event.Replied, {
            sessionID: request.sessionID,
            requestID: request.id,
            decision: "allow_once",
            actorID: "permission-rule-policy",
            autoReply: true,
          })
        }
        return settled.settled
      }
      if (ruleOutcome.decision === "ask") return undefined
      if (ruleContext?.workspaceAutoAdmitted) {
        return settleDecisionInTransaction(db, request, "allowed_once", {
          decision_scope: "invocation",
          actor_id: "workspace-auto-policy",
          reason: "Workspace-auto policy admitted non-destructive workspace operation",
        }).settled
      }
      const grant = activeGrant(db, request)
      if (!grant) return undefined
      const captured = settleDecisionInTransaction(db, request, "grant_used", {
        source_event_id: grant.id, decision_scope: grant.decision_scope, actor_id: "saved-grant-policy",
      })
      if (captured.won) publication = Bus.publishOwnedInTransaction(Event.Replied, {
        sessionID: request.sessionID, requestID: request.id, decision: decisionFromRow(captured.settled),
        actorID: "saved-grant-policy", autoReply: true,
      })
      return captured.settled
    })
    if (publication) await publication.retry()
    if (rejectedReason !== undefined) throw new RejectedError(request.id, rejectedReason)
    if (immediate) return immediate
    await waitForDecision(request)
    const settled = decisionFor(request.id)
    if (!settled) throw new Error(`Permission request ${request.id} resumed without a durable decision`)
    if (["denied", "cancelled", "stale"].includes(settled.event_type))
      throw new RejectedError(request.id, settled.reason ?? undefined)
    return settled
  }

  export type InvocationIdentity = Readonly<{
    projectID: string
    sessionID: string
    messageID: string
    toolCallID: string
    toolPartID?: string
    providerKind: z.infer<typeof ToolInvocationProviderKind>
    providerID: string
    providerDigest?: string
    requiresMcpExecutionContext?: boolean
    toolName: string
    args: unknown
  }>

  export const McpTask = z.object({
    taskId: z.string().min(1),
    status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
    ttl: z.number().nullable(),
    createdAt: z.string(),
    lastUpdatedAt: z.string(),
    pollInterval: z.number().optional(),
    statusMessage: z.string().optional(),
  })
  export type McpTask = z.infer<typeof McpTask>

  function mcpTaskEvent(attempt: string): LedgerRow | undefined {
    return Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(
          and(
            eq(PermissionLedgerTable.attempt_id, attempt),
            inArray(PermissionLedgerTable.event_type, ["mcp_task_created", "mcp_task_status"]),
          ),
        )
        .orderBy(desc(sql`rowid`))
        .get(),
    )
  }

  function taskFromEvent(row: LedgerRow | undefined): McpTask | undefined {
    const parsed = McpTask.safeParse(row?.metadata?.task)
    return parsed.success ? parsed.data : undefined
  }

  /**
   * Returns the protocol task attached to the currently admitted MCP execution.
   * A recovered executor must query this task instead of issuing tools/call again.
   */
  export function currentMcpTask(): McpTask | undefined {
    const context = executionContext.getStore()
    return context ? taskFromEvent(mcpTaskEvent(context.attemptID)) : undefined
  }

  export function requireMcpExecutionContext(): { recovering: boolean; task?: McpTask } {
    const context = executionContext.getStore()
    if (!context) throw new Error("MCP Tool execution is outside the canonical permission authority")
    return { recovering: context.recovering, task: taskFromEvent(mcpTaskEvent(context.attemptID)) }
  }

  export function recordMcpTask(taskInput: McpTask): McpTask {
    const context = executionContext.getStore()
    if (!context) throw new Error("MCP protocol Task may only be recorded inside an admitted Tool execution")
    const task = McpTask.parse(taskInput)
    const existing = currentMcpTask()
    if (existing && existing.taskId !== task.taskId) {
      throw new Error(
        `Permission execution ${context.attemptID} changed MCP task identity from ${existing.taskId} to ${task.taskId}`,
      )
    }
    appendEvent(context.request, existing ? "mcp_task_status" : "mcp_task_created", {
      attempt_id: context.attemptID,
      metadata: { task },
    })
    return task
  }

  export async function authorizeAndExecute<T>(input: InvocationIdentity, execute: () => Promise<T>): Promise<T> {
    if (input.projectID !== Instance.project.id) {
      throw new Error(
        `Permission invocation project ${input.projectID} does not match active project ${Instance.project.id}`,
      )
    }
    const currentConfig = input.providerKind === "builtin" && input.toolName === "bash"
      ? await EffectiveConfig.effective({ sessionID: input.sessionID })
      : await Config.get().catch(() => undefined)
    const descriptor = await permissionDescriptor(input, currentConfig)
    if (!descriptor) {
      if (currentConfig?.permission_rules?.deny?.length) {
        const deniedCheck = await PermissionPolicyRules.evaluatePermissionRules(
          { deny: currentConfig.permission_rules.deny },
          {
            toolName: input.toolName,
            args: input.args,
            workspaceRoot: Instance.directory,
          },
        )
        if (deniedCheck.decision === "deny") {
          throw new RejectedError(input.toolCallID, deniedCheck.reason)
        }
      }
      const expectedRequestID = exactContinuation.getStore()
      if (expectedRequestID) {
        const expected = pendingOrRequestedRequest(expectedRequestID)
        if (expected && !staleFor(expectedRequestID)) {
          appendEvent(expected, "stale", {
            reason: `Recovered Tool ${input.toolName} is no longer permission-bearing`,
          })
        }
        throw new StaleContinuationError(expectedRequestID, "The Tool permission classification changed after restart")
      }
      return execute()
    }
    const policy = await policyForSession(input, currentConfig)
    const escalationRequiresApproval = requiresExplicitSandboxEscalationApproval(descriptor, policy.mode, currentConfig)
    const effectiveMode: Mode = escalationRequiresApproval ? "ask" : policy.mode
    const effectiveRevision =
      effectiveMode === policy.mode
        ? policy.revision
        : policyRevision(input.projectID, input.sessionID, effectiveMode)
    const taskID = taskIDForSession(input.sessionID)
    let request = Request.parse({
      id: requestID(input, descriptor),
      projectID: input.projectID,
      taskID,
      sessionID: input.sessionID,
      messageID: input.messageID,
      toolCallID: input.toolCallID,
      mode: effectiveMode,
      policyRevision: effectiveRevision,
      providerKind: descriptor.providerKind,
      providerID: descriptor.providerID,
      providerDigest: descriptor.providerDigest,
      toolName: descriptor.toolName,
      effectClass: descriptor.effectClass,
      scopeVersion: descriptor.scopeVersion,
      scope: descriptor.scope,
      fingerprint: descriptor.fingerprint,
      summary: descriptor.summary,
      projectGrantEligible: descriptor.projectGrantEligible,
      choices: choices(
        descriptor.projectGrantEligible,
        Boolean(taskID) && descriptor.scope.grant_key !== null,
      ),
      timeCreated: Date.now(),
    })
    const expectedRequestID = exactContinuation.getStore()
    if (expectedRequestID && expectedRequestID !== request.id) {
      const expected = pendingOrRequestedRequest(expectedRequestID)
      if (expected && !staleFor(expectedRequestID)) {
        appendEvent(expected, "stale", {
          source_event_id: request.id,
          reason:
            `Recovered Tool identity changed: expected permission request ${expectedRequestID}, ` +
            `resolved ${request.id}`,
        })
      }
      throw new StaleContinuationError(expectedRequestID, "The Tool identity or input changed after restart")
    }
    const ruleOutcome = currentConfig?.permission_rules
      ? await PermissionPolicyRules.evaluatePermissionRules(currentConfig.permission_rules, {
          toolName: request.toolName,
          args: input.args,
          scope: request.scope,
          workspaceRoot: Instance.directory,
        })
      : { decision: "none" as const }

    const workspaceAutoAdmitted =
      ruleOutcome.decision === "none" &&
      isWorkspaceAutoAdmitted(request, {
        config: currentConfig,
        escalationRequiresApproval,
      })

    // Fast path: non-blocking inline policy decisions (`full_access`,
    // `workspace_auto` workspace-confined safe operations, or static
    // `permission_rules` `allow`/`deny`) for non-MCP tools outside
    // `exactContinuation` recovery commit their complete immutable audit trail
    // in ONE single SQLite transaction — skipping `control_leases`, renewal
    // timers, `execution_started`/`execution_succeeded`, and
    // `permission_execution_result` result-blob serialization.
    const canUseFastPath =
      !expectedRequestID &&
      !input.requiresMcpExecutionContext &&
      request.providerKind !== "mcp" &&
      request.providerKind !== "mcp_app" &&
      (ruleOutcome.decision === "deny" ||
        (!escalationRequiresApproval &&
          (request.mode === "full_access" || ruleOutcome.decision === "allow" || workspaceAutoAdmitted)))

    if (canUseFastPath) {
      let publication: Bus.Publication | undefined
      const fastOutcome = Database.immediateTransaction((db) => {
        const existing = db
          .select({ id: PermissionLedgerTable.id })
          .from(PermissionLedgerTable)
          .where(and(eq(PermissionLedgerTable.request_id, request.id), eq(PermissionLedgerTable.event_type, "requested")))
          .get()
        if (existing) {
          const facts = readPermissionRequestFacts(db, request.id)
          if (facts && !facts.start && facts.authority && facts.decision !== "deny" && facts.retirement) {
            return { kind: "allowed" as const }
          }
          return { kind: "existing" as const }
        }
        assertSessionDeletionAdmissionInTransaction(db, request.sessionID)
        const now = Date.now()
        db.insert(PermissionLedgerTable)
          .values({
            id: ledgerEventID(),
            ...rowBase(request),
            event_type: "requested",
            metadata: { choices: request.choices, projectGrantEligible: request.projectGrantEligible },
            time_created: now,
          })
          .run()
        if (ruleOutcome.decision === "deny") {
          const deniedEventID = ledgerEventID()
          db.insert(PermissionLedgerTable)
            .values({
              id: deniedEventID,
              request_id: request.id,
              event_type: "denied",
              decision_scope: "invocation",
              decision_slot: request.id,
              actor_id: "permission-rule-policy",
              reason: ruleOutcome.reason,
              time_created: now,
            })
            .run()
          appendPermissionDecisionEventInTransaction(db, {
            request,
            ledgerEventID: deniedEventID,
            eventType: "denied",
            decision: "deny",
            decisionScope: "invocation",
            actorID: "permission-rule-policy",
            reason: ruleOutcome.reason,
            timeCreated: now,
          })
          publication = Bus.publishOwnedInTransaction(Event.Replied, {
            sessionID: request.sessionID,
            requestID: request.id,
            decision: "deny",
            actorID: "permission-rule-policy",
            autoReply: true,
          })
          return { kind: "denied" as const, reason: ruleOutcome.reason }
        }
        const isRuleAllow = ruleOutcome.decision === "allow"
        const isWorkspaceAuto = !isRuleAllow && workspaceAutoAdmitted
        const decisionEventID = ledgerEventID()
        const fastActorID = isRuleAllow
          ? "permission-rule-policy"
          : isWorkspaceAuto
            ? "workspace-auto-policy"
            : "full-access-policy"
        const fastReason = isRuleAllow
          ? ruleOutcome.reason
          : isWorkspaceAuto
            ? "Workspace-auto policy admitted non-destructive workspace operation"
            : undefined
        db.insert(PermissionLedgerTable)
          .values({
            id: decisionEventID,
            request_id: request.id,
            event_type: "allowed_once",
            decision_slot: request.id,
            ...(isRuleAllow || isWorkspaceAuto
              ? {
                  decision_scope: "invocation" as const,
                  actor_id: fastActorID,
                  reason: fastReason,
                }
              : { actor_id: fastActorID }),
            time_created: now,
          })
          .run()
        appendPermissionDecisionEventInTransaction(db, {
          request,
          ledgerEventID: decisionEventID,
          eventType: "allowed_once",
          decision: "allow_once",
          decisionScope: isRuleAllow || isWorkspaceAuto ? "invocation" : undefined,
          actorID: fastActorID,
          reason: fastReason,
          timeCreated: now,
        })
        if (isRuleAllow) {
          publication = Bus.publishOwnedInTransaction(Event.Replied, {
            sessionID: request.sessionID,
            requestID: request.id,
            decision: "allow_once",
            actorID: "permission-rule-policy",
            autoReply: true,
          })
        }
        db.insert(PermissionLedgerTable)
          .values({
            id: ledgerEventID(),
            request_id: request.id,
            event_type: "stale",
            source_event_id: decisionEventID,
            reason: isRuleAllow
              ? "Permission rule inline execution admitted without blocking continuation"
              : isWorkspaceAuto
                ? "Workspace-auto inline execution admitted without blocking continuation"
                : "Full-access inline execution admitted without blocking continuation",
            time_created: now,
          })
          .run()
        return { kind: "allowed" as const }
      })
      if (publication) await publication.retry()
      if (fastOutcome.kind === "denied") throw new RejectedError(request.id, fastOutcome.reason)
      if (fastOutcome.kind === "allowed") return execute()
    }

    const attempt = attemptID(request.id)
    assertAttemptIdentity(request, attempt)
    request = Database.immediateTransaction(() => {
      assertRequestIdentity(request)
      const existing = pendingOrRequestedRequest(request.id)
      if (existing) return existing
      return requestFromRow(appendEvent(request, "requested", {
        metadata: { choices: request.choices, projectGrantEligible: request.projectGrantEligible },
      }))
    })
    const authority = await authorize(request, {
      args: input.args,
      rules: currentConfig?.permission_rules,
      precomputedOutcome: ruleOutcome,
      escalationRequiresApproval,
      workspaceAutoAdmitted,
    })
    await afterAuthorizationBeforeExecutionStartForTest?.(request)
    const processOwner = joinProcessLiveness(currentRuntimeOccurrenceID())
    try {
      const existingStart = Database.use((db) =>
        db
          .select()
          .from(PermissionLedgerTable)
          .where(
            and(eq(PermissionLedgerTable.attempt_id, attempt), eq(PermissionLedgerTable.event_type, "execution_started")),
          )
          .get(),
      )
      const resolveExistingAttempt = async (start: LedgerRow): Promise<T> => {
        const outcome = Database.use((db) =>
          db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.outcome_slot, attempt)).get(),
        )
        if (!outcome) {
          const task = taskFromEvent(mcpTaskEvent(attempt))
          if (task) {
            const lease = acquireEffectLease(attempt, processOwner, task)
            if (!lease) {
              await awaitExecutionSettlement(request)
              return resolveExistingAttempt(start)
            }
            let result: T
            try {
              result = await executeUnderEffectLease(lease, () =>
                executionContext.run({ request, attemptID: attempt, recovering: true }, execute),
              )
            } catch (error) {
              const latest = currentTaskForAttempt(attempt)
              if (latest && ["working", "input_required"].includes(latest.status)) {
                abandonEffectLease(lease)
                throw error
              }
              appendEffectOutcome(
                request,
                "execution_failed",
                {
                  attempt_id: attempt,
                  outcome_slot: attempt,
                  reason: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
                },
                lease,
              )
              throw error
            }
            return completeExecution({
              request,
              attempt,
              toolPartID: input.toolPartID,
              result,
              lease,
            })
          }
          throw new OutcomeUnknownError(attempt)
        }
        if (outcome.event_type === "outcome_unknown") throw new OutcomeUnknownError(attempt)
        if (outcome.event_type === "execution_succeeded") {
          const stored = Database.use((db) =>
            db
              .select()
              .from(PermissionExecutionResultTable)
              .where(eq(PermissionExecutionResultTable.attempt_id, attempt))
              .get(),
          )
          if (!stored) throw new ExecutionAlreadySucceededError(request.id, attempt, input.toolPartID)
          return resultFromDurable<T>(stored.result)
        }
        if (outcome.event_type === "execution_reconciled" && outcome.metadata?.outcome === "execution_succeeded") {
          throw new OutcomeUnknownError(attempt)
        }
        throw new Error(`Permission execution ${attempt} already ended as ${outcome.event_type} and cannot be duplicated`)
      }
      if (existingStart) return await resolveExistingAttempt(existingStart)
      const admission = Database.immediateTransaction((db) => {
        assertRequestIdentity(request)
        assertAttemptIdentity(request, attempt)
        const decision = db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.id, authority.id)).get()
        if (!decision || decision.request_id !== request.id)
          throw new Error(`Permission execution ${attempt} lost its canonical authorization`)
        const started = db.select().from(PermissionLedgerTable).where(and(
          eq(PermissionLedgerTable.attempt_id, attempt), eq(PermissionLedgerTable.event_type, "execution_started"),
        )).get()
        if (started) return { started }
        if (currentControlLeaseInTransaction(db, "effect", attempt))
          throw new ProcessLivenessOwnerUnavailableError(`Permission execution ${attempt} has an effect lease without its canonical start`)
        processOwner.assertOwnedInTransaction(db, processOwner.occurrenceID)
        const acquired = acquireControlLeaseInTransaction(db, {
          target: "effect", targetID: attempt, ownerOccurrenceID: processOwner.occurrenceID,
          now: Date.now(), leaseMilliseconds: 120_000,
        })
        if (!acquired.acquired) throw new Error(`Permission execution ${attempt} effect admission changed inside its transaction`)
        return {
          started: appendEvent(request, "execution_started", { attempt_id: attempt, source_event_id: authority.id }),
          lease: { id: acquired.lease.id, ownerOccurrenceID: processOwner.occurrenceID, targetID: attempt },
        }
      })
      const lease = admission.lease
      if (!lease) return await resolveExistingAttempt(admission.started)
      let result: T
      try {
        result = await executeUnderEffectLease(lease, () =>
          executionContext.run({ request, attemptID: attempt, recovering: false }, execute),
        )
      } catch (error) {
        const task = currentTaskForAttempt(attempt)
        // Once the server has returned a protocol task identity, transport loss
        // or process shutdown is not a failed external effect. Leave the attempt
        // open so recovery reconnects and queries this exact task — but release
        // the effect owner, because this process is not the one that will.
        if (task && !["completed", "failed", "cancelled"].includes(task.status)) {
          abandonEffectLease(lease)
          throw error
        }
        appendEffectOutcome(
          request,
          "execution_failed",
          {
            attempt_id: attempt,
            outcome_slot: attempt,
            reason: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          },
          lease,
        )
        throw error
      }
      // A persistence failure here leaves a start without an outcome. Recovery
      // records outcome_unknown; it must not rewrite an effect that already ran
      // as execution_failed.
      return completeExecution({ request, attempt, toolPartID: input.toolPartID, result, lease })
    } finally {
      processOwner.release()
    }
  }

  function currentTaskForAttempt(attempt: string): McpTask | undefined {
    return taskFromEvent(mcpTaskEvent(attempt))
  }

  async function replyValidated(input: Reply & { userInput?: InteractionUserInput }) {
    const requested = Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(
          and(eq(PermissionLedgerTable.request_id, input.requestID), eq(PermissionLedgerTable.event_type, "requested")),
        )
        .get(),
    )
    if (!requested) throw new Error(`Permission request not found: ${input.requestID}`)
    const request = requestFromRow(requested)
    if (request.projectID !== Instance.project.id) {
      throw new PermissionLedgerIntegrityError("request_owner_conflict", request.id, [requested.id], "project_id")
    }
    if (!request.choices.includes(input.decision)) {
      throw new Error(`Permission decision ${input.decision} is not eligible for request ${input.requestID}`)
    }
    const eventType =
      input.decision === "deny" ? "denied" : input.decision === "allow_once" ? "allowed_once" : "grant_created"
    let publication: Bus.Publication | undefined
    const { settled, won: wonDecision } = Database.immediateTransaction(db => {
      const decision = settleDecisionInTransaction(db, request, eventType, {
        decision_scope: input.decision === "allow_task" ? "task" : input.decision === "allow_project" ? "project" : "invocation",
        actor_id: input.actorID, reason: input.message,
      })
      if (decision.won) {
        publication = Bus.publishOwnedInTransaction(Event.Replied, {
          sessionID: request.sessionID, requestID: request.id, decision: decisionFromRow(decision.settled),
          actorID: input.actorID, autoReply: input.userInput ? false : input.autoReply,
          ...(input.userInput ? { userInput: input.userInput } : {}),
        })
      }
      return decision
    })
    if (publication) await publication.retry()

    const waiterCount = await releaseDecisionWaiters(request, settled)
    if (wonDecision && !["denied", "cancelled", "stale"].includes(settled.event_type) && waiterCount === 0) {
      await resumeRequest(request)
    }
    return Resolution.parse({
      request: requestFromRow(requested),
      decision: decisionFromRow(settled),
      eventID: settled.id,
    })
  }

  export const reply = fn(Reply, replyValidated)
  export const replyUser = fn(UserReply, async (input) => replyValidated({ ...input, autoReply: false }))

  export function getRequest(requestIDValue: string): Request | undefined {
    const requested = Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(
          and(
            eq(PermissionLedgerTable.request_id, requestIDValue),
            eq(PermissionLedgerTable.event_type, "requested"),
          ),
        )
        .get(),
    )
    if (!requested) return undefined
    const request = requestFromRow(requested)
    if (request.projectID !== Instance.project.id) return undefined
    return request
  }

  export async function list(): Promise<Request[]> {
    const requested = pendingRequestedRows()
    return requested.filter((row) => !decisionFor(row.request_id)).map(requestFromRow)
  }

  export function pendingForTask(taskID: string): Request[] {
    return pendingRequestedRows({ taskID }).filter(row => !decisionFor(row.request_id)).map(requestFromRow)
  }

  /** Pre-filter to requests with no decision slot row via permission_ledger_decision_slot_idx
   *  before running full graph qualification on remaining pending candidates. */
  function pendingRequestedRows(input: { projectID?: string; sessionID?: string; messageID?: string; taskID?: string } = {}): LedgerRow[] {
    const rows = Database.use((db) => db.select().from(PermissionLedgerTable).where(and(
      eq(PermissionLedgerTable.event_type, "requested"),
      input.projectID === undefined ? undefined : eq(PermissionLedgerTable.project_id, input.projectID),
      input.sessionID === undefined ? undefined : eq(PermissionLedgerTable.session_id, input.sessionID),
      input.messageID === undefined ? undefined : eq(PermissionLedgerTable.message_id, input.messageID),
      input.taskID === undefined ? undefined : eq(PermissionLedgerTable.task_id, input.taskID),
      sql`NOT EXISTS (SELECT 1 FROM permission_ledger d WHERE d.decision_slot = ${PermissionLedgerTable.request_id})`,
    )).orderBy(asc(sql`rowid`)).all())
    const seen = new Set<string>()
    return rows.filter((row) => {
      if (seen.has(row.request_id)) return false
      seen.add(row.request_id)
      return true
    })
  }

  /** Pre-filter cold-open recovery to requests that either have no decision slot
   *  yet or have not recorded a terminal retirement / non-resumable failure fact,
   *  so converged historical ledgers avoid O(N) N+1 graph qualification on open. */
  function openContinuationRequestedRows(input: { projectID?: string }): LedgerRow[] {
    const rows = Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(
          and(
            eq(PermissionLedgerTable.event_type, "requested"),
            input.projectID === undefined ? undefined : eq(PermissionLedgerTable.project_id, input.projectID),
            sql`(
              NOT EXISTS (SELECT 1 FROM permission_ledger d WHERE d.decision_slot = ${PermissionLedgerTable.request_id})
              OR NOT EXISTS (
                SELECT 1 FROM permission_ledger t
                WHERE t.request_id = ${PermissionLedgerTable.request_id}
                  AND t.event_type IN ('stale', 'denied', 'cancelled', 'execution_failed', 'outcome_unknown')
              )
            )`,
          ),
        )
        .orderBy(asc(sql`rowid`))
        .all(),
    )
    const seen = new Set<string>()
    return rows.filter((row) => {
      if (seen.has(row.request_id)) return false
      seen.add(row.request_id)
      return true
    })
  }

  /** The request identity, not the number of observed ledger events, owns an
   * invocation. Keep its first immutable owner and retain the full audit log. */
  function requestedRows(input: { projectID?: string; sessionID?: string; messageID?: string; taskID?: string } = {}): LedgerRow[] {
    const rows = Database.use((db) => db.select().from(PermissionLedgerTable).where(and(
      eq(PermissionLedgerTable.event_type, "requested"),
      input.projectID === undefined ? undefined : eq(PermissionLedgerTable.project_id, input.projectID),
      input.sessionID === undefined ? undefined : eq(PermissionLedgerTable.session_id, input.sessionID),
      input.messageID === undefined ? undefined : eq(PermissionLedgerTable.message_id, input.messageID),
      input.taskID === undefined ? undefined : eq(PermissionLedgerTable.task_id, input.taskID),
    )).orderBy(asc(sql`rowid`)).all())
    const seen = new Set<string>()
    return rows.filter((row) => {
      if (seen.has(row.request_id)) return false
      seen.add(row.request_id)
      return true
    })
  }

  function pendingOrRequestedRequest(requestIDValue: string): Request | undefined {
    return Database.use(db => readPermissionRequestFacts(db, requestIDValue)?.request)
  }

  async function resumeRequest(request: Request): Promise<SessionLoopContinuationOutcome> {
    const { SessionLoop } = await import("@/session/loop")
    return SessionLoop.resumePermissionContinuation(request)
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
      retireContinuation(request, "The persisted ToolPart is already terminal; no continuation can advance it")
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
        const decision = decisionFor(row.request_id)
        if (decision && !continuationReady(row)) continue
        const outcome = db.select({ data: ToolPartOutcomeTable.data }).from(ToolPartRequestTable)
          .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
          .where(and(eq(ToolPartRequestTable.message_id, input.messageID),
            eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.callID')`, row.tool_call_id!),
            eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`, row.tool_name!))).get()
        if (!outcome) continue
        const request = requestFromRow(row)
        if (decision) {
          retireContinuation(request, "The continuation reached its persisted conclusion")
        } else {
          settlePendingTerminationInTransaction(db, request, cancellation.success ? "cancelled" : "stale", {
            decision_scope: "invocation",
            actor_id: cancellation.success ? cancellation.data.actor : "system",
            reason: cancellation.success ? cancellation.data.reason : "The continuation reached its persisted conclusion",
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

  function continuationReady(row: LedgerRow): boolean {
    if (staleFor(row.request_id)) return false
    const decision = decisionFor(row.request_id)
    if (!decision || ["denied", "cancelled", "stale"].includes(decision.event_type)) return false
    const attempt = attemptID(row.request_id)
    const started = Database.use((db) => db.select({ id: PermissionLedgerTable.id }).from(PermissionLedgerTable)
      .where(and(eq(PermissionLedgerTable.attempt_id, attempt), eq(PermissionLedgerTable.event_type, "execution_started"))).get())
    if (!started) return true
    const outcome = Database.use((db) => db.select().from(PermissionLedgerTable)
      .where(eq(PermissionLedgerTable.outcome_slot, attempt)).get())
    return outcome?.event_type === "execution_succeeded" || (!outcome && Boolean(currentTaskForAttempt(attempt)))
  }

  /** Read the startup replay facts narrowed to the current Project and Message. */
  export function approvedMessageContinuations(input: { sessionID: string; messageID: string }): Request[] {
    return requestedRows({ ...input, projectID: Instance.project.id }).filter(continuationReady).map(requestFromRow)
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
  async function recoverContinuation(request: Request): Promise<SessionLoopContinuationOutcome | "failed"> {
    try {
      return await resumeRequest(request)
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
      return "failed"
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
  export async function resumeApprovedContinuations(): Promise<number> {
    const scanStarted = Date.now()
    const projectID = Instance.project.id
    const requested = openContinuationRequestedRows({ projectID })
    let resumed = 0
    let replayed = 0
    let live = 0
    const retiredMessages = new Map<string, boolean>()
    const replay = async (row: LedgerRow) => {
      replayed += 1
      const outcome = await recoverContinuation(requestFromRow(row))
      if (outcome === "resumed") resumed += 1
      if (outcome === "live") live += 1
    }
    for (const row of requested) {
      if (!decisionFor(row.request_id) && !retiredMessages.has(row.message_id!)) {
        try {
          retireMessageContinuations({ sessionID: row.session_id!, messageID: row.message_id! })
          retiredMessages.set(row.message_id!, true)
        } catch (error) {
          retiredMessages.set(row.message_id!, false)
          log.error("permission message retirement failed", { projectID, messageID: row.message_id, error })
        }
      }
      if (retiredMessages.get(row.message_id!) === false) continue
      if (continuationReady(row)) await replay(row)
    }
    log.info("permission continuation recovery", {
      projectID,
      requested: requested.length,
      replayed,
      resumed,
      live,
      duration: Date.now() - scanStarted,
    })
    return resumed
  }

  export async function history(projectID = Instance.project.id): Promise<LedgerRow[]> {
    return Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(permissionRequestOwnerBelongsToProject(projectID))
        .orderBy(desc(sql`rowid`))
        .all(),
    )
  }

  export async function grants(projectID = Instance.project.id): Promise<LedgerRow[]> {
    const rows = await history(projectID)
    const inactive = new Set(
      rows
        .filter((row) => row.event_type === "revoked" || row.event_type === "expired")
        .map((row) => row.source_event_id)
        .filter((value): value is string => Boolean(value)),
    )
    return rows.filter((row) => row.event_type === "grant_created" && !inactive.has(row.id))
  }

  export async function revoke(grantID: string, actorID = "local-operator"): Promise<void> {
    Database.immediateTransaction(db => {
      const grant = db.select().from(PermissionLedgerTable)
        .where(and(eq(PermissionLedgerTable.id, grantID), eq(PermissionLedgerTable.event_type, "grant_created"))).get()
      if (!grant) throw new Error(`Permission grant not found: ${grantID}`)
      const facts = readPermissionRequestFacts(db, grant.request_id)
      if (facts?.authority?.id !== grant.id) throw new PermissionLedgerIntegrityError("grant_source_invalid", grant.request_id, [grant.id])
      appendEvent(facts.request, "revoked", { source_event_id: grant.id, actor_id: actorID })
    })
  }

  export async function expire(grantID: string, reason: string, actorID = "system"): Promise<void> {
    Database.immediateTransaction(db => {
      const grant = db.select().from(PermissionLedgerTable)
        .where(and(eq(PermissionLedgerTable.id, grantID), eq(PermissionLedgerTable.event_type, "grant_created"))).get()
      if (!grant) throw new Error(`Permission grant not found: ${grantID}`)
      const facts = readPermissionRequestFacts(db, grant.request_id)
      if (facts?.authority?.id !== grant.id) throw new PermissionLedgerIntegrityError("grant_source_invalid", grant.request_id, [grant.id])
      appendEvent(facts.request, "expired", { source_event_id: grant.id, actor_id: actorID, reason })
    })
  }

  export async function settleStale(requestIDValue: string, reason: string, actorID = "system"): Promise<Resolution> {
    const requested = pendingRequest(requestIDValue)
    if (!requested) {
      const settled = decisionFor(requestIDValue)
      if (!settled) throw new Error(`Permission request not found: ${requestIDValue}`)
      return Resolution.parse({
        request: requestFromRow(settled),
        decision: decisionFromRow(settled),
        eventID: settled.id,
      })
    }
    const request = requestFromRow(requested)
    const { settled } = await settlePendingTermination(request, "stale", {
      decision_scope: "invocation",
      actor_id: actorID,
      reason,
    })
    await releaseDecisionWaiters(request, settled)
    return Resolution.parse({ request, decision: decisionFromRow(settled), eventID: settled.id })
  }

  export const reconcileExecution = fn(Reconciliation, async (input) => {
    const unknown = Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(
          and(
            eq(PermissionLedgerTable.attempt_id, input.attemptID),
            eq(PermissionLedgerTable.event_type, "outcome_unknown"),
          ),
        )
        .get(),
    )
    if (!unknown) throw new Error(`Unknown permission execution outcome not found: ${input.attemptID}`)
    const already = Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(
          and(
            eq(PermissionLedgerTable.attempt_id, input.attemptID),
            eq(PermissionLedgerTable.event_type, "execution_reconciled"),
          ),
        )
        .get(),
    )
    if (already) return already
    return appendEvent(requestFromRow(unknown), "execution_reconciled", {
      attempt_id: input.attemptID,
      source_event_id: unknown.id,
      actor_id: input.actorID,
      reason: input.reason,
      metadata: { outcome: input.outcome },
    })
  })

  export async function cancelPendingForSession(
    sessionID: string,
    reason: string,
    actorID = "system",
  ): Promise<number> {
    return cancelPendingForSessions([sessionID], reason, actorID)
  }

  export function assertRequestsSettledForSessionsInTransaction(
    db: Database.TxOrDb,
    sessionIDs: readonly string[],
  ): void {
    const uniqueSessionIDs = [...new Set(sessionIDs)]
    for (let offset = 0; offset < uniqueSessionIDs.length; offset += 64) {
      const unsettled = db
        .select({ requestID: PermissionLedgerTable.request_id, sessionID: PermissionLedgerTable.session_id })
        .from(PermissionLedgerTable)
        .where(
          and(
            eq(PermissionLedgerTable.event_type, "requested"),
            inArray(PermissionLedgerTable.session_id, uniqueSessionIDs.slice(offset, offset + 64)),
            sql`(
              EXISTS (
                SELECT 1 FROM permission_ledger AS execution_start
                WHERE execution_start.request_id = ${PermissionLedgerTable.request_id}
                  AND execution_start.event_type = 'execution_started'
                  AND NOT EXISTS (
                    SELECT 1 FROM permission_ledger AS execution_outcome
                    WHERE execution_outcome.outcome_slot = execution_start.attempt_id
                  )
              )
              OR (
                NOT EXISTS (
                  SELECT 1 FROM permission_ledger AS execution_start
                  WHERE execution_start.request_id = ${PermissionLedgerTable.request_id}
                    AND execution_start.event_type = 'execution_started'
                )
                AND NOT EXISTS (
                  SELECT 1 FROM permission_ledger AS retirement
                  WHERE retirement.request_id = ${PermissionLedgerTable.request_id}
                    AND retirement.event_type IN ('denied', 'cancelled', 'stale')
                )
              )
            )`,
          ),
        )
        .orderBy(asc(sql`rowid`))
        .get()
      if (unsettled) {
        throw new SessionDeletionRuntimeNotSettledError(
          `Session deletion cannot settle while Permission request ${unsettled.requestID} for ${unsettled.sessionID} has no retired continuation or terminal execution outcome`,
        )
      }
    }
  }

  export async function cancelPendingForSessions(
    sessionIDs: readonly string[],
    reason: string,
    actorID = "system",
    options: {
      maxBatchesPerPage?: number
      deadline?: number
      requestIDs?: readonly string[]
      projectDeletionAdmission?: ProjectDeletionAdmission
    } = {},
  ): Promise<number> {
    const uniqueSessionIDs = [...new Set(sessionIDs)]
    let cancelled = 0
    for (let offset = 0; offset < uniqueSessionIDs.length; offset += 64) {
      const sessionPage = uniqueSessionIDs.slice(offset, offset + 64)
      const maxBatches = options.maxBatchesPerPage ?? Number.POSITIVE_INFINITY
      for (let batch = 0; batch < maxBatches; batch++) {
        if (options.deadline !== undefined && Date.now() >= options.deadline) {
          throw new SessionDeletionRuntimeNotSettledError(
            `Session deletion Permission settlement exceeded its deadline for ${sessionPage[0]}`,
          )
        }
        const pending = Database.use((db) =>
          db
            .select()
            .from(PermissionLedgerTable)
            .where(
              and(
                eq(PermissionLedgerTable.event_type, "requested"),
                inArray(PermissionLedgerTable.session_id, sessionPage),
                options.requestIDs === undefined ? undefined : sql`${PermissionLedgerTable.request_id}
                  IN (SELECT value FROM json_each(${JSON.stringify(options.requestIDs)}))`,
                sql`NOT EXISTS (
                  SELECT 1
                  FROM permission_ledger AS decision
                  WHERE decision.decision_slot = ${PermissionLedgerTable.request_id}
                )`,
              ),
            )
            .orderBy(asc(sql`rowid`))
            .limit(64)
            .all(),
        )
        if (pending.length === 0) break
        if (afterSessionDeletionBatchSelectedForTest) {
          await awaitWithinSessionDeletionDeadline(
            Promise.resolve(
              afterSessionDeletionBatchSelectedForTest({
                sessionIDs: sessionPage,
                requestIDs: pending.map((row) => row.request_id),
              }),
            ),
            options.deadline,
            `preparing Permission settlement for ${sessionPage[0]}`,
          )
        }
        for (const row of pending) {
          assertSessionDeletionDeadline(options.deadline, `settling Permission request ${row.request_id}`)
          const request = requestFromRow(row)
          const owner = Database.use((db) => db
            .select({ projectID: SessionTable.project_id, directory: SessionTable.directory })
            .from(SessionTable)
            .where(and(eq(SessionTable.id, request.sessionID), eq(SessionTable.project_id, request.projectID)))
            .get())
          if (!owner) throw new Error(`Permission ${request.id} has no owning Session in Project ${request.projectID}`)
          const { settled, won } = await settlePendingTermination(request, "cancelled", {
            decision_scope: "invocation",
            actor_id: actorID,
            reason,
          }, owner)
          const waiterCount = await awaitWithinSessionDeletionDeadline(
            Instance.tryProvideActive({
              directory: owner.directory,
              admission: "identity",
              projectDeletionAdmission: options.projectDeletionAdmission,
              fn: () => {
                if (Instance.project.id !== owner.projectID) throw new Error(`Permission ${request.id} Project changed`)
                return releaseDecisionWaiters(request, settled)
              },
            }),
            options.deadline,
            `releasing Permission waiters for ${request.id}`,
          )
          if (won) {
            cancelled += 1
            continue
          }
          if (["denied", "cancelled", "stale"].includes(settled.event_type)) continue
          if (!waiterCount) {
            // An approval that committed during cancellation still owns its
            // execution. Resume that exact invocation under its own Project.
            const { runWithInitializedIndependentProject } = await import("@/project/independent-project-owner")
            await awaitWithinSessionDeletionDeadline(
              runWithInitializedIndependentProject({ directory: owner.directory, fn: () => resumeRequest(request) }),
              options.deadline,
              `resuming Permission request ${request.id}`,
            )
          }
          await awaitExecutionSettlement(request, options.deadline)
        }
      }
    }
    return cancelled
  }

  export const TestHooks = {
    installAfterAuthorizationBeforeExecutionStart(hook: (request: Request) => void | Promise<void>): Disposable {
      if (afterAuthorizationBeforeExecutionStartForTest) {
        throw new Error("Permission authorization-before-execution hook is already installed")
      }
      afterAuthorizationBeforeExecutionStartForTest = hook
      return {
        [Symbol.dispose]() {
          if (afterAuthorizationBeforeExecutionStartForTest === hook) {
            afterAuthorizationBeforeExecutionStartForTest = undefined
          }
        },
      }
    },
    installAfterSessionDeletionBatchSelected(
      hook: (input: { sessionIDs: readonly string[]; requestIDs: readonly string[] }) => void | Promise<void>,
    ): Disposable {
      if (afterSessionDeletionBatchSelectedForTest) {
        throw new Error("Session deletion Permission batch hook is already installed")
      }
      afterSessionDeletionBatchSelectedForTest = hook
      return {
        [Symbol.dispose]() {
          if (afterSessionDeletionBatchSelectedForTest === hook) afterSessionDeletionBatchSelectedForTest = undefined
        },
      }
    },
  }

  export function reconcileInterruptedAttempts(): number {
    const owner = alias(PermissionLedgerTable, "owner")
    const joinedStarts = Database.use((db) =>
      db
        .select({ start: PermissionLedgerTable })
        .from(owner)
        .innerJoin(
          PermissionLedgerTable,
          and(
            eq(PermissionLedgerTable.request_id, owner.request_id),
            eq(PermissionLedgerTable.event_type, "execution_started"),
          ),
        )
        .where(
          and(
            eq(owner.event_type, "requested"),
            eq(owner.project_id, Instance.project.id),
            sql`(${PermissionLedgerTable.attempt_id} IS NULL OR NOT EXISTS (
              SELECT 1 FROM permission_ledger o WHERE o.outcome_slot = ${PermissionLedgerTable.attempt_id}
            ))`,
          ),
        )
        .all(),
    )
    const seenStartIDs = new Set<string>()
    const starts = joinedStarts
      .map((entry) => entry.start)
      .filter((start) => {
        if (seenStartIDs.has(start.id)) return false
        seenStartIDs.add(start.id)
        return true
      })
    let reconciled = 0
    // One malformed or unreadable ledger row degrades its own attempt only.
    // This runs inside project open, so throwing here would let a single bad
    // row keep the whole Project permanently unopenable.
    for (const start of starts) {
      try {
        if (!start.attempt_id) throw new Error(`Permission execution start ${start.id} has no attempt identity`)
        const outcome = Database.use((db) =>
          db
            .select()
            .from(PermissionLedgerTable)
            .where(eq(PermissionLedgerTable.outcome_slot, start.attempt_id!))
            .get(),
        )
        if (outcome) continue
        if (currentTaskForAttempt(start.attempt_id)) continue
        const attempt = start.attempt_id
        const observed = Database.use((db) => readEffectLease(db, attempt))
        if (observeProcessLiveness(observed.lease.owner_occurrence_id) !== "dead_or_reused") continue
        const settled = Database.immediateTransaction((db) => {
          const currentStart = db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.id, start.id)).get()
          if (!currentStart || currentStart.event_type !== "execution_started" ||
            currentStart.attempt_id !== attempt || currentStart.request_id !== start.request_id)
            throw new Error(`Permission execution ${attempt} changed its canonical start during recovery`)
          const request = requestFromRow(currentStart)
          if (request.projectID !== Instance.project.id)
            throw new Error(`Permission execution ${attempt} changed its Project owner during recovery`)
          const winner = db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.outcome_slot, attempt)).get()
          if (winner || currentTaskForAttempt(attempt)) return false
          const current = readEffectLease(db, attempt)
          if (!sameEffectLease(current, observed)) return false
          const now = Date.now()
          appendEvent(request, "outcome_unknown", {
            attempt_id: attempt, outcome_slot: attempt, source_event_id: start.id,
            reason: "The exact execution process ended before a terminal Tool outcome was recorded",
            time_created: now,
          })
          // Recovery compares the original dead owner, not a still-valid
          // execution fence. Natural expiry remains its original stored fact.
          if (current.lease.expires_at > now) releaseControlLeaseInTransaction(db, {
            target: "effect", targetID: attempt, leaseID: current.lease.id,
            ownerOccurrenceID: current.lease.owner_occurrence_id, now,
          })
          return true
        })
        if (!settled) continue
        log.warn("permission execution outcome unknown after recovery", { attemptID: start.attempt_id })
        reconciled += 1
      } catch (error) {
        log.error("permission execution attempt could not be reconciled after recovery", {
          eventID: start.id,
          attemptID: start.attempt_id ?? "<missing>",
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return reconciled
  }

  export class RejectedError extends Error {
    constructor(
      readonly requestID: string,
      message?: string,
    ) {
      super(message ? `The operator denied this Tool call: ${message}` : "The operator denied this Tool call.")
    }
  }

  export class PermissionIdentityCollisionError extends Error {
    override readonly name = "PermissionIdentityCollisionError"
    readonly code = "PERMISSION_IDENTITY_COLLISION"

    constructor(
      readonly identity: string,
      readonly family: "request" | "attempt",
    ) {
      super(`Compact Permission ${family} identity ${identity} is already bound to different canonical material`)
    }
  }

  export class PermissionPausedError extends Error {
    constructor(readonly requestID: string) {
      super(`Permission request ${requestID} remains durably pending after runtime release.`)
    }
  }

  export class OutcomeUnknownError extends Error {
    constructor(readonly attemptID: string) {
      super(`Tool execution ${attemptID} has an unknown outcome and must be reconciled before retry.`)
    }
  }

  export class ExecutionAlreadySucceededError extends Error {
    constructor(
      readonly requestID: string,
      readonly attemptID: string,
      readonly toolPartID?: string,
    ) {
      super(`Tool execution ${attemptID} already succeeded; its result belongs to the canonical Session ToolPart.`)
      this.name = "ExecutionAlreadySucceededError"
    }
  }

  export class StaleContinuationError extends Error {
    constructor(
      readonly requestID: string,
      message?: string,
    ) {
      super(message ? `Permission continuation is stale: ${message}` : "Permission continuation is stale.")
      this.name = "StaleContinuationError"
    }
  }
}
