import { z } from "zod"

export const replaySlug = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
export const replayTitle = z.strictObject({
  root: z.string().trim().min(1).max(100),
  "zh-cn": z.string().trim().min(1).max(100),
})
export const excerpt = z.string().min(1).max(1600).refine(value => value.trim().length > 0)
const count = z.number().int().nonnegative()
export const replayControl = z.enum(["calendar_baseline", "project_memory_baseline", "skill_surface_baseline", "active_prefix_snapshot"])
const step = z.strictObject({
  seq: count.positive(),
  elapsed: z.number().int(),
  kind: z.enum(["user_input", "assistant_turn", "tool_call", "tool_result", "compaction_checkpoint", "permission_decision", "session_control"]),
  status: z.enum(["started", "completed", "failed"]).optional(),
  control: replayControl.optional(),
  tool: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/).optional(),
  duration: count.optional(),
  tokens: count.optional(),
  excerpt: excerpt.optional(),
})

export const replaySchema = z.strictObject({
  version: z.literal(1),
  title: replayTitle,
  steps: z.array(step).min(1).max(5000),
}).refine(({ steps }) => steps[0]?.elapsed === 0 &&
  steps.every((s, i) => !i || steps[i - 1]!.seq < s.seq), "Expected events in recorded sequence")

export type RunReplay = z.infer<typeof replaySchema>
