import { type InteractionRow } from "./interaction-reader"
import { timelineInteractionResponseOrderKey, timelineOrderKey } from "@/timeline/order"
import { type EngineBudget } from "./engine.sql"
import { pendingTaskCancellationProjection } from "./cancellation-projection"
import { requireTaskPackageRevisionBinding } from "./task-package-revision-binding"
import type { TaskRow, ProgressRow } from "./store"

export function viewTask(row: TaskRow, input?: { directory?: string }) {
  return {
    id: row.id,
    orderKey: timelineOrderKey({
      domain: "task",
      time: row.time_created,
      id: row.id,
    }),
    projectID: row.project_id,
    directory: input?.directory,
    sessionID: row.session_id ?? undefined,
    requestID: row.request_id ?? undefined,
    source: row.source,
    productPillar: row.product_pillar,
    title: row.title,
    request: row.request,
    status: row.activity_status,
    cancellation: pendingTaskCancellationProjection(row.id),
    priority: row.priority,
    packageRevisionBinding: requireTaskPackageRevisionBinding(row.id),
    budget: budgetModel(row.budget),
    metadata: row.metadata ?? undefined,
    attachments: row.attachments ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      started: row.time_started,
      archived: row.time_archived ?? undefined,
    },
  }
}

export function viewTaskListTask(row: TaskRow, input?: { directory?: string }) {
  return {
    id: row.id,
    orderKey: timelineOrderKey({
      domain: "task",
      time: row.time_created,
      id: row.id,
    }),
    projectID: row.project_id,
    directory: input?.directory,
    sessionID: row.session_id ?? undefined,
    requestID: row.request_id ?? undefined,
    source: row.source,
    productPillar: row.product_pillar,
    title: row.title,
    status: row.activity_status,
    priority: row.priority,
    packageRevisionBinding: requireTaskPackageRevisionBinding(row.id),
    time: {
      created: row.time_created,
      updated: row.time_updated,
      started: row.time_started,
      archived: row.time_archived ?? undefined,
    },
  }
}

export function viewInteraction(row: InteractionRow) {
  return {
    id: row.id,
    taskID: row.task_id,
    orderKey: timelineOrderKey({
      domain: "interaction",
      time: row.time_created,
      id: row.id,
    }),
    ...(row.time_resolved
      ? {
          responseOrderKey: timelineInteractionResponseOrderKey({
            id: row.id,
            timeResolved: row.time_resolved,
          }),
        }
      : {}),
    sessionID: row.session_id ?? undefined,
    externalID: row.external_id,
    type: row.request_type,
    status: row.status,
    title: row.title,
    body: row.body,
    payload: row.payload ?? undefined,
    response: row.response ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      resolved: row.time_resolved ?? undefined,
    },
  }
}

export function viewSnapshot(row: ProgressRow) {
  return {
    id: row.id,
    taskID: row.task_id,
    summary: row.summary,
    payload: row.payload ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_created,
    },
  }
}

function budgetModel(input?: EngineBudget | null) {
  if (!input || input.max_executor_groups === undefined) return undefined
  return {
    maxExecutorGroups: input.max_executor_groups,
  }
}
