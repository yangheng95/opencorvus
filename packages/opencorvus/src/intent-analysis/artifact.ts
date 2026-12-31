import { z } from "zod"
import { Answer } from "@/question/types"
import {
  IntentClarificationInputSchema,
  IntentJudgmentSchema,
  IntentMissingInfoKeySchema,
  IntentSlotInputSchema,
  NonBlankIntentTextSchema,
} from "./output-tools"
import {
  ArtifactConsumptionProvenanceSchema,
} from "@opencorvus-ai/plugin/artifact-catalog"

const IntentClarificationAnswerSchema = z
  .object({
    header: NonBlankIntentTextSchema,
    answers: Answer,
  })
  .strict()

export const IntentAnalysisArtifactPayloadSchema =
  ArtifactConsumptionProvenanceSchema.safeExtend({
    schema_version: z.literal(1),
    producer: z
      .object({
        session_id: NonBlankIntentTextSchema,
        final_message_id: NonBlankIntentTextSchema,
      })
      .strict(),
    judgment: IntentJudgmentSchema.nullable(),
    slots: z.array(IntentSlotInputSchema),
    missing_info: z.array(IntentMissingInfoKeySchema),
    clarifications: z.array(IntentClarificationInputSchema),
    clarification_outcome: z
      .object({
        status: z.enum(["not_required", "rejected", "expired", "answered"]),
        answers: z.array(IntentClarificationAnswerSchema),
        clarified_user_request: NonBlankIntentTextSchema.nullable(),
      })
      .strict(),
  })

export type IntentAnalysisArtifactPayload = z.infer<
  typeof IntentAnalysisArtifactPayloadSchema
>
