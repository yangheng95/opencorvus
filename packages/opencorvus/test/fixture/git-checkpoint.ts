import { z } from "zod"

const count = z.number().int().nonnegative()
export const GitCheckpoint = z.looseObject({
  mode: z.enum(["created_commit", "recorded_head"]),
  commit: z.string().min(1),
  checkpoint_ref: z.string().min(1),
  checkpoint_receipt: z.looseObject({
    outcome: z.literal("success"),
    checkpoint_git_process_launch_count: count,
  }),
  repositories: z.array(
    z.looseObject({
      tree: z.string().min(1).optional(),
      authority: z.record(z.string(), z.unknown()).optional(),
      receipt: z
        .looseObject({
          snapshot_path_count: count,
          regular_file_count: count,
          symlink_count: count,
          gitlink_count: count,
          missing_path_count: count,
          directory_path_count: count,
          raw_blob_count: count,
          raw_byte_count: count,
        })
        .optional(),
    }),
  ),
})
export type GitCheckpoint = z.output<typeof GitCheckpoint>
export const baseline = z.object({ git: z.object({ baseline: GitCheckpoint }) })
export const result = z.object({ git: z.object({ result: GitCheckpoint }) })
