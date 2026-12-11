import z from "zod"
import { Identifier } from "@/id/id"

/**
 * Stateless, immutable-fact freshness anchor for observing a Task.
 *
 * Replaces the former Task terminal lifecycle reference and active execution
 * reference. Any new accepted ingress, Artifact revision, completed
 * Orchestrator reply, or settled/running transition changes this anchor, so
 * Mission queries, Artifact reads, acceptance ledgers, and completion/block
 * receipts revalidate against the exact observed state without requiring a
 * Task terminal lifecycle state machine.
 */
export const TaskObservationAnchorSchema = z
  .object({
    taskID: Identifier.schema("task"),
    latestIngressID: z.string().min(1).nullable(),
    latestArtifactRevision: z.number().int().nonnegative(),
    latestOrchestratorMessageID: z.string().min(1).nullable(),
    settled: z.boolean(),
  })
  .strict()

export type TaskObservationAnchor = z.infer<typeof TaskObservationAnchorSchema>

export const TaskArtifactObservationFields = {
  task_observation: TaskObservationAnchorSchema,
}

export const TaskArtifactObservationSchema = z.object(TaskArtifactObservationFields).strict()
export type TaskArtifactObservation = z.infer<typeof TaskArtifactObservationSchema>

export function taskObservationAnchor(value: TaskObservationAnchor): TaskObservationAnchor {
  return TaskObservationAnchorSchema.parse(value)
}

export function sameTaskObservationAnchor(left: TaskObservationAnchor, right: TaskObservationAnchor): boolean {
  return (
    left.taskID === right.taskID &&
    left.latestIngressID === right.latestIngressID &&
    left.latestArtifactRevision === right.latestArtifactRevision &&
    left.latestOrchestratorMessageID === right.latestOrchestratorMessageID &&
    left.settled === right.settled
  )
}

export function taskArtifactObservation(value: TaskArtifactObservation): TaskArtifactObservation {
  return TaskArtifactObservationSchema.parse({
    task_observation: value.task_observation,
  })
}

export function sameTaskArtifactObservation(left: TaskArtifactObservation, right: TaskArtifactObservation): boolean {
  return sameTaskObservationAnchor(left.task_observation, right.task_observation)
}
