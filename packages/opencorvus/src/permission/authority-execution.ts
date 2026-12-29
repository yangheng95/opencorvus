import { requireRequestFacts, pendingOrRequestedRequest, resumeRequest } from "./authority-continuations"
import { existsSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"
import { COMPUTER_PROTOCOL, computerSafetyChecks, type ComputerSafetyCheck } from "@/provider/computer-tool"
import { hasAutomaticReplyPublication, permissionAttemptIdentity as attemptID, permissionChoices as choices, readPermissionRequestFacts, PermissionLedgerIntegrityError } from "./ledger-facts"
import { Bus } from "@/bus"
import { EffectiveConfig } from "@/config/effective"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { Instance } from "@/project/instance"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Filesystem } from "@/util/filesystem"
import { Database, NotFoundError, and, asc, eq, inArray, sql } from "@/storage/db"
import { fn } from "@opencorvus-ai/util/fn"
import { awaitWithAbort } from "@/util/abort"
import { Lock } from "@/util/lock"
import { InteractionUserInput } from "@/memory/interaction-user-input"
import { authorizedShell, permissionDescriptor, readAttachmentRuleScope } from "./invocation"
import { PermissionExecutionResultTable, PermissionLedgerTable } from "./permission.sql"
import { resultFromDurable } from "./execution-result"
import { acquireControlLeaseInTransaction, currentControlLeaseInTransaction } from "@/engine/control-lease"
import { joinProcessLiveness, observeProcessLiveness, ProcessLivenessOwnerUnavailableError } from "@/engine/process-liveness"
import { MessageTable, ToolPartOutcomeTable, ToolPartRequestTable } from "@/session/session.sql"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { PermissionPolicyRules } from "./policy-rules"
import { permissionRequestOwnerBelongsToProject } from "./project-authority"
import { assertSessionDeletionAdmissionInTransaction, SessionDeletionRuntimeNotSettledError } from "@/session/deletion-cleanup"
import { Request, Event, PermissionDecisionIneligibleError, type InvocationIdentity, Mode, StaleContinuationError, RejectedError, exactContinuation, OutcomeUnknownError, ExecutionAlreadySucceededError, executionContext, Reply, Resolution, UserReply, Reconciliation } from "./authority-contracts"
import { decisionFor, type LedgerRow, readInvocationFacts, activeGrant, requestFromRow, appendEvent, settleDecisionInTransaction, settlePendingTerminationInTransaction, recordNestedOwnerInTransaction, staleFor, rowBase, appendPermissionDecisionEventInTransaction, assertAttemptIdentity, requestFacts } from "./authority-ledger"
import { policyRevision, type InvocationPolicy, automaticDecision, pendingComputerChecks, requiresExplicitSandboxEscalationApproval, assertSandboxAllowsPermissionDescriptor, requestID, isWorkspaceAutoAdmitted, ledgerEventID } from "./authority-policy"
import { awaitExecutionSettlement, executionFailureText, abandonEffectLease, executeUnderEffectLease, currentTaskForAttempt, appendEffectOutcome, completeExecution } from "./authority-effects"
import { policyForSession, settlePendingTermination, hasLiveWaiter, permissionSessionOwner, releaseDecisionWaiters, deliverDecision, waitForDecision, checkPermissionRequest, publishAutomaticReply } from "./authority-waiters"

export { settlePendingTermination, permissionSessionOwner, releaseDecisionWaiters, awaitWithinSessionDeletionDeadline, reconcileInterruptedAttempts } from "./authority-waiters"

export let afterSessionDeletionBatchSelectedForTest:
  | ((input: { sessionIDs: readonly string[]; requestIDs: readonly string[] }) => void | Promise<void>)
  | undefined
