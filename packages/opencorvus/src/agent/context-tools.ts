/**
 * Shared context tools for stage agents.
 *
 * Extends basic codebase tools (read, glob, search_code, list)
 * with project knowledge tools (memory) and external research (web search).
 *
 * This gives requirements / architect / frontend-design style agents access to:
 * - Prior work and known patterns via memory
 * - External documentation via web search
 * - Full codebase exploration via codebase tools
 */
import { tool } from "ai"
import z from "zod"
import { createCodebaseToolFactory } from "@/engine/codebase-tools"
import { Memory } from "@/memory"
import { SessionRolloutMemory } from "@/memory/rollout-summary"
import { memoryQueryTerms } from "@/memory/search-text"
import { Instance } from "@/project/instance"

/**
 * Creates the full shared context tool set for read-only stage agents.
 *
 * @param taskWorkDir — If provided, overrides Instance.directory for codebase tools.
 *   Critical for eval tasks where the workspace is in a subdirectory.
 *
 * Includes:
 * - 4 codebase tools: read, glob, search_code, list
 * - 1 scoped memory tool: memory
 * Network retrieval tools such as websearch and webfetch are registry tools.
 * Do not add other same-name runtime extras here, because extras are merged
 * after registry tools by SessionLoop and would shadow permission/plugin
 * wrappers. SessionLoop injects SkillTool directly from the projected runtime
 * identity after this context set and the remaining turn tools are known.
 */
export function createAgentContextToolFactory(taskWorkDir?: string, onMaterialize?: (toolID: string) => void) {
  const codebase = createCodebaseToolFactory(taskWorkDir, onMaterialize)
  const projectId = Instance.project.id
  const materializeMemory = () => tool({
      description:
        "Read-only scoped memory for prior work, session rollout handoffs, known patterns, gotchas, and architectural decisions. " +
        "ALWAYS search memory before planning to leverage past experience. " +
        "Search labels each hit full_file or excerpt. Get retrieves the complete file for an excerpt. " +
        "Use rollout_search and rollout_read to inspect verified cross-session rollout summaries.",
      inputSchema: z.discriminatedUnion("action", [
        z.object({
          action: z.literal("search"),
          query: z.string().describe(Memory.searchQueryDescription),
          maxResults: z.coerce.number().int().min(1).max(50).default(8).describe("Max results (1-50)"),
          minScore: z.coerce.number().min(0).max(1).default(0.1).describe("Min relevance score (0-1)"),
        }),
        z.object({
          action: z.literal("get"),
          fileId: z.string().describe("Memory file ID from memory search results"),
        }),
        z.object({
          action: z.literal("rollout_search"),
          query: z.string().min(1).describe("Keywords, paths, or symbols to search across session rollout summaries"),
          maxResults: z.coerce.number().int().min(1).max(20).default(5),
        }),
        z.object({
          action: z.literal("rollout_read"),
          sessionId: z.string().min(1).describe("Session ID, rollout:<sessionID>, or rollout slug"),
          offset: z.coerce.number().int().nonnegative().optional(),
          limit: z.coerce.number().int().min(200).max(20000).optional(),
        }),
      ]),
      execute: async (params) => {
        if (params.action === "search") {
          const results = Memory.search({
            query: params.query,
            passageExcerpts: true,
            projectId,
            limit: params.maxResults,
            minScore: params.minScore,
          })
          if (results.length === 0) return "No memories found for this query."
          return results
            .map((r, i) => {
              const { snippet, textCoverage } = Memory.searchPreview(r, 600)
              return `[${i + 1}] ${r.fileTitle} (${r.kind}/${r.scope}, ${textCoverage}, score: ${r.score.toFixed(2)}, id: ${r.fileId})\n${snippet}`
            })
            .join("\n\n---\n\n")
        }

        if (params.action === "rollout_search") {
          const response = SessionRolloutMemory.search(projectId, {
            query: params.query,
            limit: params.maxResults,
          })
          if (response.results.length === 0) return "No session rollout summaries matched this query."
          return response.results
            .map(
              (r, i) =>
                `[${i + 1}] ${r.citation} (${r.slug}) | outcome: ${r.outcome} | uses: ${r.usageCount}\n` +
                `Title: ${r.title}\nHandoff: ${r.handoffSummary}\nExcerpt: ${r.excerpt}`,
            )
            .join("\n\n---\n\n")
        }

        if (params.action === "rollout_read") {
          const rollout = SessionRolloutMemory.read(projectId, {
            sessionID: params.sessionId,
            offset: params.offset,
            limit: params.limit,
            recordUsage: true,
          })
          if (!rollout) throw new Error(`Session rollout summary ${params.sessionId} not found`)
          const refs = rollout.pointers.length > 0 ? `\nPointers: ${rollout.pointers.join(", ")}` : ""
          return `# ${rollout.title} (${rollout.citation})\nOutcome: ${rollout.outcome} | Updated: ${new Date(rollout.sourceUpdatedAt).toISOString()}${refs}\nHandoff: ${rollout.handoffSummary}\n\n${rollout.content}`
        }

        const record = Memory.readFileInProject({ fileId: params.fileId, projectId })
        if (!record) throw new Error(`Memory file ${params.fileId} not found`)
        const { file, content } = record
        return `# ${file.title}\nKind: ${file.kind} | Scope: ${file.scope} | Source: ${file.source}\n\n${content}`
      },
    })
  return {
    materializeExact(toolID: string) {
      if (toolID === "memory") {
        onMaterialize?.(toolID)
        return materializeMemory()
      }
      return codebase.materializeExact(toolID)
    },
  }
}

