import z from "zod"

export namespace UserInputProvenance {
  const key = "project_memory_user_input"
  const marker = z.strictObject({
    version: z.literal(1),
    surface: z.string().min(1),
    literalText: z.string(),
  })

  export function read(extra: Record<string, unknown> | undefined) {
    return marker.safeParse(extra?.[key]).data
  }

  export function create(input: { surface: string; literalText: string }) {
    return { [key]: marker.parse({ version: marker.shape.version.value, ...input }) }
  }

  export function edit(extra: Record<string, unknown> | undefined, literalText: string) {
    const original = read(extra)
    return original ? { ...extra, [key]: { ...original, literalText } } : extra
  }
}
