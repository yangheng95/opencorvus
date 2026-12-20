import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import * as SessionRolloutMemory from "@/memory/rollout-summary-facts"

export const RolloutSearchInput = z.object({
  action: z.literal("rollout_search"),
  query: z.string().min(1),
  maxResults: numericInput(z.number().int().min(1).max(50)).optional(),
})

export const RolloutReadInput = z.object({
  action: z.literal("rollout_read"),
  sessionId: z.string().min(1).describe("Session ID, rollout:<sessionID>, or rollout slug from Project MEMORY.MD"),
  offset: numericInput(z.number().int().nonnegative()).optional().describe("Continue at the returned nextOffset."),
  limit: numericInput(z.number().int().min(200).max(20_000)).optional(),
})

export function rolloutMemoryResult(
  projectId: string,
  input: z.infer<typeof RolloutSearchInput> | z.infer<typeof RolloutReadInput>,
) {
  const origin = { scope: "project", authority: "historical_evidence_only" }
  if (input.action === "rollout_search") {
    const response = SessionRolloutMemory.search(projectId, { query: input.query, limit: input.maxResults })
    const count = response.results.length
    return {
      title: count ? `${count} session rollout matches` : "No session rollout matches",
      output: JSON.stringify({ ...origin, ...response }),
      metadata: {},
    }
  }

  const rollout = SessionRolloutMemory.read(projectId, {
    sessionID: input.sessionId,
    offset: input.offset,
    limit: input.limit,
    recordUsage: true,
  })
  return {
    title: rollout ? `Rollout: ${rollout.title}` : "Rollout summary not found",
    output: JSON.stringify(rollout
      ? { ...origin, rollout }
      : { error: `Session rollout summary ${input.sessionId} not found in this Project` }),
    metadata: {},
  }
}
