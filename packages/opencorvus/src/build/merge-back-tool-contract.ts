import z from "zod"
import { GitObjectIDSchema } from "@/util/git-object-id"

export const MergeBackToolOutputSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("merged"),
      primary_head: GitObjectIDSchema,
      primary_branch: z.string().min(1),
    })
    .strict(),
  z
    .object({
      status: z.literal("conflict"),
      primary_branch: z.string().min(1),
      primary_tip: GitObjectIDSchema,
      conflict_paths: z.array(z.string().min(1)).min(1),
      hint: z.string().min(1),
    })
    .strict(),
  z
    .object({
      status: z.literal("blocked"),
      reason: z.string().min(1),
      branch: z.string().min(1),
      worktree_dir: z.string().min(1),
      primary_dir: z.string().min(1).optional(),
      primary_branch: z.string().min(1).optional(),
      dirty_paths: z.array(z.string().min(1)).optional(),
      merge_head: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      status: z.literal("infra_error"),
      reason: z.string().min(1),
      branch: z.string().min(1),
      worktree_dir: z.string().min(1).optional(),
      stderr: z.string().min(1).optional(),
    })
    .strict(),
])
