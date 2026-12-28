import { Hono, type Context } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import z from "zod"
import { Vcs } from "@/project/vcs"
import { streamCommitMessage } from "@/project/vcs-commit-message"
import { Instance } from "@/project/instance"
import type { Log } from "@/util/log"
import { validator } from "@/server/validator"
import { sseEncodingResponses, streamAbortSignal, streamProjectSSE } from "../sse"
import { VcsCommitMessageStreamEvent } from "@opencorvus-ai/transport-protocol"
import { errors, namedErrorResponse, badRequestOrNamedErrorResponse } from "../error"
import { decimalCursor, httpQueryLimit } from "../query-schema"
import { requestID } from "../error-handler"
import { writeVcsCommitMessageStreamError } from "../vcs-stream-error"

const reviewConflictResponse = {
  description: "Reviewed Git object changed",
  content: { "application/json": { schema: resolver(Vcs.ReviewConflict.Schema) } },
}

async function reviewedGitWrite<T extends Vcs.Info>(c: Context, operation: Promise<T>) {
  try {
    return c.json(await operation)
  } catch (error) {
    if (Vcs.ReviewConflict.isInstance(error)) return c.json(error.toObject(), 409)
    throw error
  }
}

const VcsBranchConfirmation = z.object({
  expectedBranch: Vcs.Branch.shape.name.min(1).nullable(),
}).strict()
const VcsCommitInput = VcsBranchConfirmation.extend({
  stageAll: z.boolean().optional(),
  message: z.string().trim().min(1).max(2_000),
}).strict()
const VcsCommitMessageInput = z.object({
  taskID: z.string().trim().min(1).optional(),
  sessionID: z.string().trim().min(1).optional(),
}).strict()

