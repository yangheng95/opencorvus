import { z } from "zod"
import { ProductPillarSchema } from "@opencorvus-ai/util/product-pillar"

export const ConversationTargetSchema = z.enum(["chat", "mission"])

export const ComposerIntentSchema = z
  .object({
    productPillar: ProductPillarSchema,
    conversationTarget: ConversationTargetSchema,
  })
  .strict()
export type ComposerIntent = z.output<typeof ComposerIntentSchema>

export const DEFAULT_COMPOSER_INTENT: ComposerIntent = {
  productPillar: "work",
  conversationTarget: "chat",
}

export function productPillarFromConversationExperience(experience: "chat" | "work"): "code" | "work" {
  return experience === "work" ? "work" : "code"
}

export function conversationExperienceFromProductPillar(pillar: "code" | "work"): "chat" | "work" {
  return pillar === "work" ? "work" : "chat"
}

export function resolveComposerIntentRoute(intent: ComposerIntent, explicitMission: boolean) {
  if (explicitMission || intent.conversationTarget === "mission") {
    return { kind: "mission" as const, productPillar: intent.productPillar }
  }
  return {
    kind: "conversation" as const,
    productPillar: intent.productPillar,
    experience: conversationExperienceFromProductPillar(intent.productPillar),
  }
}
