import { z } from "zod"

// ── Task cancellation provenance ──

export const TASK_CANCELLATION_REQUEST_SURFACES = [
  "api",
  "overlay.work_ledger",
  "overlay.selected_task",
  "overlay.composer_stop",
  "overlay.chat_request_stop",
  "overlay.interrupt_task",
  "overlay.archive_panel",
] as const

export const TaskCancellationRequestSurface = z.enum(TASK_CANCELLATION_REQUEST_SURFACES)
export type TaskCancellationRequestSurface = z.infer<typeof TaskCancellationRequestSurface>

export const TaskCancellationReason = z
  .string()
  .regex(/\S/, "reason must contain non-whitespace characters")
  .trim()
  .min(1)
  .max(2_000)
export type TaskCancellationReason = z.infer<typeof TaskCancellationReason>

export const TaskCancellationRequestBody = z
  .object({
    surface: TaskCancellationRequestSurface,
    reason: TaskCancellationReason,
  })
  .strict()
export type TaskCancellationRequestBody = z.infer<typeof TaskCancellationRequestBody>

/** A sidebar confirmation describes the work visible when the dialog opened. */
export const ExecutionStopRequestBody = TaskCancellationRequestBody.extend({
  expectedStopRevision: z.string().min(1).optional().describe("Required for a Work Ledger stop confirmation."),
}).refine(body => (body.surface === "overlay.work_ledger") === (body.expectedStopRevision !== undefined), {
  path: ["expectedStopRevision"],
  message: "Supply the reviewed stop revision exactly for a Work Ledger stop.",
})
export type ExecutionStopRequestBody = z.infer<typeof ExecutionStopRequestBody>

/**
 * Archiving stops active execution while restoring does not. The
 * discriminated transport makes provenance mandatory only for the destructive
 * branch and prevents a restore request from carrying misleading cancellation
 * fields.
 */
export const TaskArchiveRequestBody = z.discriminatedUnion("archived", [
  TaskCancellationRequestBody.extend({ archived: z.literal(true) }).strict(),
  z.object({ archived: z.literal(false) }).strict(),
])
export type TaskArchiveRequestBody = z.infer<typeof TaskArchiveRequestBody>
