import z from "zod"
import {
  COMPOSER_FILE_ATTACHMENT_LIMIT,
  COMPOSER_FOLDER_ATTACHMENT_LIMIT,
  DIRECTORY_REFERENCE_MIME,
} from "@opencorvus-ai/transport-protocol"
import { decodeRawBase64Payload } from "@/session/text-mime"
import { parseValidMimeType } from "@/storage/attachment-names"

/**
 * API-boundary attachment payload. Callers that cannot upload out-of-band (HTTP
 * clients, benchmark scripts, channel ingress) send the raw bytes base64-encoded.
 * The orchestrator decodes them exactly once at task-creation time, writes them
 * to AttachmentStore, and never carries base64 further into the system.
 */
const UserUploadBytesInput = z
  .object({
    /** MIME type, e.g. "image/png", "application/pdf", "audio/mpeg" */
    mime: z.string().min(1),
    /** Base64-encoded file bytes (no data-URL prefix) */
    data: z.string(),
    /** Optional display name shown in the overlay message and LLM file part */
    filename: z.string().optional(),
  })
  .strict()
  .superRefine((attachment, ctx) => {
    if (!parseValidMimeType(attachment.mime)) {
      ctx.addIssue({
        code: "custom",
        path: ["mime"],
        message: `Invalid attachment media type: ${attachment.mime}`,
      })
    }
    try {
      decodeRawBase64Payload(attachment.data, `attachment ${attachment.filename ?? attachment.mime}`)
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        path: ["data"],
        message: error instanceof Error ? error.message : String(error),
      })
    }
  })

/** Canonical publication receipt returned by POST /attachment. */
export const AttachmentUploadReceipt = z.object({
  sha: z.string().length(64),
  url: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().nonnegative(),
  filename: z.string().min(1),
})

const UserUploadReferenceInput = AttachmentUploadReceipt
  .extend({
    url: AttachmentUploadReceipt.shape.url.regex(/^\/attachment\/[^/\\?#]+\/[^/\\?#]+$/),
    sha: AttachmentUploadReceipt.shape.sha.regex(/^[0-9a-f]+$/),
  })
  .partial({ filename: true, sha: true, size: true })
  .strict()
  .superRefine((attachment, ctx) => {
    if (!parseValidMimeType(attachment.mime)) {
      ctx.addIssue({
        code: "custom",
        path: ["mime"],
        message: `Invalid attachment media type: ${attachment.mime}`,
      })
    }
  })

/**
 * User upload ingress has one durable destination: AttachmentStore. Clients
 * that already uploaded bytes carry its canonical reference; external API
 * callers without an upload session may carry base64 bytes for immediate
 * materialization at the same boundary.
 */
export const UserUploadInput = z.union([UserUploadReferenceInput, UserUploadBytesInput])

function userUploadList<T extends z.ZodType<{ mime: string }>>(item: T) {
  return item
    .array()
    .max(COMPOSER_FILE_ATTACHMENT_LIMIT + COMPOSER_FOLDER_ATTACHMENT_LIMIT)
    .superRefine((attachments, ctx) => {
      const folderCount = attachments.filter((attachment) => attachment.mime === DIRECTORY_REFERENCE_MIME).length
      const fileCount = attachments.length - folderCount
      if (fileCount > COMPOSER_FILE_ATTACHMENT_LIMIT) {
        ctx.addIssue({
          code: "custom",
          message: `No more than ${COMPOSER_FILE_ATTACHMENT_LIMIT} file attachments are allowed`,
        })
      }
      if (folderCount > COMPOSER_FOLDER_ATTACHMENT_LIMIT) {
        ctx.addIssue({
          code: "custom",
          message: `No more than ${COMPOSER_FOLDER_ATTACHMENT_LIMIT} folder attachments are allowed`,
        })
      }
    })
}

export const UserUploadList = userUploadList(UserUploadInput)

/**
 * A one-call ingress that allocates its Project cannot consume a previously
 * uploaded project-owned reference because that Project does not exist yet.
 * It accepts inline bytes only and materializes them after allocation.
 */
export const UserUploadBytesList = userUploadList(UserUploadBytesInput)

/**
 * Persisted attachment reference. Once the bytes live in AttachmentStore
 * (`<projectDir>/.opencorvus/.r/project/attachments/<sha>.<ext>`), every downstream layer
 * — Provider execution row, task loop, orchestrator, frontend-design, requirements — only
 * carries this small, URL-addressable reference. Agents that need the raw
 * bytes for multimodal LLM input read them back through AttachmentStore.
 *
 * Uploads are neutral task inputs. Domain consumers assign semantics through
 * their own explicit contracts, such as frontend_design attachment bindings;
 * MIME and filename never promote an upload into visual authority.
 */
export const TaskAttachment = z.object({
  /** sha256 hex digest of the file bytes */
  sha: z.string(),
  /** Server-relative URL the overlay (and AI SDK) can GET to fetch the bytes */
  url: z.string(),
  /** MIME type, preserved from the original upload */
  mime: z.string(),
  /** Byte length of the stored file */
  size: z.number().int().nonnegative(),
  /** Optional display name shown in the overlay message */
  filename: z.string().optional(),
  intent: z.literal("task_input"),
  source: z.literal("user-upload"),
})
