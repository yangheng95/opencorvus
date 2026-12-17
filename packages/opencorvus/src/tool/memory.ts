import z from "zod"
import { Memory } from "@/memory"
import { SessionMemory } from "@/memory/session-memory"
import { ProjectMemory } from "@/memory/project-memory"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { SessionRolloutMemory } from "@/memory/rollout-summary"
import { MemoryInjection } from "@/memory/injection"
import { ConversationHistory } from "@/memory/conversation-history"
import { Instance, runInstanceBackgroundWork } from "@/project/instance"
import { Database } from "@/storage/db"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Tool } from "./tool"

const MemoryKinds = ["note", "episode", "fact", "lesson", "profile"] as const
const historySessionFilter = z.string().min(1).optional().describe(
  "Optional filter for one exact session. For project-wide lookup, omit this field or use null when the schema requires the key.",
)

const DESCRIPTION = `Session/Project MEMORY.MD, Global USER_MEMORY.MD, session rollout handoff summaries, semantic notes, and redacted history search. Never store secrets (rules belong in AGENTS.md); verify \`authority="historical_evidence_only"\` against current files.
Organizer updates Project MEMORY.MD automatically; \`write\` saves a separate semantic note; \`rollout_read\` inspects verified cross-session rollout details; \`global_note\` records cross-project user preferences.
Actions: \`session_read\`, \`project_read\`, \`project_organize\`, \`rollout_list\`, \`rollout_search\`, \`rollout_read\`, \`global_read\`, \`global_note\`, \`search\`, \`get\`, \`write\`, \`list\`, \`delete\`, \`history_search\`, \`history_context\`.`

