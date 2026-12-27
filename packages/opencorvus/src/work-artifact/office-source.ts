import { InteractiveArtifactAttachment } from "@/interactive-artifact/schema"
import type { AttachmentStore } from "@/storage/attachment-store"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { isWellFormedUnicode } from "@opencorvus-ai/util/text-decoding"
import path from "node:path"
import z from "zod"
import { WORK_ARTIFACT_PROFILE_IDS } from "./profile-registry"

export const CanonicalUrl = InteractiveArtifactAttachment.shape.url

// Inspect and validate have the same shape for every profile. A root union
// would introduce a provider-only envelope around the source fields.
export const OfficeSourceInput = z.strictObject({
  profile: z.enum(WORK_ARTIFACT_PROFILE_IDS),
  source_url: CanonicalUrl,
  source_filename: z.string().min(1).max(255)
    .refine(
      value => isWellFormedUnicode(value) && classifyEntryBasename(value, true) === "valid",
      "Use a well-formed Unicode filename without a directory.",
    )
    .describe("Pass source.filename from the same read or author result as source.url. A display name belongs to this reference, even when identical bytes have other names. Omit only for an unnamed source.")
    .optional(),
})

/** Naming only affects the returned reference, never the canonical blob or the native workspace path. */
export function officeDisplaySource(source: AttachmentStore.Reference, filename?: string): AttachmentStore.Reference {
  if (filename === undefined || filename === source.filename) return source
  if (path.extname(filename).toLowerCase() !== path.extname(source.url).toLowerCase())
    throw new Error("Office source_filename must have the same extension as the source attachment")
  return { ...source, filename }
}
