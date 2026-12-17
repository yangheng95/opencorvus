import { tool } from "ai"
import z from "zod"
import { requireTask } from "@/engine/store"
import { PromptProjectionObservation } from "@/prompt/projection-observation"
import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"

const READ_CONTEXT_DECISION_GENERAL_CHAR_CAP = 5_500
const Cursor = z.object({ id: z.string().min(1), offset: z.number().int().nonnegative() }).strict()

const ReadContextInput = z.object({
  scope: z.literal("decisions"),
  cursor: Cursor.optional().describe("Omit on the first page. Reuse the returned cursor to continue."),
})

function continuation(id: string, offset: number) {
  return `\nContinue with read_context ${JSON.stringify({ scope: "decisions", cursor: { id, offset } })}`
}

async function decisions(taskID: string, cursor?: z.infer<typeof Cursor>): Promise<string> {
  const { decisionContextWindow, renderDecisionLine, DECISION_LOG_PROMPT_LIMIT } = await import("@/decision-log")
  const entries = decisionContextWindow(taskID, cursor?.id)
  if (cursor && entries[0]?.id !== cursor.id) throw new Error("Invalid decision cursor for this task")
  if (!entries.length) return "No context available yet."

  const cap = READ_CONTEXT_DECISION_GENERAL_CHAR_CAP
  let result = "## Decision Log (newest first)\n\n"
  for (const [index, entry] of entries.entries()) {
    if (index === DECISION_LOG_PROMPT_LIMIT) return result + continuation(entry.id, 0)
    const line = renderDecisionLine(entry) + "\n"
    const offset = index === 0 ? cursor?.offset ?? 0 : 0
    if (offset >= line.length || splitsSurrogatePair(line, offset)) throw new Error("Invalid decision cursor offset")
    const next = entries[index + 1]
    const reserve = next ? continuation(next.id, 0).length : 0
    if (result.length + line.length - offset + reserve <= cap) {
      result += line.slice(offset)
      continue
    }
    // Defer a whole entry whenever possible. Only split the first entry,
    // reserving space for the largest offset its continuation can need.
    if (index > 0) return result + continuation(entry.id, 0)
    const available = cap - result.length - continuation(entry.id, line.length).length
    const fragment = sliceUtf16(line, offset, offset + available)
    if (!fragment) throw new Error("Decision cursor exceeds the page budget")
    return result + fragment + continuation(entry.id, offset + fragment.length)
  }
  return result
}

export function createReadContextTool({ taskID }: { taskID: string }) {
  return {
    read_context: tool({
      description:
        "Read task decisions newest first. For another page, pass the exact continuation input returned by this tool. Use artifact_search, artifact_read and artifact_select for artifacts.",
      inputSchema: ReadContextInput,
      execute: async ({ cursor }: z.infer<typeof ReadContextInput>) => {
        requireTask(taskID)
        const result = await decisions(taskID, cursor)
        PromptProjectionObservation.record(result, "tool:read_context")
        return result
      },
    }),
  }
}
