import z from "zod"
import { discoverChecks, resolveConfig, resolvedChecks } from "@/acceptance/checks/discovery"
import { CreateTaskInput, CheckConfig } from "@/engine/model"
import { type TaskInputFileRef } from "@/engine/task-file-reference"
import { materializeUserUploads } from "@/engine/user-upload-parts"
import { canonicalInlineUploadAttachment } from "@/engine/task-creation-contract"

export async function taskChecks(
  checks?: z.input<typeof CheckConfig>,
  discovered?: Awaited<ReturnType<typeof discoverChecks>>,
) {
  const found = discovered ?? (await discoverChecks())
  return resolvedChecks(await resolveConfig({ checks }), found)
}

type ApiAttachmentInput = NonNullable<z.infer<typeof CreateTaskInput>["attachments"]>[number]

export function taskCallerRequestAttachments(attachments: ApiAttachmentInput[] | undefined, label: string) {
  return (attachments ?? []).map((attachment) => {
    if (!("data" in attachment)) {
      return {
        url: attachment.url,
        mime: attachment.mime,
        filename: attachment.filename ?? null,
      }
    }
    return canonicalInlineUploadAttachment(
      attachment,
      `${label} ${attachment.filename ?? attachment.mime}`,
    )
  })
}

export async function materializeApiAttachments(input: {
  attachments: ApiAttachmentInput[] | undefined
  label: string
  projectID: string
}): Promise<TaskInputFileRef[]> {
  const files = await materializeUserUploads(input)
  return files.map((file) => ({ ...file, intent: "task_input", source: "user-upload" }))
}
