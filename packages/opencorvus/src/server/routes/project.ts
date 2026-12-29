import { type Context, Hono } from "hono"
import path from "node:path"
import {
  ProjectWorktreeDeleteReceipt,
  ProjectWorktreeList,
  TaskCancellationRequestBody,
} from "@opencorvus-ai/transport-protocol"
import { describeRoute } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import { resolver } from "hono-openapi"
import { Instance } from "../../project/instance"
import { Project } from "../../project/project"
import { Worktree } from "../../worktree"
import { Ownership } from "../../engine/ownership"
import { WorktreeGC } from "../../worktree/gc"
import { deleteProject, ProjectDeleteResult } from "../../project/delete"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import z from "zod"
import { BAD_REQUEST_SCHEMA, badRequestOrNamedErrorResponse, errors, namedErrorResponse, OwnedPromptControllersResponse, WorktreeNotGitResponse } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { requestID as resolveRequestID } from "../error-handler"
import { lazy } from "@opencorvus-ai/util/lazy"
import { NotFoundError } from "../../storage/db"
import { ImplicitProject } from "../../project/implicit-project"
import {
  hasProjectOwnedPromptControllers,
  ownedPromptControllersError,
  OwnedPromptControllersError,
  retireProjectIdleStandbyPromptControllers,
} from "../../engine/runtime"
import { ProcessSupervisor } from "../../shell/process-supervisor"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProjectDirectoryAdmission } from "../../project/directory-admission"

const OwnershipCandidate = z
  .object({
    taskID: z.string().optional(),
    sessionID: z.string().optional(),
    worktreeDir: z.string().optional(),
    reason: z.enum(["owner-process-dead", "target-missing", "marker-invalid"]),
  })
  .strict()

const WorktreeGCCandidate = z
  .object({
    projectID: z.string(),
    directory: z.string(),
    reason: z.enum(["old-clean", "old-zombie", "registry-prunable"]),
  })
  .strict()

const WorktreeGCPreservation = z
  .object({
    projectID: z.string(),
    directory: z.string().optional(),
    reason: WorktreeGC.PreservationReason,
    operation: z.literal("inspect-worktree-gc"),
    code: z.string(),
  })
  .strict()

const CleanupCandidates = z.object({
  worktreeOrphans: OwnershipCandidate.array(),
  worktreeGCCandidates: WorktreeGCCandidate.array(),
  worktreeGCPreservations: WorktreeGCPreservation.array(),
})

const CurrentProjectUpdateInput = z
  .object({
    name: Project.NameSchema,
  })
  .strict()

const WorktreeBadRequestResponse = badRequestOrNamedErrorResponse(
  "Project directory or Git worktree operation rejected",
  "DirectoryRequiredError",
  "WorktreeRemoveFailedError",
)

const ProjectDeleteInput = TaskCancellationRequestBody.extend({
  forceDirtyWorktrees: z.record(z.string().min(1), Worktree.RemoveInput.shape.forceDirtyDigest.unwrap()).optional(),
})
const deleteResponses = {
  200: { description: "Project deleted", content: { "application/json": { schema: resolver(ProjectDeleteResult) } } },
  ...errors(400, 404),
  409: namedErrorResponse(
    "Project deletion already in progress, cancellation incomplete, deletion pending settlement, or worktree changes require confirmation",
    Project.DurableAdmissionClosedError.Schema,
    "TaskCancellationIncompleteError",
    "ProjectDeletePendingError",
    "WorktreeDirtyError",
    "WorktreeUnmergedError",
  ),
}

async function deleteBoundProject(c: Context, body: z.infer<typeof ProjectDeleteInput>, projectID?: string) {
  const project = PersistedProjectContext.currentProject()
  if (projectID !== undefined && projectID !== project.id) {
    throw new NotFoundError({ message: `Project not found: ${projectID}` })
  }
  return c.json(await deleteProject(project, {
    actor: "user",
    source: "project.delete",
    surface: body.surface,
    requestID: resolveRequestID(c),
    reason: body.reason,
  }, { forceDirtyWorktrees: body.forceDirtyWorktrees }))
}

