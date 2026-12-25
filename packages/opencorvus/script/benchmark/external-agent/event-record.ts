import z from "zod"

export const BenchmarkEvent = z.looseObject({
  kind: z.string().min(1),
  sequence: z.number().int().positive(),
})
export type BenchmarkEvent = z.infer<typeof BenchmarkEvent>

export function decodeBenchmarkEvents(raw: string, mode: "sealed" | "live" = "sealed") {
  const lines = raw.split("\n")
  const tail = lines.pop()
  if (mode === "sealed" && tail) throw new Error("Unterminated sealed benchmark event")
  return lines.map((line, index) => {
    const event = BenchmarkEvent.safeParse(JSON.parse(line))
    if (!event.success || event.data.sequence !== index + 1)
      throw new Error("Invalid benchmark event at line " + (index + 1))
    return event.data
  })
}
