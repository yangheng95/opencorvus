import { VcsCommitMessageStreamEvent } from "@opencorvus-ai/transport-protocol"
import { publicUnknownStreamError } from "./error-handler"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { VcsPrerequisiteError } from "@/project/vcs-diff"

export async function writeVcsCommitMessageStreamError(input: {
  stream: { writeSSE(event: { data: string }): Promise<unknown> }
  error: unknown
  requestID: string
  logError: (message: string, fields: { requestID: string; error: unknown }) => void
}) {
  input.logError("commit message stream failed", { requestID: input.requestID, error: input.error })
  const { error } = input
  const event = VcsCommitMessageStreamEvent.parse(
    error instanceof MissingModelConfigError
      ? {
          type: "error",
          code: "model_not_configured",
          message: "Configure a model for this project, or enter the commit message manually.",
        }
      : VcsPrerequisiteError.isInstance(error) &&
          (error.data.reason === "not_git" || error.data.reason === "nothing_to_commit")
        ? { type: "error", code: error.data.reason, message: error.data.message }
        : { ...publicUnknownStreamError(), code: "generation_failed" },
  )
  await input.stream.writeSSE({ data: JSON.stringify(event) })
  return event
}
