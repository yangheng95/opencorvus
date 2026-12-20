import { FactCheckItemListSchema } from "@/fact-check/schema"
import { recordEngineArtifact } from "@/engine/artifact"
import { EngineArtifactTable } from "@/engine/engine.sql"
import { Database, and, eq } from "@/storage/db"
import {
  FrontendDesignModeSchema,
  FrontendDesignPayloadSchema,
  FrontendDesignDraftSchema,
  VisualSpecSchema,
} from "./schema"
import { z } from "zod"
import { ArtifactConsumptionProvenanceSchema, ArtifactReadLocatorSchema } from "@opencorvus-ai/plugin/artifact-catalog"

const FrontendDesignPartialFactsSchema = z
  .object({
    mode: FrontendDesignModeSchema,
    draft: FrontendDesignDraftSchema.partial().strict(),
    semantic_error: z.string().optional(),
  })
  .strict()

const ArtifactIdentity = z
  .object({
    mode: FrontendDesignModeSchema,
    session_id: z.string().min(1),
    final_message_id: z.string().min(1),
    observed_artifact_locators: z.array(ArtifactReadLocatorSchema).default([]),
    source_artifact_locators: z.array(ArtifactReadLocatorSchema).default([]),
    completeness_findings: z.array(z.string()),
  })
  .strict()

const PartialArtifactSchema = ArtifactIdentity.extend({
  status: z.literal("partial"),
  facts: FrontendDesignPartialFactsSchema,
  missing: z.array(z.string()),
})

const CompleteArtifactSchema = ArtifactIdentity.extend({
  status: z.literal("complete"),
  design: FrontendDesignPayloadSchema,
})

// Retired fields are readable on historical records only. New publications use strict schemas.
const historicalSpecs = z.array(VisualSpecSchema).optional()
const StoredFrontendDesignArtifactSchema = z
  .discriminatedUnion("status", [
    PartialArtifactSchema.extend({
      visual_specs: historicalSpecs,
      facts: FrontendDesignPartialFactsSchema.extend({ specs: historicalSpecs }),
    }),
    CompleteArtifactSchema.extend({
      visual_specs: historicalSpecs,
      design: FrontendDesignPayloadSchema.extend({ fact_check_items: FactCheckItemListSchema.optional() }),
    }),
  ])
  .superRefine(validateProvenance)

export const FrontendDesignArtifactSchema = z
  .discriminatedUnion("status", [PartialArtifactSchema, CompleteArtifactSchema])
  .superRefine(validateProvenance)

function validateProvenance(artifact: z.infer<typeof ArtifactIdentity>, context: z.RefinementCtx) {
  const provenance = ArtifactConsumptionProvenanceSchema.safeParse({
    observed_artifact_locators: artifact.observed_artifact_locators,
    source_artifact_locators: artifact.source_artifact_locators,
  })
  if (provenance.success) return
  for (const issue of provenance.error.issues) {
    context.addIssue({
      code: "custom",
      path: issue.path,
      message: issue.message,
    })
  }
}

export type FrontendDesignArtifact = z.infer<typeof FrontendDesignArtifactSchema>
type FrontendDesignArtifactRecord = {
  id: string
  payload: z.infer<typeof StoredFrontendDesignArtifactSchema>
  timeCreated: number
}

export function recordFrontendDesignArtifact(input: {
  taskID: string
  artifact: FrontendDesignArtifact
  now?: number
}): string {
  const artifact = FrontendDesignArtifactSchema.parse(input.artifact)
  return recordEngineArtifact({
    taskID: input.taskID,
    kind: "frontend_design",
    label: artifact.status,
    payload: artifact,
    timeCreated: input.now ?? Date.now(),
  })
}

export function listFrontendDesignArtifacts(taskID: string): FrontendDesignArtifactRecord[] {
  const rows = Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, "frontend_design")))
      .orderBy(EngineArtifactTable.time_created, EngineArtifactTable.id)
      .all(),
  )
  return rows.map((row) => ({
    id: row.id,
    payload: StoredFrontendDesignArtifactSchema.parse(row.payload),
    timeCreated: row.time_created,
  }))
}
