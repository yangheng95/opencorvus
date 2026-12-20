import z from "zod"

export const StageToolMaterializerInput = z.record(z.string(), z.json())

export const StageToolMaterializerBindingSchema = z
  .object({
    id: z.enum([
      "requirements.register-decision",
      "build.merge-back",
      "integrity.run-command",
      "visual-qa.problem-dom-region",
      "frontend-design.capture-visual-evidence",
    ]),
    revision: z.literal(1),
    input: StageToolMaterializerInput,
    inputSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

export type StageToolMaterializerBinding = z.infer<typeof StageToolMaterializerBindingSchema>
