import z from "zod"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { randomUUID } from "node:crypto"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { parseModelReference } from "@/provider/model-ref"
import { Config } from "@/config/config"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import {
  assertSchedulerTargetOccurrenceAvailableInTransaction,
  renderSchedulerParticipantMessage,
  requireSchedulerDelivery,
  schedulerTargetOccurrenceIdentity,
  schedulerSourceBodyInTransaction,
  settleSchedulerDeliveryInTransaction,
} from "@/protocol/delivery"
import { EngineProtocol } from "@/engine/protocol"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MessageTable } from "@/session/session.sql"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { Database, and, eq } from "@/storage/db"
import { requireExecutableTask } from "@/engine/task"
import { EngineArtifactTable, EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { OperatorSteerRequestConflictError } from "@/engine/agent-coordination-errors"
import { requireTaskPackageRevisionBinding } from "@/engine/task-package-revision-binding"
import { appendTaskRewindClearedInTransaction } from "@/engine/rewind"
import { Event, AgentSessionOperatorSteerInput, TaskMessageInput } from "@/engine/model"
import {
  dispatchPersistedTaskLoop,
  requestTaskControlScanInBackground,
  persistTaskRootMessageIngressInTransaction,
} from "@/engine/task-root-ingress-delivery"
import { appendTaskAttachmentsInTransaction } from "@/engine/task-file-reference"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import {
  SchedulerDeliveryReference,
  type TaskOperatorMessageRequest,
  TaskRootMessageProvenance,
} from "@/protocol/task-root-message-schema"
import { getTaskRootMessageInTransaction } from "./task-root-message"
import {
  assertOperatorSteerCoordinationRequestReplay,
  createOperatorSteerCoordinationRequest,
  findAgentCoordinationRequest,
} from "@/engine/agent-coordination"
import { OperatorSteerTargetError } from "@/orchestrator/operator-steer"
import { projectPersistedTaskMessage } from "@/orchestrator/protocol/message-bridge"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { type TaskRow, projectTaskRowInTransaction } from "@/engine/store"
import { Identifier } from "@/id/id"
import type { AttachmentStore } from "@/storage/attachment-store"
import { TaskEmptyMessageError, TaskOperatorMessageRequestConflictError } from "./contracts"
import { taskCallerRequestAttachments, materializeApiAttachments } from "./inputs"
import { assertTaskRootSessionLineageInCurrentProject, buildTaskSessionMessageBundle, messageContext } from "./message-input"

type OperatorSteerAfterTargetHook = (input: { taskID: string; sessionID: string }) => void | Promise<void>
let operatorSteerAfterTargetHookForTest: OperatorSteerAfterTargetHook | undefined

export const OperatorSteerTestHooks = {
  replaceAfterTargetPreflight(hook: OperatorSteerAfterTargetHook): Disposable {
    if (operatorSteerAfterTargetHookForTest)
      throw new Error("Operator steer target-preflight hook is already installed")
    operatorSteerAfterTargetHookForTest = hook
    return {
      [Symbol.dispose]() {
        if (operatorSteerAfterTargetHookForTest === hook) operatorSteerAfterTargetHookForTest = undefined
      },
    }
  },
}

function isOperatorSteerTargetSessionKind(kind: string): boolean {
  return RuntimeTemplateRegistry.isWorkerSessionKind(kind)
}

async function resolveOperatorSteerTarget(input: { task: TaskRow; sessionID: string }): Promise<{
  session: Awaited<ReturnType<typeof Session.get>>
}> {
  await assertTaskRootSessionLineageInCurrentProject(input.task)
  const session = await Session.assertLineageInProject({
    sessionID: input.sessionID,
    projectID: input.task.project_id,
  })
  const owningTask = taskIDForSession(session.id)
  if (owningTask && owningTask !== input.task.id) {
    throw new OperatorSteerTargetError({
      message: `operatorSteerAgentSession: session ${session.id} belongs to task ${owningTask}, not ${input.task.id}.`,
      taskID: input.task.id,
      sessionID: session.id,
      reason: "foreign_task",
    })
  }
  if (input.task.session_id === session.id || session.kind === "root") {
    throw new OperatorSteerTargetError({
      message: `operatorSteerAgentSession: session ${session.id} is the task root; use the task message route for task-level operator input.`,
      taskID: input.task.id,
      sessionID: session.id,
      reason: "task_root",
    })
  }
  if (session.kind === "orchestrator") {
    throw new OperatorSteerTargetError({
      message: `operatorSteerAgentSession: session ${session.id} is an orchestrator session, not a target sub-agent session.`,
      taskID: input.task.id,
      sessionID: session.id,
      reason: "orchestrator_session",
    })
  }
  if (!isOperatorSteerTargetSessionKind(session.kind)) {
    throw new OperatorSteerTargetError({
      message: `operatorSteerAgentSession: session ${session.id} kind=${session.kind} is not an agent-owned worker session.`,
      taskID: input.task.id,
      sessionID: session.id,
      reason: "invalid_kind",
    })
  }

  return { session }
}

type TaskOperatorMessageIdentity = {
  messageID: string
  request: TaskOperatorMessageRequest
}

function taskMessageIngress(db: Database.TxOrDb, taskID: string, messageID: string) {
  return db.select({ id: EngineTaskRootIngressTable.id, projectID: EngineTaskRootIngressTable.project_id })
    .from(EngineTaskRootIngressTable)
    .where(and(
      eq(EngineTaskRootIngressTable.task_id, taskID),
      eq(EngineTaskRootIngressTable.source, "message"),
      eq(EngineTaskRootIngressTable.source_id, messageID),
    )).get()
}

function readAcceptedTaskOperatorMessage(
  db: Database.TxOrDb,
  task: TaskRow,
  identity: TaskOperatorMessageIdentity,
): { ingressID: string; message: Message.WithParts } | undefined {
  const ingress = taskMessageIngress(db, task.id, identity.messageID)
  if (!ingress) {
    const occupied = db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.id, identity.messageID)).get()
    if (occupied) throw new Error(`Task operator Message ${identity.messageID} has no exact accepted ingress.`)
    return undefined
  }
  const message = getTaskRootMessageInTransaction(db, task, identity.messageID)
  const owner = Session.readLiveInTransaction(db, { sessionID: message.info.sessionID, projectID: task.project_id })
  const provenance = message.info.role === "user"
    ? TaskRootMessageProvenance.safeParse(message.info.extra?.task_root_message)
    : undefined
  if (
    ingress.projectID !== task.project_id ||
    (owner.id !== task.session_id && (owner.kind !== "orchestrator" || owner.parentID !== task.session_id)) ||
    !provenance?.success ||
    provenance.data.taskID !== task.id ||
    provenance.data.kind !== "operator" ||
    provenance.data.operatorRequest?.requestID !== identity.request.requestID
  ) throw new Error(`Task operator Message ${identity.messageID} has conflicting request ownership.`)
  if (provenance.data.operatorRequest.fingerprint !== identity.request.fingerprint) {
    throw new TaskOperatorMessageRequestConflictError({
      message: `Task ${task.id} request ${identity.request.requestID} was already accepted with different input.`,
      taskID: task.id,
      requestID: identity.request.requestID,
      messageID: identity.messageID,
    })
  }
  return { ingressID: ingress.id, message }
}

