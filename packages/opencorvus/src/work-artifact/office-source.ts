import { InteractiveArtifactAttachment } from "@/interactive-artifact/schema"
import z from "zod"
import { WORK_ARTIFACT_PROFILE_IDS } from "./profile-registry"

export const CanonicalUrl = InteractiveArtifactAttachment.shape.url

// Inspect and validate have the same shape for every profile. A root union
// would introduce a provider-only envelope around these two fields.
export const OfficeSourceInput = z.strictObject({
  profile: z.enum(WORK_ARTIFACT_PROFILE_IDS),
  source_url: CanonicalUrl,
})
