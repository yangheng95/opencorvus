import { BusEvent } from "@/bus/bus-event"
import { Identifier } from "@/id/id"
import z from "zod"
import { WorktreeReadiness } from "./readiness"
import { NamedError } from "@opencorvus-ai/util/error"
import { GitObjectIDSchema } from "../util/git-object-id"
import {
  ProjectWorktreeInfo as ProjectWorktreeInfoSchema,
  type ProjectWorktreeInfo as ProjectWorktreeInfoValue,
} from "@opencorvus-ai/transport-protocol"

export const Event = {
  Ready: BusEvent.define(
    "worktree.ready",
    z.object({
      directory: z.string(),
      name: z.string(),
      branch: z.string(),
    }),
  ),
  RecoveryPreserved: BusEvent.define(
    "worktree.recovery_preserved",
    z.object({ directory: z.string(), name: z.string(), branch: z.string(), recovery: WorktreeReadiness.Recovery }),
  ),
  Failed: BusEvent.define(
    "worktree.failed",
    z.object({
      directory: z.string(),
      message: z.string(),
    }),
  ),
}

export const MergeFailedError = NamedError.create(
  "WorktreeMergeFailedError",
  z.object({
    message: z.string(),
    branch: z.string(),
    stderr: z.string().optional(),
    blocked: z.literal(true).optional(),
    primaryDir: z.string().optional(),
    primaryBranch: z.string().optional(),
    dirtyPaths: z.array(z.string()).optional(),
    mergeHead: z.boolean().optional(),
  }),
)

export type MergeOutcome =
  | {
      status: "merged"
      primaryBranch: string
      primaryHead: string
    }
  | {
      status: "conflict"
      branch: string
      primaryBranch: string
      primaryTip: string
      conflictPaths: string[]
      worktreeDir: string
    }
  | {
      status: "blocked"
      branch: string
      reason: string
      worktreeDir: string
      primaryDir?: string
      primaryBranch?: string
      dirtyPaths?: string[]
      mergeHead?: boolean
    }
  | {
      status: "infra_error"
      branch: string
      reason: string
      stderr?: string
      worktreeDir?: string
    }

/**
 * Surfaced when `git merge` against the primary branch hit textual conflicts
 * inside files. Unlike rebase-style flows, the merge is left IN PROGRESS:
 * the worktree is in MERGING state with conflict markers (`<<<<<<<`) in the
 * unmerged paths. The agent reads each path in place, edits the markers
 * away, `git add`s, and `git commit`s — that final commit completes the
 * merge and produces a merge commit at the topology join point. The next
 * `mergeWithMerge` call then sees a clean tree whose tip strictly descends
 * from primary's tip, so step 2 (ff-only) can always advance.
 *
 * Distinct from MergeFailedError (which signals infrastructure problems).
 */
export const MergeConflictError = NamedError.create(
  "WorktreeMergeConflictError",
  z.object({
    message: z.string(),
    branch: z.string(),
    primaryBranch: z.string(),
    primaryTip: GitObjectIDSchema,
    conflictPaths: z.array(z.string().min(1)).min(1),
  }),
)

/**
 * Bring a managed dispatch branch's commits onto the primary branch via merge.
 *
 * Sequence (single canonical path, all under `withGitLock` for atomicity):
 *   1. Resolve the currently checked-out branch of the primary worktree.
 *   2. From the managed worktree, run `git merge --no-edit <primary-branch>`.
 *      - Already-up-to-date / fast-forward: tree advances; tip strictly
 *        descends primary tip.
 *      - 3-way merge succeeds: a merge commit is created; tip strictly
 *        descends both sides.
 *      - Conflict: the worktree is left IN MERGING state (MERGE_HEAD set,
 *        conflict markers in files). We capture the path list and throw
 *        MergeConflictError WITHOUT aborting. The caller (in-session agent)
 *        edits the markers away in place, `git add`s, `git commit`s — that
 *        completes the merge. Host callers must preserve the same MERGING
 *        worktree so the next physical dispatch can continue from the conflict
 *        state.
 *   3. From the primary worktree, `git merge --ff-only <merged-commit>`. ff is
 *      guaranteed because the managed tip strictly descends primary tip.
 *
 * Why merge, not rebase: rebase replays dispatch commits one-by-one onto
 * primary; on conflict, an agent's reconcile commit appended *after* the
 * conflicting commit never participates in the next replay — the same
 * conflict re-appears on the next dispatch, making the protocol non-convergent.
 * Merge produces a single three-way reconcile that the agent commits once,
 * positioning the resolution at the topology join point so subsequent
 * dispatches advance instead of re-conflicting.
 *
 * The earlier ff-only-only design assumed serial dispatch and broke under
 * parallel dispatch (late workers can branch from stale primary HEAD and
 * cannot fast-forward). Merge preserves worker commits exactly, surfaces real
 * textual conflicts via MergeConflictError, and converges in one round of
 * reconcile per actual divergence.
 */