async function finishTaskOperatorMessage(
  taskID: string,
  accepted: { ingressID: string; message: Message.WithParts; replayed?: boolean },
) {
  const { ingressID, message, replayed } = accepted
  if (message.info.role !== "user") {
    throw new Error(`Task-root Message ${message.info.id} is not an accepted user Message.`)
  }
  const rawWakeStatus = await dispatchPersistedTaskLoop(taskID, ingressID)
  if (rawWakeStatus === "ignored" && !replayed) {
    throw new Error(`Task ${taskID} operator message was recorded, but the orchestrator wake was ignored.`)
  }
  const wakeStatus: "accepted" = rawWakeStatus === "ignored" ? "accepted" : rawWakeStatus
  const latest = Database.transaction((db) => {
    const task = requireTaskInCurrentProject(taskID)
    return getTaskRootMessageInTransaction(db, task, message.info.id)
  })
  const userMessage = projectPersistedTaskMessage({ info: latest.info, parts: latest.parts }, taskID)
  return { ingressID, userMessage, wakeStatus }
}

async function appendAndWakeTaskOperatorMessage(input: {
  taskID: string
  text: string
  attachments?: AttachmentStore.Reference[]
  source: string
  metadata?: Record<string, unknown>
  identity: TaskOperatorMessageIdentity
  explicitModel?: NonNullable<Message.User["model"]>
  explicitVariant?: string
  preparedSelection?: Awaited<ReturnType<typeof Session.prepareConfigOverlayMergeInProject>>
  /** Caller-prepared durable facts that belong to this message's acceptance —
   *  model overlay and attachment references — committed in the
   *  same transaction as the Message and its ingress. */
  acceptanceEffects: (db: Database.TxOrDb) => void
}) {
  const task = requireTaskInCurrentProject(input.taskID)
  assertTaskOperatorMessageAccepted(task, input.text, input.attachments ?? [])

  const source = input.source
  const bundle = await buildTaskSessionMessageBundle(
    task,
    input.text,
    source,
    "operator",
    input.attachments ?? [],
    input.metadata,
    undefined,
    input.identity,
    input.explicitModel,
    input.explicitVariant,
    input.preparedSelection,
  )
  const accepted = Database.immediateTransaction((db) => {
    const current = requireTaskInCurrentProject(task.id)
    if (current.session_id !== task.session_id || current.project_id !== task.project_id) {
      throw new Error(`Task ${task.id} changed its root Session or Project before operator acceptance.`)
    }
    const replay = readAcceptedTaskOperatorMessage(db, current, input.identity)
    if (replay) return { ...replay, replayed: true }
    requireExecutableTask(db, task.id)
    let ingressID: string | undefined
    Session.persistMessageWithCommitInTransaction(bundle, () => {
      const now = bundle.info.time.created
      input.acceptanceEffects(db)
      appendTaskRewindClearedInTransaction(task.id, now, "service.message")
      EngineProtocol.emitInTransaction(
        Event.TaskMessageRecorded,
        { taskID: task.id, source, summary: "Operator message recorded", messageID: bundle.info.id },
        { source: "service.message" },
      )
      ingressID = persistTaskRootMessageIngressInTransaction(db, {
        task: current,
        messageID: bundle.info.id,
        kind: "operator",
        now,
      })
    })
    if (!ingressID) throw new Error(`Task ${task.id} operator message committed without a wake ingress.`)
    return {
      ingressID,
      message: MessageStore.getInTransaction(db, { sessionID: bundle.info.sessionID, messageID: bundle.info.id }),
    }
  })
  return finishTaskOperatorMessage(task.id, accepted)
}

