import { tool } from "ai"
import { FactCheckReviewSchema, validateFactCheckReviewSemantics, type FactCheckReview } from "./schema"
import { materializeExactTool } from "@/agent/exact-tool-factory"

export interface FactCheckCollector {
  review?: FactCheckReview
}

export function createFactCheckOutputTools() {
  const collector: FactCheckCollector = {}
  const toolFactories = {
    record_fact_check_review: () => tool({
      description:
        "Record the FactCheckReview required for Fact Check domain completion after inspecting claims. This tool does not end the streamed session. " +
        "The review classifies inspected claims as verified, corrected, or unresolved.",
      inputSchema: FactCheckReviewSchema,
      execute: async (review) => {
        const semanticError = validateFactCheckReviewSemantics(review)
        if (semanticError) return `Error: fact-check review failed semantic validation: ${semanticError}`
        collector.review = review
        return (
          `OK: fact-check review recorded ` +
          `(verified=${review.verified.length}, ` +
          `corrected=${review.corrected.length}, ` +
          `unresolved=${review.unresolved.length}, ` +
          `verdict=${review.overall_verdict})`
        )
      },
    }),
  }
  return {
    stageOwnedToolIDs: Object.keys(toolFactories),
    materializeExact: (toolID: string) => materializeExactTool(toolFactories, toolID),
    getCollector: () => collector,
  }
}