export const Info = z
  .object({
    name: z.string(),
    branch: z.string(),
    directory: z.string(),
    recovery: WorktreeReadiness.Recovery.optional(),
  })

export type Info = z.infer<typeof Info>

export const StartupOutcomeUnknownError = NamedError.create(
  "WorktreeStartupOutcomeUnknownError",
  z.object({ directory: z.string(), recovery: WorktreeReadiness.Recovery }),
)

export function assertReady(info: Info): void {
  if (info.recovery) throw new StartupOutcomeUnknownError({ directory: info.directory, recovery: info.recovery })
}

export const ProjectWorktreeInfo = ProjectWorktreeInfoSchema

export type ProjectWorktreeInfo = ProjectWorktreeInfoValue

export const CreatedInfo = Info.extend({ occurrenceID: ProjectWorktreeInfo.shape.occurrenceID })
  .meta({ ref: "Worktree" })

export const WorktreeOccurrenceChangedError = NamedError.create(
  "WorktreeOccurrenceChangedError",
  z.object({ directory: z.string(), message: z.string() }),
)

export const WorktreeDirtyError = NamedError.create(
  "WorktreeDirtyError",
  z.object({
    directory: z.string(),
    message: z.string(),
    dirtyDigest: z.string(),
    dirtyPaths: z.array(z.string()),
    truncated: z.boolean(),
  }),
)

export const WorktreeUnmergedError = NamedError.create(
  "WorktreeUnmergedError",
  z.object({
    directory: z.string(),
    branch: z.string(),
    commit: GitObjectIDSchema,
    primaryBranch: z.string(),
    forceUnmergedDigest: z.string(),
    message: z.string(),
  }),
)

export function occurrenceChanged(directory: string) {
  return new WorktreeOccurrenceChangedError({ directory, message: "Worktree registration changed since selection" })
}

export const CreateInput = z
  .object({
    name: z.string().optional(),
    startCommand: z.string().optional().describe("Additional startup script to run after the project's start command"),
    reuseIfValid: z
      .boolean()
      .optional()
      .describe(
        "When true and `name` is supplied, return the existing worktree only when `isValid()` confirms its `.git` linkage and `git worktree list` registration. " +
          "A resumed dispatch can continue in its verified Session worktree. Conflicting or unobservable ownership is preserved and reported.",
      ),
    taskID: z.string().optional(),
    sessionID: z.string().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.taskID === undefined) !== (value.sessionID === undefined)) {
      context.addIssue({
        code: "custom",
        message: "Task-scoped worktrees require both taskID and sessionID",
      })
      return
    }
    if (value.taskID !== undefined && !Identifier.canonicalSchema("task").safeParse(value.taskID).success) {
      context.addIssue({
        code: "custom",
        path: ["taskID"],
        message: "Invalid taskID",
      })
    }
    if (value.sessionID !== undefined && !Identifier.canonicalSchema("session").safeParse(value.sessionID).success) {
      context.addIssue({
        code: "custom",
        path: ["sessionID"],
        message: "Invalid sessionID",
      })
    }
  })
  .meta({
    ref: "WorktreeCreateInput",
  })

export type CreateInput = z.infer<typeof CreateInput>

export const RemoveInput = z
  .object({
    directory: z.string().min(1),
    occurrenceID: ProjectWorktreeInfo.shape.occurrenceID,
    forceDirtyDigest: z.string().regex(/^[a-f0-9]{64}$/).optional()
      .describe("Confirmation for this exact worktree occurrence and reviewed index and filesystem contents"),
    forceUnmergedDigest: z.string().regex(/^[a-f0-9]{64}$/).optional()
      .describe("Confirmation for this exact worktree occurrence, branch, and unmerged HEAD commit"),
  })
  .meta({
    ref: "WorktreeRemoveInput",
  })

export type RemoveInput = z.infer<typeof RemoveInput>

export const ResetInput = z
  .object({
    directory: z.string(),
    operationID: z.string().min(1).max(200),
    baseRef: z.string().optional(),
  })
  .meta({
    ref: "WorktreeResetInput",
  })

export type ResetInput = z.infer<typeof ResetInput>

export const NotGitError = NamedError.create(
  "WorktreeNotGitError",
  z.object({
    message: z.string(),
  }),
)

export const NameGenerationFailedError = NamedError.create(
  "WorktreeNameGenerationFailedError",
  z.object({
    message: z.string(),
  }),
)

export const CreateFailedError = NamedError.create(
  "WorktreeCreateFailedError",
  z.object({
    message: z.string(),
  }),
)

export const StartCommandFailedError = NamedError.create(
  "WorktreeStartCommandFailedError",
  z.object({
    message: z.string(),
  }),
)

export const RemoveFailedError = NamedError.create(
  "WorktreeRemoveFailedError",
  z.object({
    message: z.string(),
  }),
)

export const ResetFailedError = NamedError.create(
  "WorktreeResetFailedError",
  z.object({
    message: z.string(),
  }),
)