function assertTaskOperatorMessageAccepted(task: TaskRow, text: string, attachments: readonly unknown[] = []) {
  if (text.trim().length === 0 && attachments.length === 0) {
    throw new TaskEmptyMessageError({
      message: `Task ${task.id} cannot accept an empty task-level message.`,
      taskID: task.id,
    })
  }
}

export async function materializeClaimedSchedulerMessageToTask(input: {
  inboxID: string
  ownerID: string
  message: string
}): Promise<void> {
  const delivery = requireSchedulerDelivery(input.inboxID)
  if (delivery.status !== "leased" || delivery.leaseOwner !== input.ownerID) {
    throw new Error(`Scheduler Task delivery ${input.inboxID} is not leased by ${input.ownerID}.`)
  }
  if (delivery.target.kind !== "task_scheduler") {
    throw new Error(`Scheduler inbox ${input.inboxID} does not target a Task scheduler.`)
  }
  const target = delivery.target
  const task = requireTaskInCurrentProject(target.task_id)
  const occurrenceIDs = schedulerTargetOccurrenceIdentity(delivery.id)
  const rootKind = delivery.source.kind === "mission_scheduler" ? "mission" : "orchestrator"
  const deliveryReference = SchedulerDeliveryReference.parse({
    eventID: delivery.event.id,
    inboxID: delivery.id,
    sequence: delivery.event.sequence,
    threadID: delivery.message.thread_id,
    ...(delivery.event.replyTo ? { replyTo: delivery.event.replyTo } : {}),
  })
  const bundle = await buildTaskSessionMessageBundle(
    task,
    renderSchedulerParticipantMessage({
      eventID: delivery.event.id,
      kind: delivery.message.message_kind,
      source: delivery.source,
      threadID: delivery.message.thread_id,
      replyTo: delivery.event.replyTo,
      subject: delivery.message.subject,
      message: input.message,
    }),
    `scheduler.message:${delivery.event.id}`,
    rootKind,
    [],
    undefined,
    deliveryReference,
    {
      messageID: occurrenceIDs.messageID,
      textPartID: occurrenceIDs.textPartID,
      controlID: occurrenceIDs.controlID,
    },
  )
  let ingressID: string | undefined
  Session.persistMessageWithCommitInTransaction(
    bundle,
    () => {
      Database.use((db) => {
        const persistedTask = requireExecutableTask(db, task.id)
        const currentTask = projectTaskRowInTransaction(db, persistedTask)
        if (currentTask.session_id !== target.root_session_id) {
          throw new Error(
            `Scheduler delivery ${delivery.id} cannot materialize into Task ${task.id} after its root changed or was deleted.`,
          )
        }
        const currentBody = schedulerSourceBodyInTransaction(db, {
          source: delivery.source,
          sourceMessageID: delivery.message.source_message_id,
          sourcePartID: delivery.message.source_part_id,
          sourceSettlementEventID: delivery.message.source_settlement_event_id,
        })
        if (currentBody !== input.message) {
          throw new Error(`Scheduler delivery ${delivery.id} source body changed before Task materialization.`)
        }
        // Every root ingress uses EngineArtifact catalog_revision as
        // its durable monotonic causal ordinal, independent of wall clock and
        // participant kind. Protocol sequence determines scheduler claim order;
        // this shared ordinal preserves causal order for one root Session.
        const now = Date.now()
        ingressID = persistTaskRootMessageIngressInTransaction(db, {
          task: currentTask,
          messageID: bundle.info.id,
          kind: rootKind,
          schedulerDelivery: deliveryReference,
          now,
        })
        settleSchedulerDeliveryInTransaction(db, {
          inboxID: delivery.id,
          ownerID: input.ownerID,
          result: { kind: "task_ingress", message_id: bundle.info.id, ingress_id: ingressID },
          now,
        })
      })
    },
    undefined,
    () => {
      Database.use((db) =>
        assertSchedulerTargetOccurrenceAvailableInTransaction(db, {
          inboxID: delivery.id,
          messageID: occurrenceIDs.messageID,
          textPartID: occurrenceIDs.textPartID,
          controlID: occurrenceIDs.controlID,
        }),
      )
    },
  )
  if (!ingressID) throw new Error(`Scheduler Task delivery ${delivery.id} did not commit its ingress.`)
  await dispatchPersistedTaskLoop(task.id, ingressID)
}

