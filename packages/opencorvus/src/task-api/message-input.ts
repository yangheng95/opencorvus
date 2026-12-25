import { HostAgentRegistry } from "@/agent/host-agent-registry"
import { configuredAgentVariant, resolveAgentModelRef } from "@/agent/model"
import { Provider } from "@/provider/provider"
import { resolveModelVariant } from "@/config/model-reference-validation"
import { EffectiveConfig } from "@/config/effective"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { NotFoundError } from "@/storage/db"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { ProjectMemory } from "@/memory/project-memory"
import {
  SchedulerDeliveryReference,
  type TaskOperatorMessageRequest,
  TaskRootMessageKind,
  TaskRootMessageProvenance,
  type SchedulerDeliveryReference as SchedulerDeliveryReferenceValue,
} from "@/protocol/task-root-message-schema"
import { type TaskRow } from "@/engine/store"
import { Identifier } from "@/id/id"
import type { AttachmentStore } from "@/storage/attachment-store"

export async function assertTaskRootSessionLineageInCurrentProject(task: TaskRow): Promise<Session.Info> {
  if (!task.session_id) {
    throw new Error(`Task ${task.id} has no root session; cannot use task-root session context.`)
  }
  const current = Instance.current()
  const projectID = current?.project.id ?? task.project_id
  return Session.assertLineageInProject({ sessionID: task.session_id, projectID })
}

export async function buildTaskSessionMessageBundle(
  task: TaskRow,
  text: string,
  source: string,
  kind: TaskRootMessageKind,
  attachments: AttachmentStore.Reference[] = [],
  metadata?: Record<string, unknown>,
  schedulerDelivery?: SchedulerDeliveryReferenceValue,
  identity?: { messageID: string; textPartID?: string; controlID?: string; request?: TaskOperatorMessageRequest },
  explicitModel?: NonNullable<Message.User["model"]>,
  explicitVariant?: string,
  preparedSelection?: EffectiveConfig.PreparedSelection,
) {
  // A Task requires a root Session with an execution context to accept operator messages.
  if (!task.session_id) {
    throw new Error(
      `Task ${task.id} has no root session — cannot append operator message; recreate the task or repair task.session_id`,
    )
  }
  const ctx = await messageContext(task.session_id, task.id, explicitModel, explicitVariant, preparedSelection)
  if (kind === "goal-controller" && !ctx.variant) await Provider.getModel(ctx.model.providerID, ctx.model.modelID, { config: ctx.config })
  const info = {
    id: identity?.messageID ?? Identifier.ascending("message"),
    role: "user",
    author: kind === "operator" ? "user" : kind,
    sessionID: task.session_id,
    time: {
      created: Date.now(),
    },
    agent: ctx.agent,
    model: ctx.model,
    variant: ctx.variant,
    extra: {
      task_root_message: TaskRootMessageProvenance.parse({
        protocol: "task-root-message",
        taskID: task.id,
        kind,
        source,
        ...(schedulerDelivery ? { schedulerDelivery: SchedulerDeliveryReference.parse(schedulerDelivery) } : {}),
        ...(identity?.request ? { operatorRequest: identity.request } : {}),
      }),
      ...(kind === "operator" ? ProjectMemory.userInputExtra({ surface: `task.${source}`, literalText: text }) : {}),
    },
  } satisfies Message.User
  const parts: Message.Part[] = []
  if (text.length > 0) {
    const textPart: Message.TextPart = {
      id: identity?.textPartID ?? Identifier.ascending("part"),
      messageID: info.id,
      sessionID: task.session_id,
      type: "text",
      text,
      kind: "user_content",
      ...(kind === "operator" ? { source: "user" as const } : {}),
      ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
    }
    parts.push(textPart)
  }
  for (const ref of attachments) {
    const filePart: Message.FilePart = {
      id: Identifier.ascending("part"),
      messageID: info.id,
      sessionID: task.session_id,
      type: "file",
      mime: ref.mime,
      url: ref.url,
      presentation: "attachment-index",
      filename: ref.filename,
    }
    parts.push(filePart)
  }
  return {
    info,
    parts,
    ...(schedulerDelivery && identity?.controlID
      ? {
          controls: [
            {
              id: identity.controlID,
              sessionID: task.session_id,
              kind: "wake_reason" as const,
              status: "consumed" as const,
              owner: "scheduler.message",
              payload: {
                messageID: info.id,
                wake_reason: {
                  source: "scheduler.message",
                  eventID: schedulerDelivery.eventID,
                  inboxID: schedulerDelivery.inboxID,
                },
              },
            },
          ],
        }
      : {}),
    touchSessionID: task.session_id,
  }
}

/** Resolve the current task root's orchestrator and its model before admission. */
export async function messageContext(
  sessionID: string,
  taskID: string,
  explicitModel?: NonNullable<Message.User["model"]>,
  explicitVariant?: string,
  preparedSelection?: EffectiveConfig.PreparedSelection,
) {
  const task = requireTaskInCurrentProject(taskID)
  if (task.session_id !== sessionID) {
    throw new NotFoundError({ message: `Task ${taskID} is not bound to session ${sessionID}` })
  }
  const session = await assertTaskRootSessionLineageInCurrentProject(task)
  if (session.kind !== "root") {
    throw new Error(`Task ${taskID} root session ${sessionID} has invalid kind ${session.kind}`)
  }
  const layers = EffectiveConfig.pendingSelection(await EffectiveConfig.layers({ taskID, sessionID }), preparedSelection)
  const config = await layers.effective()
  const agent = await HostAgentRegistry.get("orchestrator", { config })
  const model = await resolveAgentModelRef(agent.name, { layers, explicitModel })
  const selected = explicitVariant ?? await configuredAgentVariant(agent.name, layers)
  const full = selected ? await Provider.getModel(model.providerID, model.modelID, { config }) : undefined
  const variant = full && resolveModelVariant(full, selected, explicitVariant ? "taskMessage" : undefined)
  return { agent: agent.name, model, variant, config }
}
