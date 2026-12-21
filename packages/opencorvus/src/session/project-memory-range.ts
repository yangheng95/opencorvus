import z from "zod"

// Offsets are JavaScript string indices into the admitted system prefix.
export const memoryRange = z.object({
  version: z.literal(1),
  key: z.string(),
  start: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
})

export function readProjectMemorySlice(prefix: { system0?: unknown; project_memory_range?: unknown } | undefined, key?: string) {
  const range = memoryRange.safeParse(prefix?.project_memory_range).data
  if (!range || (key !== undefined && range.key !== key) || typeof prefix?.system0 !== "string") return
  const end = range.start + range.length
  if (end > prefix.system0.length) return
  return range.length ? prefix.system0.slice(range.start, end) : null
}