// ---------------------------------------------------------------------------
// Pre-fetch context — gives the LLM a head start before tool calls
// ---------------------------------------------------------------------------

/**
 * Pre-fetch project context for injection into a stage-agent prompt.
 * Auto-recalls relevant memory so the LLM doesn't waste tool calls
 * on things we can provide upfront.
 */
export function prefetchContext(taskTitle: string, taskRequest: string): string {
  const sections: string[] = []
  const projectId = Instance.project.id

  // 1. Auto-recall memory with task keywords
  const keywords = extractKeywords(`${taskTitle} ${taskRequest}`)
  const recalled = keywords
    ? Memory.promptSection({
        query: keywords,
        projectId,
        limit: 5,
        minScore: 0.15,
        heading: "Auto-Recalled Memory",
        includeEpisodes: true,
      })
    : null
  if (recalled) sections.push(recalled)

  if (keywords) {
    const rollouts = SessionRolloutMemory.search(projectId, { query: keywords, limit: 3 }).results
    if (rollouts.length > 0) {
      const lines = ["## Auto-Recalled Session Handoffs"]
      for (const hit of rollouts) {
        const refs = hit.pointers.length > 0 ? ` (refs: ${hit.pointers.slice(0, 4).join(", ")})` : ""
        lines.push(`- ${hit.citation} [${hit.outcome}] ${hit.title}: ${hit.handoffSummary}${refs}`)
      }
      sections.push(lines.join("\n"))
    }
  }

  return sections.length > 0 ? sections.join("\n\n") : ""
}

const KEY_EXTRACT_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "may",
  "might",
  "can",
  "need",
  "must",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "with",
  "by",
  "from",
  "as",
  "into",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "的",
  "了",
  "是",
  "在",
  "有",
  "和",
  "与",
  "或",
  "不",
  "也",
  "就",
  "都",
  "而",
  "及",
  "把",
  "被",
  "让",
  "给",
  "对",
  "从",
  "到",
  "这",
  "那",
  "我",
  "你",
  "他",
  "她",
  "它",
  "们",
  "要",
  "会",
  "能",
  "可以",
  "已经",
  "然后",
  "如果",
  "因为",
  "所以",
])

function extractKeywords(text: string): string {
  return memoryQueryTerms(text)
    .filter((t) => t.length > 1 && !KEY_EXTRACT_STOPWORDS.has(t.toLowerCase()))
    .slice(0, 12)
    .join(" ")
}