export async function operatorSteerAgentSession(
  taskID: string,
  sessionID: string,
  raw: z.input<typeof AgentSessionOperatorSteerInput>,
) {
  const input = AgentSessionOperatorSteerInput.parse(raw)
  const task = requireTaskInCurrentProject(taskID)
  const globalIdentity = Database.use((db) =>
    db
      .select({ taskID: EngineArtifactTable.task_id, kind: EngineArtifactTable.kind })
      .from(EngineArtifactTable)
      .where(eq(EngineArtifactTable.id, input.request_id))
      .get(),
  )
  if (globalIdentity && (globalIdentity.taskID !== task.id || globalIdentity.kind !== "agent_coordination_request")) {
    throw new OperatorSteerRequestConflictError({
      message: `Operator steer request ${input.request_id} already identifies another durable occurrence`,
      taskID: task.id,
      sessionID,
      requestID: input.request_id,
      mismatches: [globalIdentity.taskID !== task.id ? "task_id" : "artifact_kind"],
    })
  }
  const existing = findAgentCoordinationRequest({ taskID: task.id, requestID: input.request_id })
  if (existing) {
    const replay = assertOperatorSteerCoordinationRequestReplay({
      existing,
      taskID: task.id,
      sessionID,
      requestID: input.request_id,
      operatorMessage: input.message,
    })
    requestTaskControlScanInBackground(task.id, "operator-steer-exact-replay")
    return {
      task_id: task.id,
      session_id: replay.payload.session_id,
      request_id: replay.payload.request_id,
      wake_status: "accepted" as const,
    }
  }
  const target = await resolveOperatorSteerTarget({ task, sessionID })
  await operatorSteerAfterTargetHookForTest?.({ taskID: task.id, sessionID: target.session.id })
  let request: Awaited<ReturnType<typeof createOperatorSteerCoordinationRequest>>
  try {
    request = await createOperatorSteerCoordinationRequest({
      taskID: task.id,
      sessionID: target.session.id,
      sessionKind: target.session.kind,
      operatorSteerID: input.request_id,
      operatorMessage: input.message,
    })
  } catch (error) {
    if (
      OperatorSteerRequestConflictError.isInstance(error as Error) ||
      (error instanceof Error && error.name === "TaskExecutionIneligibleError")
    ) {
      throw error
    }
    const detail = error instanceof Error ? error.message : String(error)
    throw new OperatorSteerTargetError({
      message: `operatorSteerAgentSession: ${detail}`,
      taskID: task.id,
      sessionID: target.session.id,
      reason: detail.includes("no persisted WorkerTurnDescriptor") ? "descriptor_missing" : "descriptor_mismatch",
    })
  }

  if (!request.createdNow) {
    requestTaskControlScanInBackground(task.id, "operator-steer-concurrent-replay")
  }
  // A new request's transaction already signalled the project-owned scan.
  // This receipt acknowledges durable acceptance, independent of its Turn.
  return {
    task_id: task.id,
    session_id: request.payload.session_id,
    request_id: request.payload.request_id,
    wake_status: "accepted" as const,
  }
}