export function VcsRoutes(log: Log.Logger) {
  return new Hono()
    .get(
      "/vcs",
      describeRoute({
        summary: "Get VCS info",
        description:
          "Retrieve version control system (VCS) information for the current project, such as git branch and working tree status.",
        operationId: "vcs.get",
        responses: {
          200: {
            description: "VCS info",
            content: {
              "application/json": {
                schema: resolver(Vcs.Info),
              },
            },
          },
          400: namedErrorResponse("Project directory required", "DirectoryRequiredError"),
          ...errors(500),
        },
      }),
      async (c) => {
        return c.json(await Vcs.info({ abort: c.req.raw.signal }))
      },
    )
    .get(
      "/vcs/status",
      describeRoute({
        summary: "List working tree and index status",
        operationId: "vcs.status",
        responses: {
          200: { description: "List working tree and index status", content: { "application/json": { schema: resolver(Vcs.FileStatusEntry.array()) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      async (c) => c.json(await Vcs.status()),
    )
    .post(
      "/vcs/stage",
      describeRoute({
        summary: "Stage literal files or one unified patch",
        operationId: "vcs.stage",
        responses: {
          200: { description: "Updated Git status", content: { "application/json": { schema: resolver(Vcs.Info) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", Vcs.IndexInput),
      async (c) => c.json(await Vcs.stage(c.req.valid("json"))),
    )
    .post(
      "/vcs/unstage",
      describeRoute({
        summary: "Unstage literal files or one unified patch",
        operationId: "vcs.unstage",
        responses: {
          200: { description: "Updated Git status", content: { "application/json": { schema: resolver(Vcs.Info) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", Vcs.IndexInput),
      async (c) => c.json(await Vcs.unstage(c.req.valid("json"))),
    )
    .post(
      "/vcs/discard",
      describeRoute({
        summary: "Discard selected working tree changes",
        operationId: "vcs.discard",
        responses: {
          409: reviewConflictResponse,
          200: { description: "Updated Git status and reviewed identity", content: { "application/json": { schema: resolver(Vcs.DiscardResult) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", Vcs.DiscardInput),
      (c) => reviewedGitWrite(c, Vcs.discard(c.req.valid("json"))),
    )
    .post(
      "/vcs/branch/create",
      describeRoute({
        summary: "Create and switch to a Git branch",
        operationId: "vcs.createBranch",
        responses: {
          200: { description: "Updated Git status", content: { "application/json": { schema: resolver(Vcs.Info) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", z.strictObject({ name: z.string().min(1), startPoint: z.string().min(1).optional() })),
      async (c) => c.json(await Vcs.createBranch(c.req.valid("json"))),
    )
    .get(
      "/vcs/log",
      describeRoute({
        summary: "List recent Git commits",
        operationId: "vcs.log",
        responses: {
          200: { description: "List recent Git commits", content: { "application/json": { schema: resolver(Vcs.CommitLogEntry.array()) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("query", z.strictObject({ limit: httpQueryLimit(100).optional(), directory: z.string().optional() })),
      async (c) => c.json(await Vcs.log(c.req.valid("query"))),
    )
    .get(
      "/vcs/stash",
      describeRoute({
        summary: "List Git stashes",
        operationId: "vcs.stashes",
        responses: {
          200: { description: "List Git stashes", content: { "application/json": { schema: resolver(Vcs.StashEntry.array()) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      async (c) => c.json(await Vcs.stashes()),
    )
    .post(
      "/vcs/stash",
      describeRoute({
        summary: "Stash working tree changes",
        operationId: "vcs.stashPush",
        responses: {
          200: { description: "Updated Git status", content: { "application/json": { schema: resolver(Vcs.Info) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", z.strictObject({ message: z.string().max(2000).optional(), includeUntracked: z.boolean().optional() })),
      async (c) => c.json(await Vcs.stashPush(c.req.valid("json"))),
    )
    .post(
      "/vcs/stash/apply",
      describeRoute({
        summary: "Apply or pop a Git stash",
        operationId: "vcs.stashApply",
        responses: {
          409: reviewConflictResponse,
          200: { description: "Updated Git status and reviewed identity", content: { "application/json": { schema: resolver(Vcs.StashResult) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", z.strictObject({ ref: Vcs.StashRef, expectedOid: Vcs.ObjectID, pop: z.boolean().optional() })),
      (c) => reviewedGitWrite(c, Vcs.stashApply(c.req.valid("json"))),
    )
    .post(
      "/vcs/stash/drop",
      describeRoute({
        summary: "Drop a Git stash",
        operationId: "vcs.stashDrop",
        responses: {
          409: reviewConflictResponse,
          200: { description: "Updated Git status and reviewed identity", content: { "application/json": { schema: resolver(Vcs.StashResult) } } },
          412: namedErrorResponse("Git prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", z.strictObject({ ref: Vcs.StashRef, expectedOid: Vcs.ObjectID })),
      (c) => reviewedGitWrite(c, Vcs.stashDrop(c.req.valid("json"))),
    )
    .get(
      "/vcs/branches",
      describeRoute({
        summary: "List local VCS branches",
        description: "List the exact local Git branches for the current project and identify the active branch.",
        operationId: "vcs.branches",
        responses: {
          200: {
            description: "Local VCS branches",
            content: {
              "application/json": {
                schema: resolver(Vcs.Branch.array()),
              },
            },
          },
          412: namedErrorResponse("VCS branch prerequisite is not satisfied", "VcsPrerequisiteError"),
          400: namedErrorResponse("Project directory required", "DirectoryRequiredError"),
          ...errors(500),
        },
      }),
      async (c) => {
        return c.json(await Vcs.branches())
      },
    )
    .post(
      "/vcs/branch",
      describeRoute({
        summary: "Switch local VCS branch",
        description:
          "Switch the current project checkout to an exact existing local Git branch without discarding working-tree changes.",
        operationId: "vcs.switchBranch",
        responses: {
          200: {
            description: "Updated VCS information",
            content: {
              "application/json": {
                schema: resolver(Vcs.Info),
              },
            },
          },
          412: namedErrorResponse("VCS branch prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator(
        "json",
        z.object({
          branch: Vcs.Branch.shape.name.min(1),
        }).strict(),
      ),
      async (c) => {
        const body = c.req.valid("json")
        return c.json(await Vcs.switchBranch(body.branch))
      },
    )
    .post(
      "/vcs/branch/delete",
      describeRoute({
        summary: "Delete a reviewed, merged local Git branch",
        description: "Requires the exact local name and full commit ID. Git refuses unmerged branches and branches checked out in any worktree.",
        operationId: "vcs.branch.delete",
        responses: {
          200: { description: "Updated Git status", content: { "application/json": { schema: resolver(Vcs.Info) } } },
          412: namedErrorResponse("Local branch deletion prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", Vcs.DeleteBranchInput),
      async (c) => c.json(await Vcs.deleteBranch(c.req.valid("json"))),
    )
    .post(
      "/vcs/commit",
      describeRoute({
        summary: "Commit current VCS changes",
        description:
          "Verify the branch and commit the index. With an empty index, stage all changes unless stageAll is false. Set stageAll to true to include all changes.",
        operationId: "vcs.commit",
        responses: {
          200: {
            description: "Created Git commit and refreshed VCS information",
            content: {
              "application/json": {
                schema: resolver(Vcs.CommitResult),
              },
            },
          },
          412: namedErrorResponse("VCS commit prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", VcsCommitInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(await Vcs.commit(input.message, input.expectedBranch, { stageAll: input.stageAll }))
      },
    )
    .post(
      "/vcs/push",
      describeRoute({
        summary: "Push current VCS branch",
        description:
          "Verify the confirmed Git branch and push it through the configured upstream without changing remotes.",
        operationId: "vcs.push",
        responses: {
          200: {
            description: "Git push completed and VCS information refreshed",
            content: {
              "application/json": {
                schema: resolver(Vcs.PushResult),
              },
            },
          },
          412: namedErrorResponse("VCS push prerequisite is not satisfied", "VcsPrerequisiteError"),
          ...errors(400, 500),
        },
      }),
      validator("json", VcsBranchConfirmation),
      async (c) => {
        return c.json(await Vcs.push(c.req.valid("json").expectedBranch))
      },
    )
    .post(
      "/vcs/commit-message/stream",
      describeRoute({
        summary: "Generate a Git commit message with streaming AI",
        description:
          "Use the configured helper model to stream one editable Git commit subject from the current project diff and recent subject style.",
        operationId: "vcs.commitMessage.stream",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "Streaming Git commit-message events",
            content: {
              "text/event-stream": {
                schema: resolver(VcsCommitMessageStreamEvent),
              },
            },
          },
          ...errors(400, 500),
        },
      }),
      validator("json", VcsCommitMessageInput),
      async (c) => {
        const input = c.req.valid("json")
        const streamRequestID = requestID(c)
        c.header("x-opencorvus-request-id", streamRequestID)
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamProjectSSE(c, Instance.directory, async (stream) => {
          const signal = streamAbortSignal(stream)
          try {
            const message = await streamCommitMessage({
              taskID: input.taskID,
              sessionID: input.sessionID,
              signal,
              onDelta: async (delta) => {
                const event = VcsCommitMessageStreamEvent.parse({ type: "delta", delta })
                await stream.writeSSE({ data: JSON.stringify(event) })
              },
            })
            const event = VcsCommitMessageStreamEvent.parse({ type: "done", message })
            await stream.writeSSE({ data: JSON.stringify(event) })
          } catch (error) {
            if (signal.aborted) return
            await writeVcsCommitMessageStreamError({
              stream,
              error,
              requestID: streamRequestID,
              logError: (message, fields) => log.error(message, fields),
            })
          }
        })
      },
    )
    .get(
      "/vcs/review",
      describeRoute({
        summary: "Resolve a Git review comparison",
        operationId: "vcs.review",
        responses: {
          200: {
            description: "Resolved revisions and diff statistics",
            content: { "application/json": { schema: resolver(Vcs.ReviewComparison) } },
          },
          412: namedErrorResponse("Cannot resolve the comparison", "VcsPrerequisiteError"),
          400: badRequestOrNamedErrorResponse("Invalid revision or missing directory", "DirectoryRequiredError"),
          ...errors(500),
        },
      }),
      validator("query", z.object({
        kind: z.enum(["base", "commit"]),
        revision: z.string().min(1),
        directory: z.string().optional(),
      })),
      async (c) => {
        const { kind, revision } = c.req.valid("query")
        return c.json(await Vcs.review(kind, revision))
      },
    )
    .get(
      "/vcs/diff",
      describeRoute({
        summary: "Get VCS diff",
        description: "Compare the working tree with HEAD or the default branch, or inspect only staged or unstaged changes.",
        operationId: "vcs.diff",
        responses: {
          200: {
            description: "VCS diff",
            content: {
              "application/json": {
                schema: resolver(Vcs.FileDiff.array()),
              },
            },
          },
          412: namedErrorResponse("VCS diff prerequisite is not satisfied", "VcsPrerequisiteError"),
          400: badRequestOrNamedErrorResponse("Invalid diff query or project directory required", "DirectoryRequiredError"),
          ...errors(500),
        },
      }),
      validator(
        "query",
        z.object({
          mode: Vcs.Mode.default("git"),
          context: decimalCursor(z.number().int().nonnegative()).optional(),
          directory: z.string().optional(),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        return c.json(await Vcs.diff(query.mode, { context: query.context }))
      },
    )
}
