import z from "zod"
import { Memory } from "@/memory"
import { SessionMemory } from "@/memory/session-memory"
import { ProjectMemory } from "@/memory/project-memory"
import { ProjectMemoryOrganizer } from "@/memory/project-memory-organizer"
import { MemoryInjection } from "@/memory/injection"
import { ConversationHistory } from "@/memory/conversation-history"
import { Instance } from "@/project/instance"
import { Database } from "@/storage/db"
import { Tool } from "./tool"

const MemoryKinds = ["note", "episode", "fact", "lesson", "profile"] as const

const DESCRIPTION = `Access Session MEMORY.MD (read-only compaction checkpoint), Project MEMORY.MD (read-only Organizer summary), reusable Project semantic memory, and redacted historical Project conversation search. Never store secrets/credentials; durable repo rules belong in AGENTS.md. Treat historical records as background evidence (\`authority="historical_evidence_only"\`) and verify against current files.
Actions: \`session_read\`, \`project_read\` (optional \`recoveryOccurrenceID\` paging), \`project_organize\`, \`search\`, \`get\`, \`write\` (optional \`workspace_markdown: true\` for \`.opencorvus/MEMORY.md\`), \`list\`, \`delete\`, \`history_search\`, \`history_context\`.`

export const MemoryTool = Tool.define("memory", {
  description: DESCRIPTION,
  parameters: z.discriminatedUnion("action", [
    z.object({
      action: z.literal("session_read"),
    }),
    z.object({
      action: z.literal("project_read"),
      recoveryListOffset: z.number().int().nonnegative().optional().describe("Unresolved list offset; continue at unresolvedNextOffset"),
      recoveryOccurrenceID: z.string().min(1).optional().describe("Unresolved occurrence ID to inspect"),
      offset: z.number().int().nonnegative().optional().describe("UTF-16 offset in evidence; continue at nextOffset"),
      limit: z.number().int().min(1).max(4000).optional().describe("Max UTF-16 units per page (default 4000)"),
    }),
    z.object({
      action: z.literal("project_organize"),
    }),
    z.object({
      action: z.literal("search"),
      query: z.string().describe(Memory.searchQueryDescription + " Also returns matching Project MEMORY.MD excerpt."),
      maxResults: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(1).max(50).optional(),
        )
        .describe("Max ranked results (1-50)"),
      minScore: z
        .preprocess((value) => (typeof value === "string" ? Number(value) : value), z.number().min(0).max(1).optional())
        .describe("Min relevance score (0-1)"),
    }),
    z.object({
      action: z.literal("get"),
      fileId: z.string().describe("Semantic-memory file ID"),
    }),
    z.object({
      action: z.literal("write"),
      title: z.string().describe("Short title"),
      content: z.string().describe("Markdown reusable project knowledge"),
      kind: z.enum(MemoryKinds).optional().describe("Memory kind"),
      key: z.string().optional().describe("Stable idempotent upsert key (omit for new file; must keep a letter/digit)"),
      workspace_markdown: z
        .boolean()
        .optional()
        .describe("If true, also append a redacted bullet to `.opencorvus/MEMORY.md`"),
    }),
    z.object({
      action: z.literal("list"),
    }),
    z.object({
      action: z.literal("delete"),
      fileId: z.string().describe("Semantic-memory file ID"),
    }),
    z.object({
      action: z.literal("history_search"),
      query: z
        .string()
        .min(1)
        .describe("Keywords from prior Project user inputs; use matchOffset with history_context for excerpts"),
      maxResults: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(1).max(20).optional(),
        )
        .describe("Max hits (default 8, max 20)"),
      contextWindow: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(0).max(3).optional(),
        )
        .describe("Surrounding visible messages per hit (default 1, max 3)"),
      sessionID: z.string().min(1).optional().describe("Restrict to one Session ID"),
      excludeCurrentSession: z.boolean().optional().describe("Exclude current Session (default false)"),
      includeArchived: z.boolean().optional().describe("Include archived Sessions (default true)"),
    }),
    z.object({
      action: z.literal("history_context"),
      sessionID: z.string().min(1).optional().describe("Optional source Session ID"),
      messageID: z.string().min(1).describe("Exact Project Message ID"),
      targetOffset: z
        .preprocess((value) => (typeof value === "string" ? Number(value) : value), z.number().int().optional())
        .describe("UTF-16 start offset (use nextOffset or negative from end; nonzero defaults to target alone)"),
      before: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(0).max(10).optional(),
        )
        .describe("Messages before target (default 2 at offset 0, max 10)"),
      after: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(0).max(10).optional(),
        )
        .describe("Messages after target (default 4 at offset 0, max 10)"),
      maxCharsPerMessage: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(200).max(4000).optional(),
        )
        .describe("Max UTF-16 units per message (default 1500, 200-4000)"),
    }),
  ]),
  async execute(params, ctx) {
    const projectId = Instance.project.id

    switch (params.action) {
      case "session_read": {
        const document = await SessionMemory.read(ctx.sessionID)
        return {
          title: document ? SessionMemory.filename : "Session memory empty",
          output: JSON.stringify({ scope: "session", document }),
          metadata: {},
        }
      }

      case "project_read": {
        if (params.recoveryOccurrenceID) {
          return {
            title: "Historical Project input awaiting owner resolution",
            output: JSON.stringify(
              ProjectMemory.readRecovery(projectId, {
                occurrenceID: params.recoveryOccurrenceID,
                offset: params.offset,
                limit: params.limit,
              }),
            ),
            metadata: {},
          }
        }
        const document = ProjectMemory.read(projectId, { unresolvedOffset: params.recoveryListOffset })
        return {
          title: ProjectMemory.filename,
          output: JSON.stringify({ scope: "project", document }),
          metadata: {},
        }
      }

      case "project_organize": {
        const result = await ProjectMemoryOrganizer.run({
          projectID: projectId,
          abort: ctx.abort,
        })
        return {
          title: "Project MEMORY.MD organization requested",
          output: JSON.stringify({ scope: "project", result, document: ProjectMemory.read(projectId) }),
          metadata: {},
        }
      }

      case "search": {
        const { results, projectDocument } = Database.transaction((db) => ({
          results: Memory.search({
            query: params.query,
            passageExcerpts: true,
            projectId,
            limit: params.maxResults,
            minScore: params.minScore,
          }),
          projectDocument: ProjectMemory.readExcerptInTransaction(db, projectId, params.query),
        }))
        const formatted = results.map((result) => ({
          fileId: result.fileId,
          fileTitle: result.fileTitle,
          kind: result.kind,
          key: result.key,
          chunkCreatedAt: new Date(result.timeCreated).toISOString(),
          source: result.source,
          importance: result.importance,
          confidence: result.confidence,
          score: Number(result.score.toFixed(4)),
          ...Memory.searchPreview(result, 700),
          citation: `memory:${result.fileId}`,
        }))
        return {
          title: formatted.length > 0 ? `${formatted.length} memories found` : projectDocument?.filename ?? "No memories found",
          output: JSON.stringify({ results: formatted, query: params.query, projectDocument }),
          metadata: {},
        }
      }

      case "get": {
        const record = Memory.readFileInProject({ fileId: params.fileId, projectId })
        if (!record) {
          return {
            title: "Not found",
            output: JSON.stringify({ error: `Memory file ${params.fileId} not found` }),
            metadata: {},
          }
        }
        const { file, content } = record
        return {
          title: file.title,
          output: JSON.stringify({
            fileId: file.id,
            title: file.title,
            source: file.source,
            kind: file.kind,
            key: file.key,
            updatedAt: new Date(file.timeUpdated).toISOString(),
            importance: file.importance,
            confidence: file.confidence,
            text: content,
          }),
          metadata: {},
        }
      }

      case "write": {
        const file = Memory.writeFile({
          title: params.title,
          content: params.content,
          source: "agent",
          projectId,
          kind: params.kind,
          key: params.key,
        })
        const workspaceMarkdown = params.workspace_markdown
          ? await MemoryInjection.appendWorkspaceMemoryEntry({
              entry: `${params.title}: ${params.content}`,
              section: params.kind ? params.kind[0]!.toUpperCase() + params.kind.slice(1) : undefined,
              workspaceRoot: Instance.directory,
            })
          : undefined
        return {
          title: `Saved: ${params.title}`,
          output: JSON.stringify({
            fileId: file.id,
            title: params.title,
            kind: file.kind,
            key: file.key,
            importance: file.importance,
            confidence: file.confidence,
            ...(workspaceMarkdown ? { workspaceMarkdown } : {}),
          }),
          metadata: {},
        }
      }

      case "list": {
        const files = Memory.listFiles({ projectId })
        return {
          title: `${files.length} memory files`,
          output: JSON.stringify({
            files: files.map((file) => ({
              id: file.id,
              title: file.title,
              source: file.source,
              kind: file.kind,
              key: file.key,
              importance: file.importance,
              confidence: file.confidence,
              created: new Date(file.timeCreated).toISOString(),
            })),
          }),
          metadata: {},
        }
      }

      case "delete": {
        const file = Memory.deleteFileInProject({ fileId: params.fileId, projectId })
        if (!file) {
          return {
            title: "Not found",
            output: JSON.stringify({ error: `Memory file ${params.fileId} not found` }),
            metadata: {},
          }
        }
        return {
          title: `Deleted: ${file.title}`,
          output: JSON.stringify({ deleted: true, fileId: params.fileId, title: file.title }),
          metadata: {},
        }
      }

      case "history_search": {
        const response = ConversationHistory.search({
          query: params.query,
          projectId,
          sessionID: params.sessionID,
          excludeSessionID: params.excludeCurrentSession ? ctx.sessionID : undefined,
          includeArchived: params.includeArchived,
          limit: params.maxResults,
          contextWindow: params.contextWindow,
        })
        return {
          title:
            response.results.length > 0
              ? `${response.results.length} historical conversation matches`
              : "No historical conversation matches",
          output: JSON.stringify(response),
          metadata: {},
        }
      }

      case "history_context": {
        const response = ConversationHistory.readContext({
          projectId,
          sessionID: params.sessionID,
          messageID: params.messageID,
          targetOffset: params.targetOffset,
          before: params.before,
          after: params.after,
          maxCharsPerMessage: params.maxCharsPerMessage,
        })
        if (!response) {
          const scope = params.sessionID ? ` in session ${params.sessionID}` : ""
          return {
            title: "Not found",
            output: JSON.stringify({
              error: `Historical message ${params.messageID}${scope} not found in this Project`,
            }),
            metadata: {},
          }
        }
        return {
          title: `History context: ${response.session.title}`,
          output: JSON.stringify(response),
          metadata: {},
        }
      }
    }
  },
})