export async function handleTaskMessage(taskID: string, raw: z.input<typeof TaskMessageInput>) {
  const input = TaskMessageInput.parse(raw)
  const task = requireTaskInCurrentProject(taskID)
  const rootSession = await assertTaskRootSessionLineageInCurrentProject(task)
  assertTaskOperatorMessageAccepted(task, input.text, input.attachments ?? [])
  const requestID = input.requestID ?? randomUUID()
  const attachmentLabel = `Task ${taskID} operator attachment`
  const identity: TaskOperatorMessageIdentity = {
    messageID: Identifier.deterministic("message", `task.operator.follow-up.v1\0${taskID}\0${rootSession.id}\0${requestID}`),
    request: {
      version: 1,
      requestID,
      fingerprint: canonicalDigestSource("task-operator-follow-up-v1", {
        text: input.text,
        source: input.source,
        model: input.model ?? null,
        ...(input.variant !== undefined ? { variant: input.variant } : {}),
        userID: input.user_id ?? null,
        attachments: taskCallerRequestAttachments(input.attachments, attachmentLabel),
        metadata: input.metadata ?? {},
      }).sha256,
    },
  }
  const response = (note: Awaited<ReturnType<typeof finishTaskOperatorMessage>>) => ({
    message: "Operator message recorded and accepted for delivery.",
    wake_status: note.wakeStatus,
    ingress_id: note.ingressID,
    user_message: note.userMessage,
  })
  const accepted = Database.transaction((db) => {
    const current = requireTaskInCurrentProject(taskID)
    const replay = readAcceptedTaskOperatorMessage(db, current, identity)
    if (replay) return { ...replay, replayed: true }
    requireExecutableTask(db, current.id)
    return undefined
  })
  if (accepted) return response(await finishTaskOperatorMessage(taskID, accepted))

  requireTaskPackageRevisionBinding(taskID)
  const attachmentRefs = await materializeApiAttachments({
    attachments: input.attachments,
    label: attachmentLabel,
    projectID: Instance.project.id,
  })
  const model = input.model
  const explicitModel = model ? parseModelReference(model) : undefined
  let preparedOverlay: Awaited<ReturnType<typeof Session.prepareConfigOverlayMergeInProject>> | undefined
  if (model || input.variant !== undefined) {
    preparedOverlay = await Session.prepareConfigOverlayMergeInProject({
      sessionID: rootSession.id,
      projectID: Instance.project.id,
      patch: (current) => {
        const clear = Object.entries(current.agent ?? {}).flatMap(([id, agent]) => {
          const reset = {
            ...(model && agent?.model ? { model: null } : {}),
            ...(input.variant !== undefined && agent?.variant ? { variant: null } : {}),
          }
          return Object.keys(reset).length ? [[id, reset] as const] : []
        })
        return Config.Overlay.parse({
          ...(model ? { model } : {}),
          ...(input.variant !== undefined ? { variant: input.variant } : {}),
          ...(clear.length ? { agent: Object.fromEntries(clear) } : {}),
        })
      },
    })
    await validateConfigModelReferences(preparedOverlay.effective, "taskMessage.configOverlay", "project", !!input.variant)
  }
  // The operator Message, overlay, attachment references and
  // exact ingress either commit together or the original receipt wins.
  return response(await appendAndWakeTaskOperatorMessage({
    taskID,
    text: input.text,
    source: input.source,
    attachments: attachmentRefs,
    metadata: input.metadata,
    identity,
    explicitModel,
    explicitVariant: input.variant ?? undefined,
    preparedSelection: preparedOverlay,
    acceptanceEffects: (db) => {
      preparedOverlay?.commitInTransaction(db)
      if (attachmentRefs.length) appendTaskAttachmentsInTransaction(db, taskID, attachmentRefs)
    },
  }))
}