export const MemoryTool = Tool.define("memory", {
  description: DESCRIPTION,
  parameters: z.discriminatedUnion("action", [
    z.object({
      action: z.literal("session_read"),
    }),
    z.object({
      action: z.literal("project_read"),
      recoveryListOffset: z.coerce.number().int().nonnegative().optional(),
      recoveryOccurrenceID: z.string().min(1).optional(),
      offset: z.coerce.number().int().nonnegative().optional(),
      limit: z.coerce.number().int().min(1).max(4000).optional(),
    }),
    z.object({
      action: z.literal("project_organize"),
    }),
    z.object({
      action: z.literal("rollout_list"),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }),
    z.object({
      action: z.literal("rollout_search"),
      query: z.string().min(1),
      maxResults: z.coerce.number().int().min(1).max(50).optional(),
    }),
    z.object({
      action: z.literal("rollout_read"),
      sessionId: z
        .string()
        .min(1)
        .describe("Session ID, rollout:<sessionID>, or rollout slug from Project MEMORY.MD"),
      offset: z.coerce.number().int().nonnegative().optional(),
      limit: z.coerce.number().int().min(200).max(20000).optional(),
    }),
    z.object({
      action: z.literal("global_read"),
    }),
    z.object({
      action: z.literal("global_note"),
      content: z
        .string()
        .min(1)
        .describe("Reusable cross-project user preference or workflow habit (never repo-specific paths or secrets)"),
    }),
    z.object({
      action: z.literal("search"),
      query: z.string(),
      maxResults: z.coerce.number().int().min(1).max(50).optional(),
      minScore: z.coerce.number().min(0).max(1).optional(),
    }),
    z.object({
      action: z.literal("get"),
      fileId: z.string(),
    }),
    z.object({
      action: z.literal("write"),
      title: z.string(),
      content: z.string(),
      kind: z.enum(MemoryKinds).optional(),
      key: z.string().optional(),
      workspace_markdown: z.boolean().optional().describe("Also append .opencorvus/MEMORY.md"),
    }),
    z.object({
      action: z.literal("list"),
    }),
    z.object({
      action: z.literal("delete"),
      fileId: z.string(),
    }),
    z.object({
      action: z.literal("history_search"),
      query: z.string().min(1),
      maxResults: z.coerce.number().int().min(1).max(20).optional(),
      contextWindow: z.coerce.number().int().min(0).max(3).optional(),
      sessionID: historySessionFilter,
      excludeCurrentSession: z.boolean().optional(),
      includeArchived: z.boolean().optional(),
    }),
    z.object({
      action: z.literal("history_context"),
      messageID: z.string().min(1).describe("An exact project message ID alone locates its owning session and attachmentRefs."),
      sessionID: historySessionFilter,
      targetOffset: z.coerce.number().int().optional(),
      attachmentOffset: z.coerce.number().int().nonnegative().optional().describe(
        "history_context returns project attachmentRefs. Match partID, role and zero-based fileIndex. A region's imageRegion gives oriented source pixels, crop rectangle and actual output dimensions. Use locator directly for read.filePath and write.attachmentUrl or expectedAttachmentUrl. Use url for links. Continue with nextAttachmentOffset.",
      ),
      before: z.coerce.number().int().min(0).max(10).optional(),
      after: z.coerce.number().int().min(0).max(10).optional(),
      maxCharsPerMessage: z.coerce.number().int().min(200).max(4000).optional(),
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
        const { CrossSessionMemoryCoordinator } = await import("@/memory/cross-session-coordinator")
        const sync = await CrossSessionMemoryCoordinator.syncProject({
          projectID: projectId,
          excludeSessionID: ctx.sessionID,
          minIdleMs: 0,
          abort: ctx.abort,
        })
        return {
          title: "Project MEMORY.MD organization requested",
          output: JSON.stringify({
            scope: "project",
            result: sync.projectMemory,
            extraction: sync.extraction,
            document: ProjectMemory.read(projectId),
          }),
          metadata: {},
        }
      }

      case "rollout_list": {
        const rollouts = SessionRolloutMemory.list(projectId, { limit: params.limit })
        return {
          title: `${rollouts.length} session rollout summaries`,
          output: JSON.stringify({
            scope: "project",
            authority: "historical_evidence_only",
            rollouts,
          }),
          metadata: {},
        }
      }

      case "rollout_search": {
        const response = SessionRolloutMemory.search(projectId, {
          query: params.query,
          limit: params.maxResults,
        })
        return {
          title:
            response.results.length > 0
              ? `${response.results.length} session rollout matches`
              : "No session rollout matches",
          output: JSON.stringify({
            scope: "project",
            authority: "historical_evidence_only",
            ...response,
          }),
          metadata: {},
        }
      }

      case "rollout_read": {
        const rollout = SessionRolloutMemory.read(projectId, {
          sessionID: params.sessionId,
          offset: params.offset,
          limit: params.limit,
          recordUsage: true,
        })
        if (!rollout) {
          return {
            title: "Rollout summary not found",
            output: JSON.stringify({
              error: `Session rollout summary ${params.sessionId} not found in this Project`,
            }),
            metadata: {},
          }
        }
        return {
          title: `Rollout: ${rollout.title}`,
          output: JSON.stringify({
            scope: "project",
            authority: "historical_evidence_only",
            rollout,
          }),
          metadata: {},
        }
      }

      case "global_read": {
        const document = GlobalUserMemory.read()
        return {
          title: GlobalUserMemory.filename,
          output: JSON.stringify({ scope: "global", document }),
          metadata: {},
        }
      }

      case "global_note": {
        const safeContent = redactInlinePayloads(params.content)
        const note = GlobalUserMemory.addNote({
          content: safeContent,
          sourceProjectID: projectId,
          sourceSessionID: ctx.sessionID,
        })
        void runInstanceBackgroundWork(`global-user-memory.note:${note.id}`, async (signal) => {
          await GlobalUserMemory.organize({ sessionID: ctx.sessionID, abort: signal })
        }).catch(() => undefined)
        return {
          title: "Saved global user preference note",
          output: JSON.stringify({
            scope: "global",
            note,
            document: GlobalUserMemory.read(),
          }),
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
        const safeTitle = redactInlinePayloads(params.title)
        const safeContent = redactInlinePayloads(params.content)
        const file = Memory.writeFile({
          title: safeTitle,
          content: safeContent,
          source: "agent",
          projectId,
          kind: params.kind,
          key: params.key,
        })
        const workspaceMarkdown = params.workspace_markdown
          ? await MemoryInjection.appendWorkspaceMemoryEntry({
              entry: `${safeTitle}: ${safeContent}`,
              section: params.kind ? params.kind[0]!.toUpperCase() + params.kind.slice(1) : undefined,
              workspaceRoot: Instance.directory,
            })
          : undefined
        return {
          title: `Saved: ${safeTitle}`,
          output: JSON.stringify({
            fileId: file.id,
            title: safeTitle,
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
          attachmentOffset: params.attachmentOffset,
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
