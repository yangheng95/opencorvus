import { z } from "zod"

export const ProviderPacket = z.looseObject({
  model: z.string(),
  stream: z.literal(true),
  tools: z.array(z.looseObject({ function: z.looseObject({ name: z.string() }) })).optional(),
  tool_choice: z.unknown().optional(),
  messages: z.array(
    z.looseObject({
      role: z.string(),
      content: z.union([z.string(), z.array(z.looseObject({ text: z.string().optional() }))]).nullish(),
      tool_call_id: z.string().optional(),
    }),
  ),
})
export type ProviderPacket = z.output<typeof ProviderPacket>