let afterAuthorizationBeforeExecutionStartForTest:
  | ((request: Request) => void | Promise<void>)
  | undefined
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
  const run = (owner?: Request) => {
    signal?.throwIfAborted()
    return owner?.providerKind === "builtin" && owner.toolName === "bash"
      ? authorizedShell.run(owner, () => execute(approved))
      : execute(approved)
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
  const taskID = taskIDForSession(input.sessionID)
  await assertSandboxAllowsPermissionDescriptor(descriptor, input.args, currentConfig, {
    sessionID: input.sessionID, taskID,
  })
  signal?.throwIfAborted()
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
  let request = Request.parse({
    id: requestID(input, descriptor),
    projectID: input.projectID,
    taskID,
    sessionID: input.sessionID,
    messageID: input.messageID,
    toolCallID: input.toolCallID,
    ...(input.parentToolCallID && input.parentToolName
      ? { parentToolCallID: input.parentToolCallID, parentToolName: input.parentToolName }
      : {}),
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
      recordNestedOwnerInTransaction(db, request, now)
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
    if (fastOutcome.kind === "allowed") return run(request)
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
    let lease = Database.immediateTransaction((db) => {
      const facts = readInvocationFacts(db, request)
      assertAttemptIdentity(request, attempt)
      if (!facts || facts.authority?.id !== authority.id || facts.decision === "deny")
        throw new StaleContinuationError(request.id, "Execution lost its canonical authorization")
      // A concurrent first start owns settlement, including protocol task recovery.
      if (facts.start) return
      // Enforce live explicit deny rules before starting any pre-approved or restarted continuation.
      if (ruleOutcome.decision === "deny") {
        if (!facts.retirement) {
          appendEvent(request, "stale", {
            source_event_id: authority.id,
            reason: ruleOutcome.reason,
          })
        }
        throw new RejectedError(request.id, ruleOutcome.reason, "automatic")
      }
      if (facts.retirement) throw new StaleContinuationError(request.id, facts.retirement.reason ?? undefined)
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
      result = await executeUnderEffectLease(lease, () => executionContext.run(execution, () => run(request)))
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

async function replyValidated(input: Reply & { userInput?: InteractionUserInput }): Promise<Resolution> {
  const facts = Database.use(db => readPermissionRequestFacts(db, input.requestID))
  if (!facts) throw new NotFoundError({ message: `Permission request not found: ${input.requestID}` })
  const { request, requested } = facts
  if (request.projectID !== Instance.project.id) {
    throw new PermissionLedgerIntegrityError("request_owner_conflict", request.id, [requested.id], "project_id")
  }
  const owner = permissionSessionOwner(request)
  if (
    owner &&
    Filesystem.resolve(owner.directory) !== Filesystem.resolve(Instance.directory) &&
    existsSync(owner.directory)
  ) {
    return runWithInitializedIndependentProject({
      directory: owner.directory,
      fn: () => replyValidated(input),
    })
  }
  if (!request.choices.includes(input.decision)) {
    throw new PermissionDecisionIneligibleError({
      requestID: input.requestID,
      decision: input.decision,
      eligibleChoices: [...request.choices],
      message: `Permission decision ${input.decision} is not eligible for request ${input.requestID}`,
    })
  }
  const pending = pendingComputerChecks(request)
  if (pending.length && input.decision !== "deny" && (!input.userInput || input.autoReply || input.decision !== "allow_once")) {
    throw new RejectedError(request.id, "Computer safety checks require a direct user reply", "automatic")
  }
  let liveDenyReason: string | undefined
  const alreadySettled = Boolean(facts.authority || facts.retirement)
  if (!alreadySettled && input.decision !== "deny") {
    const currentConfig = await EffectiveConfig.effective({
      sessionID: request.sessionID,
      expectedProjectID: request.projectID,
    })
    if (currentConfig.permission_rules?.deny?.length) {
      const denyOutcome = await PermissionPolicyRules.evaluatePermissionRules(
        { deny: currentConfig.permission_rules.deny },
        {
          toolName: request.toolName,
          args: undefined,
          scope: request.scope,
          workspaceRoot: Instance.directory,
        },
      )
      if (denyOutcome.decision === "deny") {
        liveDenyReason = denyOutcome.reason
      }
    }
  }
  const eventType =
    liveDenyReason || input.decision === "deny"
      ? "denied"
      : input.decision === "allow_once"
        ? "allowed_once"
        : "grant_created"
  const effectiveActorID = liveDenyReason ? "permission-rule-policy" : input.actorID
  const effectiveReason = liveDenyReason ?? input.message
  const effectiveAutoReply = liveDenyReason ? true : input.userInput ? false : input.autoReply
  const effectiveDecisionScope = liveDenyReason
    ? "invocation"
    : input.decision === "allow_task"
      ? "task"
      : input.decision === "allow_project"
        ? "project"
        : "invocation"
  const nestedParent =
    request.parentToolCallID && request.parentToolName
      ? { toolCallID: request.parentToolCallID, toolName: request.parentToolName }
      : undefined
  const nestedOwnerSession = nestedParent ? permissionSessionOwner(request) : undefined
  const nestedLiveWaiter = nestedParent ? await hasLiveWaiter(request, nestedOwnerSession) : false

  let publication: Bus.Publication | undefined
  let settledNestedStale = false
  const { settled, won, decision } = Database.immediateTransaction(db => {
    if (nestedParent) {
      const parentMessage = db
        .select({ data: MessageTable.data })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, request.messageID), eq(MessageTable.session_id, request.sessionID)))
        .get()
      const parentMessageCompleted = (parentMessage?.data as { time?: { completed?: number } } | undefined)?.time?.completed !== undefined
      const parentOutcome = db
        .select({ id: ToolPartOutcomeTable.id })
        .from(ToolPartRequestTable)
        .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
        .where(
          and(
            eq(ToolPartRequestTable.message_id, request.messageID),
            eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.callID')`, nestedParent.toolCallID),
            eq(sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`, nestedParent.toolName),
          ),
        )
        .get()
      const promptOwner = SessionPromptOwner.currentInTransaction(db, request.sessionID)
      const promptAlive =
        Boolean(promptOwner) && observeProcessLiveness(promptOwner!.owner_occurrence_id) !== "dead_or_reused"
      if (parentMessageCompleted || parentOutcome || (!nestedLiveWaiter && !promptAlive)) {
        const terminated = settlePendingTerminationInTransaction(
          db,
          request,
          "stale",
          {
            decision_scope: "invocation",
            actor_id: "system",
            reason:
              "The parent run_script sandbox ended before this nested permission could be answered and cannot resume safely.",
          },
          nestedOwnerSession ?? { projectID: request.projectID, directory: Instance.directory },
          "caller",
        )
        publication = terminated.publication
        settledNestedStale = true
        return { settled: terminated.settled, won: terminated.won, decision: "deny" as const }
      }
    }
    const result = settleDecisionInTransaction(db, request, eventType, {
      decision_scope: effectiveDecisionScope,
      actor_id: effectiveActorID,
      reason: effectiveReason,
      ...(!liveDenyReason && pending.length && eventType === "allowed_once"
        ? { metadata: { acknowledgedSafetyChecks: pending } }
        : {}),
    })
    if (result.won) {
      publication = Bus.publishOwnedInTransaction(Event.Replied, {
        sessionID: request.sessionID,
        requestID: request.id,
        decision: result.decision,
        actorID: effectiveActorID,
        autoReply: effectiveAutoReply,
        ...(!liveDenyReason && input.userInput ? { userInput: input.userInput } : {}),
      })
    }
    return result
  })
  const waiterCount = await deliverDecision(publication, request)
  if (won && waiterCount === 0 && !settledNestedStale) {
    await resumeRequest(request, { backgroundLoop: true })
  }
  const outcomeStatus =
    settled.event_type === "cancelled" || settled.event_type === "stale" ? settled.event_type : "resolved"
  const resolution = Resolution.parse({
    request,
    decision,
    eventID: settled.id,
    outcomeStatus,
    ...(settled.reason ? { outcomeReason: settled.reason } : {}),
  })
  resolutionWon.set(resolution, won)
  return resolution
}

const resolutionWon = new WeakMap<Resolution, boolean>()

export const reply = fn(Reply, replyValidated)
export const replyUser = fn(UserReply, async (input) => replyValidated({ ...input, autoReply: false }))
export const replyWithOutcome = fn(Reply, async (input) => {
  const resolution = await replyValidated(input)
  return { resolution, won: resolutionWon.get(resolution) === true }
})
export const replyUserWithOutcome = fn(UserReply, async (input) => {
  const resolution = await replyValidated({ ...input, autoReply: false })
  return { resolution, won: resolutionWon.get(resolution) === true }
})

export {
  requireRequest,
  list,
  resumeRequest,
  resumeExactContinuation,
  retireMessageContinuations,
  approvedMessageContinuations,
  resumeApprovedContinuations,
} from "./authority-continuations"

export { history, grants, revoke, expire } from "./authority-grants"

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
