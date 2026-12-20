import { tool } from "ai"
import { FactCheckItemSchema, type FactCheckItem } from "./schema"

export type FactCheckCollector = { fact_check_items: FactCheckItem[] }

export function factCheckRegistrationTool(role: "visual QA" | "integrity", collector: FactCheckCollector) {
  return tool({
    description: "Register one unverified factual claim for independent checking in the current review.",
    inputSchema: FactCheckItemSchema,
    execute: async (raw) => {
      const items = collector.fact_check_items
      items.push(FactCheckItemSchema.parse(raw))
      return `OK: ${role} fact_check_item registered (${items.length} total)`
    },
  })
}
