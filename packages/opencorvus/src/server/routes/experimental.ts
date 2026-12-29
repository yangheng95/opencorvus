import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import z from "zod"
import { ToolRegistry } from "../../tool/registry"
import { builtInToolProviderState } from "@/tool/global-tools"
import { Config } from "@/config/config"
import { Worktree } from "../../worktree"
import { Workspace } from "../../workspace/workspace"
import { MCP } from "../../mcp"
import { Instance } from "../../project/instance"
import { Project } from "../../project/project"
import { TaskPlan } from "../../memory/task-plan"
import { SessionMemory } from "../../memory/session-memory"
import { ProjectMemory } from "../../memory/project-memory"
import { MemoryInjection } from "../../memory/injection"
import { CrossSessionMemoryCoordinator } from "../../memory/cross-session-coordinator"
import { SessionRolloutMemory } from "../../memory/rollout-summary"
import { EventJobCreateInput, EventJobUpdateInput, EventJobView } from "../../scheduler/event-contracts"
import { EventService } from "../../scheduler/event-service"
import { canonicalToolInputSchema } from "@/provider/tool-execution-input"
import { badRequestOrNamedErrorResponse, errors, namedErrorResponse, WorktreeNotGitResponse } from "../error"
import { decimalCursor, HttpEmptyQuery, httpQueryLimit } from "../query-schema"
import { lazy } from "@opencorvus-ai/util/lazy"
import { NotFoundError } from "../../storage/db"
import { assertActiveProjectSession } from "../active-project-session"
import { ProjectWorktreeDeleteReceipt } from "@opencorvus-ai/transport-protocol"
const WorkspaceConflict = namedErrorResponse(
  "Workspace identity or lifecycle conflict",
  "WorkspaceLifecycleIdentityConflictError",
  "WorkspaceLifecycleAdmissionConflictError",
  "WorkspaceLifecyclePendingError",
)

// Workspace shape for the workspace sub-tree (mounted at /workspace)
const WorkspaceRoutes = lazy(() =>
  new Hono()
    .post(
      "/:id",
      describeRoute({
        summary: "Create workspace",
        description: "Create a workspace for the current project.",
        operationId: "experimental.workspace.create",
        responses: {
          200: {
            description: "Workspace created",
            content: { "application/json": { schema: resolver(Workspace.Info) } },
          },
          ...errors(400, 503),
          409: WorkspaceConflict,
          412: WorktreeNotGitResponse,
        },
      }),
      validator(
        "param",
        z.object({
          id: Workspace.Info.shape.id,
        }),
      ),
      validator("json", z.object({}).strict()),
      async (c) => {
        const { id } = c.req.valid("param")
        const workspace = await Workspace.create({
          id,
          projectID: Instance.project.id,
        })
        return c.json(workspace)
      },
    )
    .get(
      "/",
      describeRoute({
        summary: "List workspaces",
        description: "List all workspaces.",
        operationId: "experimental.workspace.list",
        responses: {
          200: {
            description: "Workspaces",
            content: { "application/json": { schema: resolver(z.array(Workspace.Info)) } },
          },
          ...errors(400),
        },
      }),
      validator("query", ProjectScopedRouteQuery),
      async (c) => {
        return c.json(Workspace.list(Instance.project))
      },
    )
    .delete(
      "/:id",
      describeRoute({
        summary: "Remove workspace",
        description: "Remove an existing workspace.",
        operationId: "experimental.workspace.remove",
        responses: {
          200: {
            description: "Workspace removed",
            content: { "application/json": { schema: resolver(Workspace.Info) } },
          },
          ...errors(400, 404, 503),
          409: WorkspaceConflict,
        },
      }),
      validator(
        "param",
        z.object({
          id: Workspace.Info.shape.id,
        }),
      ),
      async (c) => {
        const { id } = c.req.valid("param")
        return c.json(await Workspace.remove({ id, projectID: Instance.project.id }))
      },
    ),
)

const EventJobBadRequest = badRequestOrNamedErrorResponse(
  "Invalid event task input or lifecycle transition",
  EventService.EventJobValidationError.Schema,
)

const ProjectScopedRouteQuery = z
  .object({
    directory: z.string().optional(),
  })
  .strict()

