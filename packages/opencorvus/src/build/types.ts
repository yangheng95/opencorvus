import z from "zod"

export const BuildTarget = z.object({
  kind: z.literal("request"),
  text: z.string().min(1).describe("The complete Task request for this Build execution."),
})
export type BuildTarget = z.infer<typeof BuildTarget>
