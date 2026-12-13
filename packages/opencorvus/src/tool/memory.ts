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
      recoveryListOffset: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Unresolved source-list offset; continue at document.unresolvedNextOffset until null"),
      recoveryOccurrenceID: z
        .string()
        .min(1)
        .optional()
        .describe("Original unresolved occurrence from Project memory status"),
      offset: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("UTF-16 code-unit offset within that original canonical evidence; continue at nextOffset"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(4000)
        .optional()
        .describe("Maximum evidence UTF-16 code units per page (4000 by default)"),
    }),
    z.object({
      action: z.literal("project_organize"),
    }),
    z.object({
      action: z.literal("search"),
      query: z.string().describe(Memory.searchQueryDescription + " Also returns a matching excerpt of the current Project MEMORY.MD separately from notes."),
      maxResults: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(1).max(50).optional(),
        )
        .describe("Maximum number of ranked memory search results to return"),
      minScore: z
        .preprocess((value) => (typeof value === "string" ? Number(value) : value), z.number().min(0).max(1).optional())
        .describe("Minimum relevance score from 0 to 1"),
    }),
    z.object({
      action: z.literal("get"),
      fileId: z.string().describe("Project semantic-memory file ID to retrieve"),
    }),
    z.object({
      action: z.literal("write"),
      title: z.string().describe("Short descriptive title"),
      content: z.string().describe("Markdown content containing reusable project knowledge"),
      kind: z.enum(MemoryKinds).optional().describe("Semantic-memory kind"),
      key: z.string().optional().describe(
        "Stable identifier for idempotent project-memory upserts. Omit for a new file; a provided key must retain a Unicode letter or number after normalization.",
      ),
      workspace_markdown: z
        .boolean()
        .optional()
        .describe(
          "When true, also append a concise secret-redacted bullet into human-editable `.opencorvus/MEMORY.md` so future sessions and operators can inspect it directly.",
        ),
    }),
    z.object({
      action: z.literal("list"),
    }),
    z.object({
      action: z.literal("delete"),
      fileId: z.string().describe("Project semantic-memory file ID to delete"),
    }),
    z.object({
      action: z.literal("history_search"),
      query: z
        .string()
        .min(1)
        .describe(
          "Keywords from prior user inputs in this Project. full_message covers the entire sanitized input. For an excerpt, use matchOffset as history_context targetOffset or subtract space for preceding text. context.hasOlder/hasNewer indicate messages beyond the window.",
        ),
      maxResults: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(1).max(20).optional(),
        )
        .describe("Maximum number of matched historical user inputs to return (default 8, max 20)"),
      contextWindow: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(0).max(3).optional(),
        )
        .describe("Number of visible messages to include before and after each hit (default 1, max 3)"),
      sessionID: z.string().min(1).optional().describe("Optional Session ID to restrict search within one Session"),
      excludeCurrentSession: z
        .boolean()
        .optional()
        .describe("When true, exclude the current Session from results (default false so pre-compaction turns remain searchable)"),
      includeArchived: z
        .boolean()
        .optional()
        .describe("Whether to include archived Sessions in this Project (default true)"),
    }),
    z.object({
      action: z.literal("history_context"),
      sessionID: z.string().min(1).optional().describe("Optional constraint when the source Session ID is known"),
      messageID: z.string().min(1).describe("Exact Message ID from this Project, including a citation in memory. A message ID alone is sufficient."),
      targetOffset: z
        .preprocess((value) => (typeof value === "string" ? Number(value) : value), z.number().int().optional())
        .describe(
          "UTF-16 start in the sanitized target. Use its nextOffset to continue until null, or a negative offset from the end (e.g. -500 for the final 500 units). Nonzero offsets default to the target alone.",
        ),
      before: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(0).max(10).optional(),
        )
        .describe("Visible messages before the target (default 2 at offset 0, otherwise 0, max 10)"),
      after: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(0).max(10).optional(),
        )
        .describe("Visible messages after the target (default 4 at offset 0, otherwise 0, max 10)"),
      maxCharsPerMessage: z
        .preprocess(
          (value) => (typeof value === "string" ? Number(value) : value),
          z.number().int().min(200).max(4000).optional(),
        )
        .describe("Maximum UTF-16 code units per returned message (default 1500, range 200-4000)"),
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
