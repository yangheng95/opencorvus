import { sessionExecution } from "@/application/execution"
import { isDeepStrictEqual } from "node:util"
import { COMPUTER_PROTOCOL, computerSafetyChecks, type ComputerSafetyCheck } from "@/provider/computer-tool"
import { hasAutomaticReplyPublication, permissionAttemptIdentity as attemptID, permissionChoices as choices, readPermissionRequestFacts, PermissionLedgerIntegrityError, type PermissionRequestFacts } from "./ledger-facts"
import { Bus } from "@/bus"
import { EffectiveConfig } from "@/config/effective"
import { TaskRootActivationSupersededError } from "@/engine/task-root-ingress-integrity"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { Instance, type ProjectDeletionAdmission } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Database, NotFoundError, and, asc, desc, eq, inArray, or, sql } from "@/storage/db"
import { alias } from "drizzle-orm/sqlite-core"
import { fn } from "@opencorvus-ai/util/fn"
import { awaitWithAbort } from "@/util/abort"
import { Lock } from "@/util/lock"
import { AwaitTimeoutError, withTimeout } from "@/util/await-with-timeout"
import { InteractionUserInput } from "@/memory/interaction-user-input"
import { permissionDescriptor, readAttachmentRuleScope } from "./invocation"
import { PermissionExecutionResultTable, PermissionLedgerTable, PermissionPolicyTable } from "./permission.sql"
import { resultFromDurable } from "./execution-result"
import { SessionTable, MessageTable, ToolPartRequestTable, ToolPartOutcomeTable } from "@/session/session.sql"
import { SessionEventLog } from "@/session/event-log"
import { ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { acquireControlLeaseInTransaction, currentControlLeaseInTransaction, releaseControlLeaseInTransaction, sameControlLeaseAuthority } from "@/engine/control-lease"
import { joinProcessLiveness, observeProcessLiveness, ProcessLivenessOwnerUnavailableError } from "@/engine/process-liveness"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { PermissionPolicyRules } from "./policy-rules"
import { DeclarativeHooks } from "@/hooks"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { permissionRequestOwnerBelongsToProject } from "./project-authority"
import type { SessionLoop } from "@/session/loop"
import { assertSessionDeletionAdmissionInTransaction, SessionDeletionRuntimeNotSettledError } from "@/session/deletion-cleanup"
import { Request, type Waiter, Event, PermissionPausedError, type InvocationIdentity, Mode, log, Decision, StaleContinuationError, RejectedError, exactContinuation, OutcomeUnknownError, ExecutionAlreadySucceededError, executionContext, Reply, Resolution, UserReply, Reconciliation } from "./authority-contracts"
import { decisionFor, settlePendingTerminationInTransaction, type LedgerRow, readInvocationFacts, activeGrant, requestFromRow, appendEvent, settleDecisionInTransaction, staleFor, rowBase, appendPermissionDecisionEventInTransaction, assertAttemptIdentity, requestFacts, activeGrantRequest } from "./authority-ledger"
import { policyRevision, type InvocationPolicy, automaticDecision, pendingComputerChecks, requiresExplicitSandboxEscalationApproval, requestID, isWorkspaceAutoAdmitted, ledgerEventID } from "./authority-policy"
import { assertSessionDeletionDeadline, awaitExecutionSettlement, executionFailureText, abandonEffectLease, executeUnderEffectLease, currentTaskForAttempt, appendEffectOutcome, completeExecution, readEffectLease } from "./authority-effects"


type SessionLoopContinuationOutcome = SessionLoop.PermissionContinuationOutcome
export let afterSessionDeletionBatchSelectedForTest:
  | ((input: { sessionIDs: readonly string[]; requestIDs: readonly string[] }) => void | Promise<void>)
  | undefined
let afterAuthorizationBeforeExecutionStartForTest:
  | ((request: Request) => void | Promise<void>)
  | undefined
const MAX_RECORDED_POLICY_SESSIONS = 1_024
const state = createInstanceState(
  async () => {
    reconcileInterruptedAttempts()
    const waiters = new Map<string, Set<Waiter>>()
    const recordedPolicySessions = new Set<string>()
    const projectID = Instance.project.id
    const unsubscribe = Bus.subscribe(Event.Terminated, ({ properties }) => {
      if (properties.projectID !== projectID || !waiters.has(properties.requestID)) return
      const settled = decisionFor(properties.requestID)
      if (settled?.id !== properties.ledgerEventID || settled.event_type !== properties.status) return
      releaseWaiters(waiters, properties.requestID)
    })
    let stopPeer: (() => void) | undefined
    function updatePeerWatch() {
      if (!waiters.size) {
        stopPeer?.()
        stopPeer = undefined
        return
      }
      stopPeer ??= SessionEventLog.subscribeExternalDatabaseWake(() => {
        if (!waiters.size) return
        try {
          // A peer commit is only a wake signal. Each caller still reads
          // its canonical authority before continuing.
          const slots = Database.use(db => db.select({ id: PermissionLedgerTable.decision_slot })
            .from(PermissionLedgerTable)
            .where(inArray(PermissionLedgerTable.decision_slot, [...waiters.keys()])).all())
          for (const { id } of slots) if (id) releaseWaiters(waiters, id)
        } catch (error) {
          const failure = error instanceof Error ? error : new Error(String(error))
          for (const id of waiters.keys()) releaseWaiters(waiters, id, failure)
        }
      })
    }
    return { waiters, recordedPolicySessions, unsubscribe, updatePeerWatch }
  },
  async (current) => {
    current.unsubscribe()
    for (const id of current.waiters.keys()) releaseWaiters(current.waiters, id, new PermissionPausedError(id))
    current.updatePeerWatch()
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

async function policyForSession(
  input: InvocationIdentity,
  mode: Mode,
): Promise<{ mode: Mode; revision: string }> {
  // Only the initial audit row is cached. Each invocation uses its owner's
  // current effective session mode, including changes since the first call.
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

export async function settlePendingTermination(
  request: Request,
  status: "cancelled" | "stale",
  extra: Partial<typeof PermissionLedgerTable.$inferInsert>,
  owner = { projectID: Instance.project.id, directory: Instance.directory },
) {
  const result = Database.immediateTransaction((db) => settlePendingTerminationInTransaction(
    db, request, status, extra, owner, "caller",
  ))
  if (result.publication) await Bus.deliverIfActive(result.publication)
  return result
}

function releaseWaiters(registry: Map<string, Set<Waiter>>, requestID: string, error?: Error): number {
  const waiters = registry.get(requestID)
  if (!waiters) return 0
  registry.delete(requestID)
  for (const wake of waiters) wake(error)
  return waiters.size
}

export function permissionSessionOwner(request: Request) {
  return Database.use((db) => db
    .select({ projectID: SessionTable.project_id, directory: SessionTable.directory })
    .from(SessionTable)
    .where(and(eq(SessionTable.id, request.sessionID), eq(SessionTable.project_id, request.projectID)))
    .get())
}

export async function releaseDecisionWaiters(
  request: Request,
  owner = permissionSessionOwner(request),
  projectDeletionAdmission?: ProjectDeletionAdmission,
): Promise<number> {
  // Decisions are project-wide, but the suspended invocation belongs to a directory.
  if (!owner) return 0
  const released = await Instance.tryProvideActive({
    directory: owner.directory,
    admission: "identity",
    projectDeletionAdmission,
    fn: async () => {
      if (Instance.project.id !== owner.projectID) throw new Error(`Permission ${request.id} Project changed`)
      return releaseWaiters((await state()).waiters, request.id)
    },
  })
  return released ?? 0
}

async function deliverDecision(publication: Bus.Publication | undefined, pending?: Request) {
  let released = 0
  try {
    if (publication) await publication.retry()
  } finally {
    // The decision is committed even if an observer fails during delivery.
    if (pending) released = await releaseDecisionWaiters(pending)
  }
  return released
}

export async function awaitWithinSessionDeletionDeadline<T>(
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

async function waitForDecision(request: Request, signal?: AbortSignal): Promise<void> {
  const projectDir = Instance.directory
  const { waiters, updatePeerWatch } = await state()
  signal?.throwIfAborted()
  const waiting = Promise.withResolvers<Error | undefined>()
  const siblings = waiters.get(request.id) ?? new Set<Waiter>()
  siblings.add(waiting.resolve)
  waiters.set(request.id, siblings)
  try {
    updatePeerWatch()
    if (decisionFor(request.id)) return
    await Bus.publish(Event.Asked, request)
    if (!decisionFor(request.id)) notifyPermissionRequest(request, projectDir)
    const error = await awaitWithAbort(waiting.promise, signal)
    if (error) throw error
  } finally {
    siblings.delete(waiting.resolve)
    if (!siblings.size && waiters.get(request.id) === siblings) waiters.delete(request.id)
    updatePeerWatch()
  }
}

async function checkPermissionRequest(request: Request, abortSignal?: AbortSignal): Promise<string | undefined> {
  return dispatchLifecycleHook({
    name: "permission.request",
    projectDir: Instance.directory,
    input: {
      abortSignal,
      sessionID: request.sessionID,
      toolName: request.toolName,
      toolCallID: request.toolCallID,
      summary: request.summary,
      args: structuredClone(request.scope),
    },
    output: {},
  }).then(() => undefined, (hookError) => {
    if (hookError instanceof DeclarativeHooks.DeclarativeHookBlockedError) return hookError.message
    log.warn("permission.request declarative hook failed", {
      requestID: request.id,
      error: hookError instanceof Error ? hookError.message : String(hookError),
    })
  })
}

function notifyPermissionRequest(request: Request, projectDir: string) {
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
}

function publishAutomaticReply(request: Request, actorID: string, decision: Decision) {
  if (actorID === "full-access-policy" || actorID === "workspace-auto-policy") return
  return Bus.publishOwnedInTransaction(Event.Replied, {
    sessionID: request.sessionID, requestID: request.id, decision, actorID, autoReply: true,
  })
}

async function authorize(
  candidate: Request,
  policy: InvocationPolicy,
  signal?: AbortSignal,
): Promise<{ request: Request; authority: LedgerRow }> {
  let publication: Bus.Publication | undefined
  let pending: Request | undefined
  const decide = (checked?: { denial?: string }) => Database.immediateTransaction(db => {
    signal?.throwIfAborted()
    const facts = readInvocationFacts(db, candidate)
    let request = facts?.request ?? candidate
    if (facts?.retirement?.decision_slot === null && (!facts.start || request.mode !== "full_access"))
      throw new StaleContinuationError(request.id, facts.retirement.reason ?? undefined)
    if (facts?.authority) return { request, authority: facts.authority }

    const automatic = automaticDecision(request.mode, policy)
    const hookDenial = !facts && checked?.denial
    const grant = !automatic && !hookDenial && !policy.computerApproval && policy.rule.decision !== "ask" ? activeGrant(db, request) : undefined
    if (!facts) {
      // A requested row is immediately actionable by other processes. Publish
      // it only after the synchronous hooks have finished, or with a decision.
      if (!automatic && !grant && !checked) return
      // Persisted scope omits undefined fields. Asked and the executing
      // owner must carry the same canonical request seen by recovery.
      request = requestFromRow(appendEvent(request, "requested", {
        metadata: { choices: request.choices, projectGrantEligible: request.projectGrantEligible },
      }))
    }

    const proposal = hookDenial ? {
      event_type: "denied" as const, actor_id: "permission-request-hook", decision_scope: "invocation" as const,
      reason: hookDenial,
    } : automatic ?? (grant && {
      event_type: "grant_used" as const, source_event_id: grant.id, decision_scope: grant.decision_scope,
      actor_id: "saved-grant-policy",
    })
    if (!proposal) return { request, authority: undefined }
    const { event_type, ...details } = proposal
    const { settled, won, decision } = settleDecisionInTransaction(db, request, event_type, details)
    if (won) {
      pending = facts?.request
      publication = publishAutomaticReply(request, details.actor_id, decision)
    }
    return { request, authority: settled }
  })

  // Serialize only admission for this identity. Never hold a transaction
  // during a hook, or the admission lock while waiting for a human reply.
  const reservation = Lock.reserveWrite(`permission-request:${candidate.id}`)
  let admission
  try {
    await awaitWithAbort(reservation.acquired, signal)
    admission = decide() ?? decide({ denial: await checkPermissionRequest(candidate, signal) })
  } finally {
    reservation.cancel()
  }
  if (!admission) throw new PermissionLedgerIntegrityError("request_owner_missing", candidate.id)
  if (publication || pending) await deliverDecision(publication, pending)
  const { request } = admission
  if (!admission.authority) await waitForDecision(request, signal)
  const authority = admission.authority ?? decisionFor(request.id)
  if (!authority) throw new Error(`Permission request ${request.id} resumed without a durable decision`)
  if (authority.event_type === "cancelled" || authority.event_type === "stale")
    throw new RejectedError(request.id, authority.reason ?? undefined, authority.event_type)
  if (authority.event_type === "denied") {
    const automatic = Database.use(db => hasAutomaticReplyPublication(db, request, authority, "deny"))
    throw new RejectedError(request.id, authority.reason ?? undefined, automatic ? "automatic" : "operator")
  }
  return { request, authority }
}

export async function authorizeAndExecute<T>(
  input: InvocationIdentity, execute: (approved: ComputerSafetyCheck[]) => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted()
  let approved: ComputerSafetyCheck[] = []
  const run = () => {
    signal?.throwIfAborted()
    return execute(approved)
  }
  if (input.projectID !== Instance.project.id) {
    throw new Error(
      `Permission invocation project ${input.projectID} does not match active project ${Instance.project.id}`,
    )
  }
  // The execution directory determines path scope, but the Session owner supplies policy.
  const currentConfig = await EffectiveConfig.effective({
    sessionID: input.sessionID,
    expectedProjectID: input.projectID,
  })
  const descriptor = await permissionDescriptor(input, currentConfig)
  signal?.throwIfAborted()
  if (!descriptor) {
    if (currentConfig.permission_rules?.deny?.length) {
      const deniedCheck = await PermissionPolicyRules.evaluatePermissionRules(
        { deny: currentConfig.permission_rules.deny },
        {
          toolName: input.toolName,
          args: input.args,
          scope: input.providerKind === "builtin" && (input.toolName === "read" || input.toolName === "vision_inspect")
            ? await readAttachmentRuleScope(input.args)
            : undefined,
          workspaceRoot: Instance.directory,
        },
      )
      signal?.throwIfAborted()
      if (deniedCheck.decision === "deny") {
        throw new RejectedError(input.toolCallID, deniedCheck.reason, "automatic")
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
    return run()
  }
  const policy = await policyForSession(input, Mode.parse(currentConfig.permission_mode))
  const ruleOutcome = currentConfig.permission_rules
    ? await PermissionPolicyRules.evaluatePermissionRules(currentConfig.permission_rules, {
        toolName: descriptor.toolName,
        args: input.args,
        scope: descriptor.scope,
        workspaceRoot: Instance.directory,
      })
    : { decision: "none" as const }
  const escalationRequiresApproval = requiresExplicitSandboxEscalationApproval(descriptor, policy.mode, currentConfig, ruleOutcome)
  const pending = pendingComputerChecks(descriptor)
  const effectiveMode: Mode = escalationRequiresApproval || pending.length ? "ask" : policy.mode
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
    signal?.throwIfAborted()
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
  const invocationPolicy: InvocationPolicy = {
    computerApproval: pending.length > 0,
    rule: ruleOutcome,
    escalationRequiresApproval,
    workspaceAutoAdmitted: ruleOutcome.decision === "none" &&
      isWorkspaceAutoAdmitted(request, { config: currentConfig, escalationRequiresApproval }),
  }
  const automatic = automaticDecision(request.mode, invocationPolicy)

  // Fresh inline decisions commit their complete audit in one transaction.
  // Protocol tasks and exact recovery retain the durable execution path.
  if (
    automatic &&
    !expectedRequestID &&
    (request.scope.resource as Record<string, unknown>).protocol !== COMPUTER_PROTOCOL &&
    !input.requiresMcpExecutionContext &&
    request.providerKind !== "mcp" &&
    request.providerKind !== "mcp_app"
  ) {
    let publication: Bus.Publication | undefined
    const fastOutcome = Database.immediateTransaction((db) => {
      // Match durable admission. Preparation is asynchronous and an inline
      // retirement permanently consumes this invocation even before run().
      signal?.throwIfAborted()
      const existing = db
        .select({ id: PermissionLedgerTable.id })
        .from(PermissionLedgerTable)
        .where(and(eq(PermissionLedgerTable.request_id, request.id), eq(PermissionLedgerTable.event_type, "requested")))
        .get()
      // Re-reading a local observation is the only repeatable inline operation.
      if (existing && request.effectClass === "read_local" && automatic.event_type === "allowed_once") {
        const facts = readPermissionRequestFacts(db, request.id)
        if (facts?.authority && !facts.start && facts.decision === "allow_once" &&
          facts.retirement?.source_event_id === facts.authority.id) {
          return { kind: "allowed" as const }
        }
      }
      if (existing) return { kind: "existing" as const }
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
      const row = { ...automatic, id: ledgerEventID(), request_id: request.id, decision_slot: request.id, time_created: now }
      db.insert(PermissionLedgerTable).values(row).run()
      const decision = automatic.event_type === "denied" ? "deny" : "allow_once"
      appendPermissionDecisionEventInTransaction(db, request, row, decision)
      publication = publishAutomaticReply(request, automatic.actor_id, decision)
      if (automatic.event_type === "denied") return { kind: "denied" as const, reason: automatic.reason }
      const source = automatic.actor_id === "permission-rule-policy" ? "Permission rule"
        : automatic.actor_id === "workspace-auto-policy" ? "Workspace-auto" : "Full-access"
      db.insert(PermissionLedgerTable).values({
        id: ledgerEventID(), request_id: request.id, event_type: "stale", source_event_id: row.id,
        reason: `${source} inline execution admitted without blocking continuation`, time_created: now,
      }).run()
      return { kind: "allowed" as const }
    })
    if (publication) await publication.retry()
    if (fastOutcome.kind === "denied") throw new RejectedError(request.id, fastOutcome.reason, "automatic")
    if (fastOutcome.kind === "allowed") return run()
  }

  const attempt = attemptID(request.id)
  assertAttemptIdentity(request, attempt)
  const { request: owner, authority } = await authorize(request, invocationPolicy, signal)
  request = owner
  if (pending.length) {
    const receipt = computerSafetyChecks.safeParse(authority.metadata?.acknowledgedSafetyChecks)
    if (authority.event_type !== "allowed_once" || authority.decision_scope !== "invocation" ||
        authority.request_id !== request.id || !receipt.success || !isDeepStrictEqual(receipt.data, pending)) {
      throw new RejectedError(request.id, "Missing exact user approval for computer safety checks", "automatic")
    }
    approved = receipt.data
  }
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
    let lease = existingStart ? undefined : Database.immediateTransaction((db) => {
      readInvocationFacts(db, request)
      assertAttemptIdentity(request, attempt)
      const decision = db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.id, authority.id)).get()
      if (!decision || decision.request_id !== request.id)
        throw new Error(`Permission execution ${attempt} lost its canonical authorization`)
      const started = db.select().from(PermissionLedgerTable).where(and(
        eq(PermissionLedgerTable.attempt_id, attempt), eq(PermissionLedgerTable.event_type, "execution_started"),
      )).get()
      if (started) return
      if (currentControlLeaseInTransaction(db, "effect", attempt))
        throw new ProcessLivenessOwnerUnavailableError(`Permission execution ${attempt} has an effect lease without its canonical start`)
      processOwner.assertOwnedInTransaction(db, processOwner.occurrenceID)
      const acquired = acquireControlLeaseInTransaction(db, {
        target: "effect", targetID: attempt, ownerOccurrenceID: processOwner.occurrenceID,
        now: Date.now(), leaseMilliseconds: 120_000,
      })
      if (!acquired.acquired) throw new Error(`Permission execution ${attempt} effect admission changed inside its transaction`)
      appendEvent(request, "execution_started", { attempt_id: attempt, source_event_id: authority.id })
      return { id: acquired.lease.id, ownerOccurrenceID: processOwner.occurrenceID, targetID: attempt }
    })
    const recovering = !lease
    if (!lease) {
      const settled = await awaitExecutionSettlement(attempt, { owner: processOwner, signal })
      if ("outcome" in settled) {
        const { event_type, reason } = settled.outcome
        if (event_type === "outcome_unknown") throw new OutcomeUnknownError(attempt)
        if (event_type === "execution_failed") {
          const detail = reason ? ` ${executionFailureText(reason)}` : ""
          throw new Error(`Permission execution ${attempt} failed.${detail}`)
        }
        if (event_type !== "execution_succeeded")
          throw new PermissionLedgerIntegrityError("execution_outcome_invalid", request.id, [settled.outcome.id])
        const stored = Database.use(db => db.select().from(PermissionExecutionResultTable)
          .where(eq(PermissionExecutionResultTable.attempt_id, attempt)).get())
        if (!stored) throw new ExecutionAlreadySucceededError(request.id, attempt, input.toolPartID)
        return resultFromDurable<T>(stored.result)
      }
      lease = settled.lease
      if (signal?.aborted) {
        abandonEffectLease(lease)
        throw signal.reason
      }
    }
    const execution = { request, lease, active: true, recovering, mcpResultReceived: false }
    let result: T
    try {
      result = await executeUnderEffectLease(lease, () => executionContext.run(execution, run))
    } catch (error) {
      const task = currentTaskForAttempt(attempt)
      // A completed remote task can still be waiting for tasks/result.
      if (task && !execution.mcpResultReceived && task.status !== "failed" && task.status !== "cancelled") {
        abandonEffectLease(lease)
        throw error
      }
      appendEffectOutcome(request, lease, error)
      throw error
    } finally {
      execution.active = false
    }
    // A persistence failure here leaves a start without an outcome. Recovery
    // records outcome_unknown; it must not rewrite an effect that already ran
    // as execution_failed.
    return completeExecution(request, lease, result)
  } finally {
    processOwner.release()
  }
}

async function replyValidated(input: Reply & { userInput?: InteractionUserInput }) {
  const facts = Database.use(db => readPermissionRequestFacts(db, input.requestID))
  if (!facts) throw new NotFoundError({ message: `Permission request not found: ${input.requestID}` })
  const { request, requested } = facts
  if (request.projectID !== Instance.project.id) {
    throw new PermissionLedgerIntegrityError("request_owner_conflict", request.id, [requested.id], "project_id")
  }
  if (!request.choices.includes(input.decision)) {
    throw new Error(`Permission decision ${input.decision} is not eligible for request ${input.requestID}`)
  }
  const eventType =
    input.decision === "deny" ? "denied" : input.decision === "allow_once" ? "allowed_once" : "grant_created"
  const pending = pendingComputerChecks(request)
  if (pending.length && input.decision !== "deny" && (!input.userInput || input.autoReply || input.decision !== "allow_once")) {
    throw new RejectedError(request.id, "Computer safety checks require a direct user reply", "automatic")
  }
  let publication: Bus.Publication | undefined
  const { settled, won, decision } = Database.immediateTransaction(db => {
    const result = settleDecisionInTransaction(db, request, eventType, {
      decision_scope: input.decision === "allow_task" ? "task" : input.decision === "allow_project" ? "project" : "invocation",
      actor_id: input.actorID, reason: input.message,
      ...(pending.length && eventType === "allowed_once" ? { metadata: { acknowledgedSafetyChecks: pending } } : {}),
    })
    if (result.won) {
      publication = Bus.publishOwnedInTransaction(Event.Replied, {
        sessionID: request.sessionID, requestID: request.id, decision: result.decision,
        actorID: input.actorID, autoReply: input.userInput ? false : input.autoReply,
        ...(input.userInput ? { userInput: input.userInput } : {}),
      })
    }
    return result
  })
  const waiterCount = await deliverDecision(publication, request)
  if (won && decision !== "deny" && waiterCount === 0) {
    await resumeRequest(request)
  }
  return Resolution.parse({ request, decision, eventID: settled.id })
}

export const reply = fn(Reply, replyValidated)
export const replyUser = fn(UserReply, async (input) => replyValidated({ ...input, autoReply: false }))

function requireRequestFacts(requestID: string): PermissionRequestFacts {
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
  const rows = Database.use((db) => db.select().from(PermissionLedgerTable).where(and(
    eq(PermissionLedgerTable.event_type, "requested"),
    eq(PermissionLedgerTable.project_id, input.projectID),
    input.requestID === undefined ? undefined : eq(PermissionLedgerTable.request_id, input.requestID),
    input.sessionID === undefined ? undefined : eq(PermissionLedgerTable.session_id, input.sessionID),
    input.messageID === undefined ? undefined : eq(PermissionLedgerTable.message_id, input.messageID),
    input.taskID === undefined ? undefined : eq(PermissionLedgerTable.task_id, input.taskID),
    candidates === "pending" ? pending : undefined,
    candidates === "recoverable" ? or(pending, sql`NOT EXISTS (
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

function pendingOrRequestedRequest(requestIDValue: string): Request | undefined {
  return Database.use(db => readPermissionRequestFacts(db, requestIDValue)?.request)
}

export async function resumeRequest(request: Request): Promise<SessionLoopContinuationOutcome> {
  return sessionExecution.get().resumePermission(request)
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
      const facts = requestFacts(row)
      if (facts.authority && !continuationReady(facts)) continue
      const outcome = db.select({ id: ToolPartOutcomeTable.id }).from(ToolPartRequestTable)
        .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
        .where(and(eq(ToolPartRequestTable.message_id, input.messageID),
          eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.callID')`, row.tool_call_id!),
          eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`, row.tool_name!))).get()
      if (!outcome) continue
      const { request } = facts
      if (facts.authority) {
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

function continuationReady(facts: PermissionRequestFacts): boolean {
  if (facts.retirement || !facts.authority || facts.decision === "deny") return false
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
    if (!continuationReady(facts)) {
      if (facts.retirement || staleFor(facts.request.id)) outcome.retired++
      continue
    }
    replayed++
    outcome[await recoverContinuation(facts.request)]++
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

function terminateGrant(grantID: string, actorID: string, action: { type: "revoked" } | { type: "expired"; reason: string }) {
  Database.immediateTransaction(db => {
    const grant = db.select().from(PermissionLedgerTable).where(and(
      eq(PermissionLedgerTable.id, grantID),
      eq(PermissionLedgerTable.event_type, "grant_created"),
      permissionRequestOwnerBelongsToProject(Instance.project.id),
    )).get()
    if (!grant) throw new NotFoundError({ message: `Permission grant not found: ${grantID}` })
    const request = activeGrantRequest(db, grant)
    if (!request) return
    appendEvent(request, action.type, {
      source_event_id: grant.id,
      actor_id: actorID,
      ...(action.type === "expired" ? { reason: action.reason } : {}),
    })
  })
}

export async function revoke(grantID: string, actorID = "local-operator"): Promise<void> {
  terminateGrant(grantID, actorID, { type: "revoked" })
}

export async function expire(grantID: string, reason: string, actorID = "system"): Promise<void> {
  terminateGrant(grantID, actorID, { type: "expired", reason })
}

export async function settleStale(requestIDValue: string, reason: string, actorID = "system"): Promise<Resolution> {
  const { request, authority, decision } = requireRequestFacts(requestIDValue)
  if (authority) return Resolution.parse({ request, decision, eventID: authority.id })
  const result = await settlePendingTermination(request, "stale", {
    decision_scope: "invocation",
    actor_id: actorID,
    reason,
  })
  await releaseDecisionWaiters(request)
  return Resolution.parse({ request, decision: result.decision, eventID: result.settled.id })
}

export const reconcileExecution = fn(Reconciliation, async (input) =>
  Database.immediateTransaction(db => {
    const unknown = db.select().from(PermissionLedgerTable).where(and(
      eq(PermissionLedgerTable.outcome_slot, input.attemptID),
      eq(PermissionLedgerTable.event_type, "outcome_unknown"),
      permissionRequestOwnerBelongsToProject(Instance.project.id),
    )).get()
    if (!unknown) throw new NotFoundError({ message: `Unknown permission execution outcome not found: ${input.attemptID}` })
    const { request, rows } = requestFacts(unknown)
    const recorded = rows.find(row => row.event_type === "execution_reconciled" && row.source_event_id === unknown.id)
    return recorded ?? appendEvent(request, "execution_reconciled", {
      attempt_id: input.attemptID,
      source_event_id: unknown.id,
      actor_id: input.actorID,
      reason: input.reason,
      metadata: { outcome: input.outcome },
    })
  }),
)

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
        if (!sameControlLeaseAuthority(current, observed)) return false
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
