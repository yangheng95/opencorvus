import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { Identifier } from "@/id/id"

export const TaskBoundSessionForkError = NamedError.create(
  "TaskBoundSessionForkError",
  z.object({ message: z.string(), sessionID: Identifier.schema("session"), taskID: Identifier.schema("task") }),
)

export const IncompleteSessionForkError = NamedError.create(
  "IncompleteSessionForkError",
  z.object({ message: z.string(), sessionID: Identifier.schema("session"), messageID: Identifier.schema("message") }),
)

export const RewindPreviewStaleError = NamedError.create(
  "RewindPreviewStaleError",
  z.object({ message: z.string(), sessionID: Identifier.schema("session"), targetMessageID: Identifier.schema("message") }),
)

export const SessionRewindApplyError = NamedError.create(
  "SessionRewindApplyError",
  z.object({ message: z.string(), sessionID: Identifier.schema("session"), forkedSessionID: Identifier.schema("session") }),
)

export const SessionForkReplayConflictError = NamedError.create(
  "SessionForkReplayConflictError",
  z.object({
    message: z.string(),
    sessionID: Identifier.schema("session"),
    existingSessionID: Identifier.schema("session"),
    requestID: z.string(),
  }),
)
