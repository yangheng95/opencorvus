import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { Memory } from "@/memory"
import { SessionMemory } from "@/memory/session-memory"
import { ProjectMemory } from "@/memory/project-memory"
import { memoryPolicy } from "@/memory/policy"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import * as SessionRolloutMemory from "@/memory/rollout-summary-facts"
import { ConversationHistory } from "@/memory/conversation-history"
import { Instance, runInstanceBackgroundWork } from "@/project/instance"
import { Database } from "@/storage/db"
import { Tool } from "./tool"
import { RolloutReadInput, RolloutSearchInput, rolloutMemoryResult } from "./rollout-memory"

const MemoryKinds = ["note", "episode", "fact", "lesson", "profile"] as const
const historySessionFilter = z.string().min(1).optional().describe(
  "Exact session. Omit or pass null for the project.",
)

const DESCRIPTION = `Read session or project MEMORY.MD, global USER_MEMORY.MD, rollout handoffs, semantic notes and redacted history. Never store secrets. Put rules in AGENTS.md. Verify \`authority="historical_evidence_only"\` against current files.
The Organizer updates Project MEMORY.MD automatically. \`write\` saves a separate semantic note. Use \`global_note\` for cross-project preferences or habits without repository paths.
For history_context attachmentRefs, match partID, role and zero-based fileIndex. For inspected originals, pass ref.read directly to read or as a files entry. Use locator for other read.filePath values, write.attachmentUrl or expectedAttachmentUrl. Use url for links. imageRegion gives oriented source pixels, crop and output dimensions, and pixelRGBA for measured points.`

export const MemoryTool = Tool.define("memory", {
  description: DESCRIPTION,
  parameters: z.discriminatedUnion("action", [
    z.object({
      action: z.enum(["session_read", "project_organize", "global_read", "list"]),
    }),
    z.object({
      action: z.literal("project_read").describe("Read project docs or recovery items. For pages use offset (chars from 0) and limit, then nextOffset. Omit both for full docs."),
      recoveryListOffset: numericInput(z.number().int().nonnegative()).optional(),
      recoveryOccurrenceID: z.string().min(1).optional(),
      offset: numericInput(z.number().int().nonnegative()).optional(),
      limit: numericInput(z.number().int().min(1).max(4000)).optional(),
    }),
    z.object({
      action: z.literal("rollout_list"),
      limit: numericInput(z.number().int().min(1).max(100)).optional(),
    }),
    RolloutSearchInput,
    RolloutReadInput,
    z.object({
      action: z.literal("global_note"),
      content: GlobalUserMemory.globalNoteContent,
    }).strict(),
    z.object({
      action: z.literal("search"),
      query: z.string(),
      maxResults: numericInput(z.number().int().min(1).max(50)).optional(),
      minScore: numericInput(z.number().min(0).max(1)).optional(),
    }).strict(),
    z.object({
      action: z.enum(["get", "delete"]),
      fileId: z.string(),
    }).strict(),
    z.object({
      action: z.literal("write"),
      title: z.string().refine((value) => value.trim().length > 0, "Title must contain non-whitespace text"),
      content: z.string().refine((value) => value.trim().length > 0, "Content must contain non-whitespace text"),
      kind: z.enum(MemoryKinds).optional(),
      key: z
        .string()
        .optional()
        .describe(
          `Optional stable key within (project, kind). Normalized to lowercase ASCII/Unicode tokens and capped at ${Memory.MAX_KEY_CODE_UNITS} UTF-16 code units; writing to an existing canonical key replaces that record.`,
        ),
    }).strict(),
    z.object({
      action: z.literal("history_search"),
      query: z.string().min(1),
      maxResults: numericInput(z.number().int().min(1).max(20)).optional(),
      contextWindow: numericInput(z.number().int().min(0).max(3)).optional(),
      sessionID: historySessionFilter,
      excludeCurrentSession: z.boolean().optional(),
      includeArchived: z.boolean().optional(),
    }).strict(),
    z.object({
      action: z.literal("history_context"),
      messageID: z.string().min(1).describe("Project message ID identifies the session and attachmentRefs."),
      sessionID: historySessionFilter,
      targetOffset: numericInput(z.number().int()).optional(),
      attachmentOffset: numericInput(z.number().int().nonnegative()).optional().describe(
        "Continue attachmentRefs with nextAttachmentOffset.",
      ),
      before: numericInput(z.number().int().min(0).max(10)).optional(),
      after: numericInput(z.number().int().min(0).max(10)).optional(),
      maxCharsPerMessage: numericInput(z.number().int().min(200).max(4000)).optional(),
    }).strict(),
  ]),
  async execute(params, ctx) {
    const { config } = await Tool.sessionOptions(ctx)
    const policy = memoryPolicy(config.experimental?.memory)
    const global = params.action === "global_read" || params.action === "global_note"
    const preferences = global ? await GlobalUserMemory.policy() : undefined
    if (!policy.enabled || (preferences && (!preferences.enabled || !policy.globalEnabled))) {
      const code = policy.enabled ? "global_memory_disabled" : "memory_disabled"
      const error = policy.enabled ? "Global memory is disabled" : "Memory is disabled"
      return { title: error, output: JSON.stringify({ code, error }), metadata: {} }
    }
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
        const document = ProjectMemory.read(projectId, {
          unresolvedOffset: params.recoveryListOffset,
          offset: params.offset,
          limit: params.limit,
        })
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

      case "rollout_search":
      case "rollout_read":
        return rolloutMemoryResult(projectId, params)

      case "global_read": {
        const document = GlobalUserMemory.read(preferences)
        return {
          title: GlobalUserMemory.filename,
          output: JSON.stringify({ scope: "global", document }),
          metadata: {},
        }
      }

      case "global_note": {
        const note = GlobalUserMemory.addNote({
          content: params.content,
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
            document: GlobalUserMemory.read(preferences),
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
        const file = Memory.writeFile({
          title: params.title,
          content: params.content,
          source: "agent",
          projectId,
          kind: params.kind,
          key: params.key,
          rejectClippedOverwrite: true,
        })
        return {
          title: `Saved: ${file.title}`,
          output: JSON.stringify({
            fileId: file.id,
            title: file.title,
            kind: file.kind,
            key: file.key,
            importance: file.importance,
            confidence: file.confidence,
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
