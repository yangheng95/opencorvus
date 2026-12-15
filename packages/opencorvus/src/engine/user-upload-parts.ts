import type z from "zod"
import { Instance } from "@/project/instance"
import type { SessionWake } from "@/session/wake"
import { decodeRawBase64Payload } from "@/session/text-mime"
import { AttachmentStore } from "@/storage/attachment-store"
import type { UserUploadInput } from "./model"

type Upload = z.infer<typeof UserUploadInput>

export async function materializeUserUploads(input: {
  projectID: string
  attachments: readonly Upload[] | undefined
  label: string
}) {
  const refs: AttachmentStore.Reference[] = []
  for (const attachment of input.attachments ?? []) {
    const reference =
      "data" in attachment
        ? await AttachmentStore.write(
            input.projectID,
            decodeRawBase64Payload(attachment.data, `${input.label} ${attachment.filename ?? attachment.mime}`),
            attachment.mime,
            attachment.filename,
          )
        : await AttachmentStore.requireReference({
            projectID: input.projectID,
            url: attachment.url,
            mime: attachment.mime,
          })
    refs.push(attachment.filename ? { ...reference, filename: attachment.filename } : reference)
  }
  return refs
}

export async function materializeUserUploadParts(
  attachments: Upload[] | undefined,
  label: string,
): Promise<NonNullable<SessionWake.WakeInput["parts"]>> {
  const references = await materializeUserUploads({ projectID: Instance.project.id, attachments, label })
  return references.map(({ url, mime, filename }) => ({
    type: "file",
    mime,
    url,
    presentation: "attachment-index",
    ...(filename ? { filename } : {}),
  }))
}
