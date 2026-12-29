import z from "zod"
import { Identifier } from "@/id/id"
import { ArtifactSearchWithoutLimitSchema, refineArtifactSearchInput } from "@opencorvus-ai/plugin/artifact-catalog"

export const PanelArtifactQuerySchema = z
  .object({
    taskID: Identifier.schema("task").describe("Source Task whose immutable Artifact catalog should be queried."),
    page_number: z.number().int().min(1).max(1000).describe("Start at 1; continue using next_queries."),
    ...ArtifactSearchWithoutLimitSchema.shape,
  })
  .superRefine(refineArtifactSearchInput)
  .superRefine((input, context) => {
    if ((input.page_number === 1) === (input.cursor !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["cursor"],
        message: "Page 1 starts without a cursor; later pages require the exact next_queries cursor.",
      })
    }
  })
