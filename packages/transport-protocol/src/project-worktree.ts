import { z } from "zod"

// ── Project Worktree projection ──

export const ProjectWorktreeInfo = z
  .object({
    name: z.string(),
    branch: z.string().optional(),
    directory: z.string(),
    occurrenceID: z.string().min(1),
    status: z.enum(["primary", "managed"]),
    removable: z.boolean(),
  })
  .strict()
  .meta({ ref: "ProjectWorktree" })
export const ProjectWorktreeList = ProjectWorktreeInfo.array()
export const ProjectWorktreeDeleteReceipt = z.discriminatedUnion("status", [
  z.object({ ok: z.literal(true), status: z.literal("removed") }).strict(),
  z
    .object({
      ok: z.literal(true),
      status: z.literal("removed_with_preservation"),
      preservations: z
        .array(
          z
            .object({
              operation: z.string(),
              code: z.string(),
              scope: z.literal("worktree-cleanup"),
              message: z.string(),
            })
            .strict(),
        )
        .min(1),
    })
    .strict(),
])

export type ProjectWorktreeInfo = z.infer<typeof ProjectWorktreeInfo>
export type ProjectWorktreeDeleteReceipt = z.infer<typeof ProjectWorktreeDeleteReceipt>
