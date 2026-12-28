import type z from "zod"
import { Instance } from "@/project/instance"
import type { SessionWake } from "@/session/wake"
import { decodeRawBase64Payload } from "@/session/text-mime"
import { AttachmentStore } from "@/storage/attachment-store"
import type { UserUploadInput } from "./model"

type Upload = z.infer<typeof UserUploadInput>

export class AttachmentReceiptMismatchError extends Error {
  override readonly name = "AttachmentReceiptMismatchError"

  constructor(readonly field: "sha" | "size") {
    super("Attachment receipt " + field + " does not match the stored attachment.")
  }
}

export async function materializeUserUploads(input: {
  projectID: string
  attachments: readonly Upload[] | undefined
  label: string
}) {
  const refs: AttachmentStore.Reference[] = []
  const verify = AttachmentStore.userInputReferences()
  for (const attachment of input.attachments ?? []) {
    const reference =
      "data" in attachment
        ? await AttachmentStore.writeUserUpload(
            input.projectID,
            decodeRawBase64Payload(attachment.data, `${input.label} ${attachment.filename ?? attachment.mime}`),
            attachment.mime,
            attachment.filename,
          )
        : await verify({
            projectID: input.projectID,
            url: attachment.url,
            mime: attachment.mime,
          })
    if ("url" in attachment) {
      for (const field of ["sha", "size"] as const) {
        if (attachment[field] !== undefined && attachment[field] !== reference[field]) {
          throw new AttachmentReceiptMismatchError(field)
        }
      }
    }
    refs.push({ ...reference, ...(attachment.filename ? { filename: attachment.filename } : {}) })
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