export const ExperimentalRoutes = lazy(() =>
  new Hono()
    // === tool / worktree ===
    .get(
      "/tool/ids",
      describeRoute({
        summary: "List tool IDs",
        description: "Get built-in and dynamic tool IDs registered in the current project.",
        operationId: "tool.ids",
        responses: {
          200: {
            description: "Tool IDs",
            content: {
              "application/json": {
                schema: resolver(z.array(z.string()).meta({ ref: "ToolIDs" })),
              },
            },
          },
          ...errors(400),
        },
      }),
      async (c) => {
        return c.json(await ToolRegistry.ids())
      },
    )
    .get(
      "/tool",
      describeRoute({
        summary: "List tools",
        description:
          "List available built-in and dynamic registry tool definitions for this project. Active package and MCP tools are projected separately at runtime.",
        operationId: "tool.list",
        responses: {
          200: {
            description: "Tools",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .array(
                      z
                        .object({
                          id: z.string(),
                          description: z.string(),
                          parameters: z.record(z.string(), z.unknown()).describe("JSON Schema for tool input"),
                        })
                        .meta({ ref: "ToolListItem" }),
                    )
                    .meta({ ref: "ToolList" }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      async (c) => {
        const config = await Config.get()
        const available = (await ToolRegistry.all()).filter((item) => builtInToolProviderState(item.id, config) === "available")
        const tools = await Promise.all(available.map((item) => ToolRegistry.initialize(item, { config })))
        return c.json(
          tools.map((t) => ({
            id: t.id,
            description: t.description,
            parameters: canonicalToolInputSchema(t.parameters).jsonSchema,
          })),
        )
      },
    )
    .post(
      "/worktree",
      describeRoute({
        summary: "Create worktree",
        description: "Create a new git worktree for the current project and run any configured startup scripts.",
        operationId: "worktree.create",
        responses: {
          200: {
            description: "Worktree created",
            content: { "application/json": { schema: resolver(Worktree.CreatedInfo) } },
          },
          ...errors(400),
          409: WorkspaceConflict,
          412: WorktreeNotGitResponse,
        },
      }),
      validator("json", Worktree.CreateInput.optional()),
      async (c) => {
        const body = c.req.valid("json")
        const worktree = await Worktree.create(body)
        return c.json(worktree)
      },
    )
    .route("/workspace", WorkspaceRoutes())
    .get(
      "/worktree",
      describeRoute({
        summary: "List worktrees",
        description: "List all sandbox worktrees for the current project.",
        operationId: "worktree.list",
        responses: {
          200: {
            description: "List of worktree directories",
            content: { "application/json": { schema: resolver(z.array(z.string())) } },
          },
          ...errors(400),
        },
      }),
      validator("query", ProjectScopedRouteQuery),
      async (c) => {
        const sandboxes = await Project.sandboxes(Instance.project.id)
        return c.json(sandboxes)
      },
    )
    .delete(
      "/worktree",
      describeRoute({
        summary: "Remove a worktree by directory and occurrenceID and report preserved cleanup",
        description: "Remove a git worktree and delete its branch.",
        operationId: "worktree.remove",
        responses: {
          200: {
            description: "Worktree removed",
            content: { "application/json": { schema: resolver(ProjectWorktreeDeleteReceipt) } },
          },
          ...errors(400, 404, 503),
          409: namedErrorResponse("Worktree or workspace changed or contains uncommitted changes", "WorktreeOccurrenceChangedError",
            "WorktreeDirtyError", "WorkspaceLifecycleIdentityConflictError",
            "WorkspaceLifecycleAdmissionConflictError", "WorkspaceLifecyclePendingError"),
          412: WorktreeNotGitResponse,
        },
      }),
      validator("json", Worktree.RemoveInput),
      async (c) => {
        const body = c.req.valid("json")
        const result = await Worktree.removeProjectWorktree(body)
        return c.json(ProjectWorktreeDeleteReceipt.parse(result.receipt))
      },
    )
    .post(
      "/worktree/reset",
      describeRoute({
        summary: "Reset worktree",
        description:
          "Reset a worktree branch with an immutable operationID. Reuse the same ID to recover that operation; use a new ID for a new explicit reset.",
        operationId: "worktree.reset",
        responses: {
          200: {
            description: "Worktree reset",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          409: {
            description: "Worktree startup outcome is unknown; existing files are preserved",
            content: { "application/json": { schema: resolver(Worktree.StartupOutcomeUnknownError.Schema) } },
          },
          412: WorktreeNotGitResponse,
          ...errors(400, 404),
        },
      }),
      validator("json", Worktree.reset.schema),
      async (c) => {
        const body = c.req.valid("json")
        try {
          await Worktree.resetProjectWorktree(body)
        } catch (error) {
          if (Worktree.StartupOutcomeUnknownError.isInstance(error)) return c.json(error.toObject(), 409)
          throw error
        }
        return c.json(true)
      },
    )
    // === event schedule (delegates to scheduler service layer) ===
    .get(
      "/event-schedule",
      describeRoute({
        summary: "List event-triggered tasks",
        operationId: "experimental.eventschedule.list",
        responses: {
          200: {
            description: "Event-triggered tasks",
            content: { "application/json": { schema: resolver(z.array(EventJobView)) } },
          },
          ...errors(400),
        },
      }),
      validator("query", ProjectScopedRouteQuery),
      async (c) => {
        return c.json(EventService.list(Instance.project.id))
      },
    )
    .post(
      "/event-schedule",
      describeRoute({
        summary: "Create event-triggered task",
        description: "Create a task that matches events immediately unless enabled is false.",
        operationId: "experimental.eventschedule.create",
        responses: {
          200: {
            description: "Created event task",
            content: { "application/json": { schema: resolver(EventJobView) } },
          },
          400: EventJobBadRequest,
          ...errors(404),
        },
      }),
      validator("query", ProjectScopedRouteQuery),
      validator("json", EventJobCreateInput),
      async (c) => {
        const body = c.req.valid("json")
        return c.json(await EventService.create({ ...body, projectId: Instance.project.id }))
      },
    )
    .patch(
      "/event-schedule/:id",
      describeRoute({
        summary: "Pause or resume an event-triggered task",
        description: "Pausing stops future matches. Already accepted fires continue on their original revision. Completed one-shot tasks cannot resume.",
        operationId: "experimental.eventschedule.update",
        responses: {
          200: {
            description: "Updated event task",
            content: { "application/json": { schema: resolver(EventJobView) } },
          },
          400: EventJobBadRequest,
          ...errors(404),
        },
      }),
      validator("param", z.object({ id: EventJobView.shape.id })),
      validator("query", ProjectScopedRouteQuery),
      validator("json", EventJobUpdateInput),
      async (c) => {
        const { id } = c.req.valid("param")
        const { enabled } = c.req.valid("json")
        return c.json(EventService.setEnabled({ projectId: Instance.project.id, id, enabled }))
      },
    )
    .delete(
      "/event-schedule/:id",
      describeRoute({
        summary: "Cancel event-triggered task",
        operationId: "experimental.eventschedule.delete",
        responses: {
          200: {
            description: "Cancelled",
            content: { "application/json": { schema: resolver(z.object({ ok: z.boolean() })) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", ProjectScopedRouteQuery),
      async (c) => {
        const id = c.req.param("id")
        if (!EventService.remove(id, Instance.project.id)) {
          throw new NotFoundError({ message: `Event task not found: ${id}` })
        }
        return c.json({ ok: true })
      },
    )
    // === memory view (read-only inspection) ===
    .get(
      "/task-plan",
      describeRoute({
        summary: "List historical task plans for a session",
        operationId: "experimental.taskplan.list",
        responses: {
          200: {
            description: "Read-only historical task plans",
            content: { "application/json": { schema: resolver(z.array(TaskPlan.Task)) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", z.object({ sessionId: z.string() })),
      async (c) => {
        const { sessionId } = c.req.valid("query")
        await assertActiveProjectSession(sessionId)
        return c.json(TaskPlan.list(sessionId))
      },
    )
    .get(
      "/memory",
      describeRoute({
        summary: "Get the Session MEMORY.MD document",
        operationId: "experimental.memory.get",
        responses: {
          200: {
            description: "Session MEMORY.MD",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    filename: z.literal("MEMORY.MD"),
                    sourceMessageID: z.string().nullable(),
                    content: z.string(),
                    timeCreated: z.number().nullable(),
                    timeUpdated: z.number().nullable(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", z.object({ sessionId: z.string() })),
      async (c) => {
        const { sessionId } = c.req.valid("query")
        await assertActiveProjectSession(sessionId)
        const document = await SessionMemory.read(sessionId)
        return c.json({
          filename: SessionMemory.filename,
          sourceMessageID: document?.sourceMessageID ?? null,
          content: document?.content ?? "",
          timeCreated: document?.timeCreated ?? null,
          timeUpdated: document?.timeUpdated ?? null,
        })
      },
    )
    .get(
      "/project-memory",
      describeRoute({
        summary: "Get the organized Project MEMORY.MD context",
        operationId: "experimental.projectMemory.get",
        responses: {
          200: {
            description: "Project MEMORY.MD",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    filename: z.literal("MEMORY.MD"),
                    scope: z.literal("project"),
                    content: z.string(),
                    revision: z.number().int().nonnegative(),
                    tokenCount: z.number().int().nonnegative(),
                    status: z.string(),
                    pendingCount: z.number().int().nonnegative(),
                    rolloutCount: z.number().int().nonnegative(),
                    unresolvedCount: z.number().int().nonnegative().optional(),
                    unresolvedOffset: z.number().int().nonnegative().optional(),
                    unresolvedNextOffset: z.number().int().nonnegative().nullable().optional(),
                    unresolvedOccurrences: z
                      .array(
                        z.object({
                          occurrenceID: z.string(),
                          originalTaskID: z.string().optional(),
                          originalSessionID: z.string().optional(),
                          publicationID: z.string().optional(),
                          ownerResolution: z.literal("unresolved"),
                        }),
                      )
                      .max(50)
                      .optional(),
                    droppedPendingCount: z.number().int().nonnegative(),
                    hasWorkspaceMemory: z.boolean(),
                    notice: z.unknown().optional(),
                    timeCreated: z.number(),
                    timeUpdated: z.number(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        z.object({ unresolvedOffset: decimalCursor(z.number().int().nonnegative()).optional() }).strict(),
      ),
      async (c) =>
        c.json({
          ...ProjectMemory.read(Instance.project.id, c.req.valid("query")),
          hasWorkspaceMemory: Boolean(await MemoryInjection.readWorkspaceMemoryMarkdown(Instance.directory)),
        }),
    )
    .post(
      "/project-memory/organize",
      describeRoute({
        summary: "Extract settled session rollouts and organize Project MEMORY.MD",
        operationId: "experimental.projectMemory.organize",
        responses: {
          200: {
            description: "Memory Organizer result",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    result: z.unknown(),
                    extraction: z.unknown().optional(),
                    document: z.unknown(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const sync = await CrossSessionMemoryCoordinator.syncProject({
          projectID: Instance.project.id,
          minIdleMs: 0,
        })
        return c.json({
          result: sync.projectMemory,
          extraction: sync.extraction,
          document: {
            ...ProjectMemory.read(Instance.project.id),
            hasWorkspaceMemory: Boolean(await MemoryInjection.readWorkspaceMemoryMarkdown(Instance.directory)),
          },
        })
      },
    )
    .get(
      "/project-memory/rollouts",
      describeRoute({
        summary: "List or search session rollout handoff summaries for the active Project",
        operationId: "experimental.projectMemory.rolloutList",
        responses: {
          200: {
            description: "Project session rollout summaries",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    query: z.string(),
                    items: z.array(
                      z.object({
                        sessionID: z.string(),
                        projectID: z.string(),
                        directory: z.string(),
                        gitBranch: z.string().nullable(),
                        slug: z.string(),
                        title: z.string(),
                        outcome: z.enum(["completed", "partial", "failed", "uncertain"]),
                        handoffSummary: z.string(),
                        keywords: z.array(z.string()),
                        pointers: z.array(z.string()),
                        tokenCount: z.number().int().nonnegative(),
                        sourceUpdatedAt: z.number(),
                        usageCount: z.number().int().nonnegative(),
                        lastUsedAt: z.number().nullable(),
                        timeCreated: z.number(),
                        timeUpdated: z.number(),
                        citation: z.string(),
                        excerpt: z.string().optional(),
                        score: z.number().optional(),
                      }),
                    ),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        z
          .object({
            query: z.string().optional(),
            limit: httpQueryLimit(200).optional(),
          })
          .strict(),
      ),
      async (c) => {
        const { query, limit } = c.req.valid("query")
        const trimmed = query?.trim() ?? ""
        if (trimmed) {
          const searched = SessionRolloutMemory.search(Instance.project.id, { query: trimmed, limit })
          return c.json({ query: searched.query, items: searched.results })
        }
        const items = SessionRolloutMemory.list(Instance.project.id, { limit })
        return c.json({ query: "", items })
      },
    )
    .get(
      "/project-memory/rollouts/:sessionID",
      describeRoute({
        summary: "Read full Markdown content of a session rollout summary",
        operationId: "experimental.projectMemory.rolloutGet",
        responses: {
          200: {
            description: "Session rollout summary detail",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    sessionID: z.string(),
                    projectID: z.string(),
                    directory: z.string(),
                    gitBranch: z.string().nullable(),
                    slug: z.string(),
                    title: z.string(),
                    outcome: z.enum(["completed", "partial", "failed", "uncertain"]),
                    handoffSummary: z.string(),
                    keywords: z.array(z.string()),
                    pointers: z.array(z.string()),
                    tokenCount: z.number().int().nonnegative(),
                    sourceUpdatedAt: z.number(),
                    usageCount: z.number().int().nonnegative(),
                    lastUsedAt: z.number().nullable(),
                    timeCreated: z.number(),
                    timeUpdated: z.number(),
                    citation: z.string(),
                    content: z.string(),
                    offset: z.number().int().nonnegative(),
                    totalChars: z.number().int().nonnegative(),
                    nextOffset: z.number().int().nonnegative().nullable(),
                    truncated: z.boolean(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string().min(1) })),
      validator(
        "query",
        z
          .object({
            offset: decimalCursor(z.number().int().nonnegative()).optional(),
            limit: decimalCursor(z.number().int().min(200).max(20000)).optional(),
          })
          .strict(),
      ),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const { offset, limit } = c.req.valid("query")
        const detail = SessionRolloutMemory.read(Instance.project.id, {
          sessionID,
          offset,
          limit,
          recordUsage: false,
        })
        if (!detail) {
          throw new NotFoundError({ message: `Session rollout summary ${sessionID} not found` })
        }
        return c.json(detail)
      },
    )
    .delete(
      "/project-memory/rollouts/:sessionID",
      describeRoute({
        summary: "Delete a session rollout summary and schedule surgical forgetting",
        operationId: "experimental.projectMemory.rolloutDelete",
        responses: {
          200: {
            description: "Rollout deletion receipt",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    deleted: z.boolean(),
                    sessionID: z.string(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("param", z.object({ sessionID: z.string().min(1) })),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const removed = SessionRolloutMemory.remove(Instance.project.id, sessionID)
        if (removed) {
          try {
            CrossSessionMemoryCoordinator.scheduleBackgroundSync({
              projectID: Instance.project.id,
              minIdleMs: 0,
            })
          } catch {
            // Identity-only inspection requests without a booted project runtime reconcile on next project open/organize.
          }
        }
        return c.json({ deleted: Boolean(removed), sessionID })
      },
    )
    .post(
      "/project-memory/notice/acknowledge",
      describeRoute({
        summary: "Acknowledge a Project MEMORY.MD notice",
        operationId: "experimental.projectMemory.acknowledgeNotice",
        responses: {
          200: {
            description: "Notice acknowledgement",
            content: { "application/json": { schema: resolver(z.object({ acknowledged: z.boolean() })) } },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", z.object({ generation: z.string().min(1) }).strict()),
      async (c) => {
        const { generation } = c.req.valid("json")
        const acknowledged = ProjectMemory.acknowledgeNotice({ projectID: Instance.project.id, generation })
        return c.json({ acknowledged })
      },
    )
    // === MCP resources ===
    .get(
      "/resource",
      describeRoute({
        summary: "Get MCP resources",
        description: "Get resources from connected MCP servers. The optional name filter matches resource.name exactly and is case-sensitive. Surrounding whitespace is trimmed.",
        operationId: "experimental.resource.list",
        responses: {
          200: {
            description: "MCP resources",
            content: { "application/json": { schema: resolver(z.record(z.string(), MCP.Resource)) } },
          },
          ...errors(400),
          500: namedErrorResponse("MCP resources failed", "UnknownError"),
        },
      }),
      validator("query", ProjectScopedRouteQuery.extend({ name: z.string().trim().min(1).optional() })),
      async (c) => {
        const { name } = c.req.valid("query")
        const resources = await MCP.resources()
        if (name === undefined) return c.json(resources)
        return c.json(Object.fromEntries(Object.entries(resources).filter(([, resource]) => resource.name === name)))
      },
    ),
)

export function resetExperimentalRouteFactoriesForOpenApi() {
  WorkspaceRoutes.reset()
  ExperimentalRoutes.reset()
}
