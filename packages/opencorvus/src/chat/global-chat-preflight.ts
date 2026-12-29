import { Config } from "@/config/config"
import { validateConfigModelReferences } from "@/config/model-reference-validation"

export async function preflightGlobalConversation(input: {
  model?: string
  variant?: string
  configSnapshot: Config.Info
}) {
  const overlay = Config.Overlay.parse({
    ...(input.model
      ? { model: input.model }
      : input.configSnapshot.model
        ? { model: input.configSnapshot.model }
        : {}),
    ...(input.variant ? { variant: input.variant } : {}),
    prompt_profile: { active: input.configSnapshot.prompt_profile.active },
  })
  const preview = Config.previewOverlayUpdate(input.configSnapshot, {}, overlay)
  await validateConfigModelReferences(preview.effective, "globalConversation.configOverlay", "global", !!input.variant)
  return { initialOverlay: preview.nextOverlay }
}
