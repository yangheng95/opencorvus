import { BusEvent } from "@/bus/bus-event"
import type { ProtocolStore } from "@/protocol/store"

const TASK_LIST_PROJECTION_EVENT_TYPES = new Set([
  "agent.execution.lifecycle",
  "task.created",
  "task.updated",
  "task.started",
  "task.settled",
  "task.infrastructure.failed",
  "task.stop.requested",
  "task.stop.settled",
  "task.rewound",
  "task.deleted",
  "task.archived",
])
const TASK_LIST_PROJECTION_EVENT_PREFIXES = ["goal.", "interaction."] as const

export function isTaskListProjectionEventType(type: string) {
  const normalized = type.replace(/^engine\./, "")
  return (
    TASK_LIST_PROJECTION_EVENT_TYPES.has(normalized) ||
    TASK_LIST_PROJECTION_EVENT_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  )
}

export function taskListProtocolEvent(event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]) {
  const notify = BusEvent.resolveNotify(event.type, event.payload ?? {})
  return {
    type: event.type.replace("engine.", ""),
    taskID: event.taskID ?? null,
    sequence: event.sequence,
    source: event.source,
    ...(notify ? { notify } : {}),
    ...(notify ? { notificationDetails: taskListNotificationDetails(event) } : {}),
  }
}

function taskListNotificationDetails(event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]): string {
  return JSON.stringify(
    {
      type: event.type.replace("engine.", ""),
      taskID: event.taskID ?? null,
      sequence: event.sequence,
      summary: event.summary ?? (event.payload as Record<string, unknown> | undefined)?.summary ?? "",
      payload: event.payload ?? {},
    },
    null,
    2,
  )
}