/** A real goal-controller Message and its exact ingress commit together. */
export async function deliverContinuousGoalMessage(input: {
  owner: import("@/continuous-goal/store").GoalOwner
  goal: import("@/continuous-goal/schema").ContinuousGoalView
  request: import("@/continuous-goal/store").GoalContinuation
  text: string
  signal?: AbortSignal
}) {
  const { admitGoalContinuation, assertGoalRecoveryReady } = await import("@/continuous-goal/admission")
  const { goalContinuationIdentity } = await import("@/continuous-goal/store")
  const identity = goalContinuationIdentity(input.request)
  const task = requireTaskInCurrentProject(input.owner.id)
  await assertTaskRootSessionLineageInCurrentProject(task)
  const accepted = (db: Database.TxOrDb) => {
    input.signal?.throwIfAborted()
    const ingress = taskMessageIngress(db, task.id, identity.messageID)
    if (ingress && ingress.projectID !== task.project_id) throw new Error("Goal ingress belongs to a different project.")
    if (ingress) assertGoalRecoveryReady(db, input.owner, input.goal, input.request)
    return ingress?.id
  }
  const existing = Database.immediateTransaction(accepted)
  if (existing) return dispatchPersistedTaskLoop(task.id, existing)
  const bundle = await buildTaskSessionMessageBundle(task, input.text, "continuous_goal", "goal-controller",
    [], { continuous_goal: input.request }, undefined, identity)
  const ingressID = Database.immediateTransaction(db => {
    const replay = accepted(db)
    if (replay) return replay
    Session.persistMessageWithCommitInTransaction(bundle, () =>
      admitGoalContinuation(input.owner, input.goal, input.request))
    return persistTaskRootMessageIngressInTransaction(db, {
      task, messageID: bundle.info.id, kind: "goal-controller", now: bundle.info.time.created,
    })
  })
  return dispatchPersistedTaskLoop(task.id, ingressID)
}

export async function getTaskOperatorModelContext(taskID: string) {
  const task = requireTaskInCurrentProject(taskID)
  if (!task.session_id) {
    throw new Error(
      `Task ${task.id} has no root session — cannot resolve operator model context; recreate the task or repair task.session_id`,
    )
  }
  const sessionID = task.session_id
  const resolveContext = async () => {
    const ctx = await messageContext(sessionID, task.id)
    return {
      taskID: task.id,
      sessionID,
      agent: ctx.agent,
      model: ctx.model,
      variant: ctx.variant,
    }
  }
  const active = Instance.current()
  if (active && active.project.id === task.project_id) {
    return resolveContext()
  }
  const rootSession = await Session.get(sessionID)
  return Instance.provideProjectIdentity({
    directory: rootSession.directory,
    fn: resolveContext,
  })
}