export const ProjectRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List all projects",
        description: "Get a list of projects that have been opened with OpenCorvus.",
        operationId: "project.list",
        responses: {
          200: {
            description: "List of projects",
            content: {
              "application/json": {
                schema: resolver(Project.Info.array()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        const projects = await Project.list()
        return c.json(projects)
      },
    )
    .get(
      "/current",
      describeRoute({
        summary: "Get current project",
        description: "Retrieve the currently active project that OpenCorvus is working with.",
        operationId: "project.current",
        responses: {
          200: {
            description: "Current project information",
            content: {
              "application/json": {
                schema: resolver(Project.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        await Instance.ensureRegistered()
        const project = Project.get(Instance.project.id)
        if (!project) throw new NotFoundError({ message: `Project not found: ${Instance.project.id}` })
        return c.json(project)
      },
    )
    .delete(
      "/current",
      describeRoute({
        summary: "Delete current project",
        description:
          "Delete the current project's OpenCorvus state, task history, and project-local runtime directory. Source files in the workspace are not deleted.",
        operationId: "project.current.delete",
        responses: deleteResponses,
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ProjectDeleteInput),
      (c) => deleteBoundProject(c, c.req.valid("json")),
    )
    .delete(
      "/:projectID",
      describeRoute({
        summary: "Delete the selected project by its registered identity",
        operationId: "project.delete",
        responses: deleteResponses,
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ projectID: z.string().min(1) })),
      validator("json", ProjectDeleteInput),
      (c) => deleteBoundProject(c, c.req.valid("json"), c.req.valid("param").projectID),
    )
    .patch(
      "/current",
      describeRoute({
        summary: "Update current project",
        description:
          "Rename the currently active project record only (strict `{ name }` body; use `PATCH /project/:projectID` for icon or startup command edits). The source directory on disk is not renamed.",
        operationId: "project.current.update",
        responses: {
          200: {
            description: "Updated current project information",
            content: {
              "application/json": {
                schema: resolver(Project.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", CurrentProjectUpdateInput),
      async (c) => {
        const body = c.req.valid("json")
        const project = await Project.update({ projectID: Instance.project.id, name: body.name })
        return c.json(project)
      },
    )
    .post(
      "/current/promote-anonymous",
      describeRoute({
        summary: "Convert current anonymous project to a named project",
        description:
          "Move the complete dated anonymous project into a named destination while preserving its project identity, sessions, tasks, and attachments.",
        operationId: "project.current.promoteAnonymous",
        responses: {
          ...errors(404),
          400: {
            description: "Invalid anonymous project conversion request",
            content: {
              "application/json": {
                schema: resolver(z.union([BAD_REQUEST_SCHEMA, ImplicitProject.PromotionError.Schema])),
              },
            },
          },
          409: {
            description: "Project conversion conflicts with current ownership or admission",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    OwnedPromptControllersError.Schema,
                    Project.RegisteredDirectoryConflictError.Schema,
                    Project.DurableAdmissionClosedError.Schema,
                  ]),
                ),
              },
            },
          },
          500: {
            description: "Project conversion failed",
            content: {
              "application/json": {
                schema: resolver(z.union([NamedError.Unknown.Schema, ProjectDirectoryAdmission.ClosedError.Schema])),
              },
            },
          },
          200: {
            description: "Anonymous project converted",
            content: {
              "application/json": {
                schema: resolver(ImplicitProject.PromotionResult),
              },
            },
          },
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ImplicitProject.PromotionInput),
      async (c) => {
        await retireProjectIdleStandbyPromptControllers()
        if (hasProjectOwnedPromptControllers()) {
          throw ownedPromptControllersError("anonymous project conversion")
        }
        const project = Instance.project
        const body = c.req.valid("json")
        return c.json(
          await ImplicitProject.promote({
            ...body,
            project,
            beforeMove: async () => {
              await Instance.dispose()
              await ProcessSupervisor.disposeLiveProcessesUnder(project.worktree)
            },
          }),
        )
      },
    )
    .post(
      "/current/init-git",
      describeRoute({
        summary: "Initialize git in current directory",
        description: "Run git init in the current working directory and refresh the active project context.",
        operationId: "project.current.initGit",
        responses: {
          409: OwnedPromptControllersResponse,
          200: {
            description: "Git initialized",
            content: {
              "application/json": {
                schema: resolver(Project.InitGitResult),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        if (!Project.isGitRepo(Instance.directory)) {
          await retireProjectIdleStandbyPromptControllers()
          if (hasProjectOwnedPromptControllers()) {
            throw ownedPromptControllersError("Git initialization")
          }
        }
        const result = await Project.initGit(Instance.directory)
        if (result.created) {
          await Instance.dispose()
        }
        return c.json(result)
      },
    )
    .get(
      "/current/worktrees",
      describeRoute({
        summary: "List current project worktrees",
        description: "Read the current project's registered primary and managed Git worktrees with current removal eligibility.",
        operationId: "project.current.worktrees",
        responses: {
          200: {
            description: "Project worktrees",
            content: {
              "application/json": {
                schema: resolver(ProjectWorktreeList),
              },
            },
          },
          400: WorktreeBadRequestResponse,
          412: WorktreeNotGitResponse,
          ...errors(404, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(await Worktree.listProjectWorktrees())
      },
    )
    .get(
      "/current/cleanup-candidates",
      describeRoute({
        summary: "Inspect current project cleanup candidates",
        description:
          "Read-only inspection of orphan worktree ownership markers and worktree GC candidates. This route does not delete files or mutate markers.",
        operationId: "project.current.cleanupCandidates",
        responses: {
          200: {
            description: "Cleanup candidates",
            content: {
              "application/json": {
                schema: resolver(CleanupCandidates),
              },
            },
          },
          ...errors(400, 404, 503),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const [worktreeOrphans, gcPlan] = await Promise.all([
          Ownership.Worktree.orphans({ primaryWorktreeDir: Instance.directory }),
          WorktreeGC.inspect(),
        ])
        const current = path.resolve(Instance.directory)
        return c.json({
          worktreeOrphans,
          worktreeGCCandidates: gcPlan.candidates
            .filter((candidate) => path.resolve(candidate.primaryDir) === current)
            .map((candidate) => ({
              projectID: candidate.projectID,
              directory: candidate.directory,
              reason: candidate.reason,
            })),
          worktreeGCPreservations: gcPlan.preservations
            .filter((preservation) => path.resolve(preservation.primaryDir) === current)
            .map((preservation) => ({
              projectID: preservation.projectID,
              ...(preservation.directory ? { directory: preservation.directory } : {}),
              reason: preservation.reason,
              operation: "inspect-worktree-gc" as const,
              code: preservation.reason.replaceAll("-", "_").toUpperCase(),
            })),
        })
      },
    )
    .post(
      "/worktree/remove",
      describeRoute({
        summary: "Remove a registered worktree by directory and occurrenceID and report preserved cleanup",
        description: "Remove the exact registered worktree occurrence returned by the current project list.",
        operationId: "project.worktree.remove",
        responses: {
          200: {
            description: "Worktree removed",
            content: {
              "application/json": {
                schema: resolver(ProjectWorktreeDeleteReceipt),
              },
            },
          },
          400: WorktreeBadRequestResponse,
          ...errors(404, 503),
          409: namedErrorResponse(
            "Selected worktree changed, is owned by a Workspace lifecycle, contains uncommitted changes, or has unmerged commits",
            "WorktreeOccurrenceChangedError",
            "WorktreeDirtyError",
            "WorktreeUnmergedError",
            "WorkspaceLifecycleIdentityConflictError",
          ),
          412: WorktreeNotGitResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", Worktree.RemoveInput),
      async (c) => {
        const body = c.req.valid("json")
        const result = await Worktree.removeProjectWorktree(body)
        return c.json(ProjectWorktreeDeleteReceipt.parse(result.receipt))
      },
    )
    .patch(
      "/:projectID",
      describeRoute({
        summary: "Update project",
        description: "Update project properties such as name, icon, and commands.",
        operationId: "project.update",
        responses: {
          200: {
            description: "Updated project information",
            content: {
              "application/json": {
                schema: resolver(Project.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ projectID: z.string() })),
      validator("query", HttpEmptyQuery),
      validator("json", Project.UpdateBody),
      async (c) => {
        const projectID = c.req.valid("param").projectID
        const body = c.req.valid("json")
        if (projectID !== Instance.project.id) {
          throw new NotFoundError({ message: `Project not found: ${projectID}` })
        }
        const project = await Project.update({ ...body, projectID })
        return c.json(project)
      },
    ),
)
