import z from "zod"
import { LanguageProtocol } from "./protocol"

const ComponentRates = z.object({
  input: z.number(),
  output: z.number(),
  reasoning: z.number().optional(),
  cache: z.object({ read: z.number(), write: z.number() }),
  cacheReadAvailable: z.boolean().optional(),
  cacheWriteAvailable: z.boolean().optional(),
})

export const ProviderModelSchema = z
  .object({
    id: z.string(),
    providerID: z.string(),
    api: z.object({
      id: z.string(),
      url: z
        .string()
        .optional()
        .describe("Explicit API base URL, when declared; otherwise the SDK resolves its endpoint."),
      npm: z.string(),
      protocol: LanguageProtocol,
    }),
    name: z.string(),
    family: z.string().optional(),
    capabilities: z.object({
      temperature: z.boolean(),
      reasoning: z.boolean(),
      attachment: z.boolean(),
      toolcall: z.boolean(),
      input: z.object({
        text: z.boolean(),
        audio: z.boolean(),
        image: z.boolean(),
        video: z.boolean(),
        pdf: z.boolean(),
      }),
      output: z.object({
        text: z.boolean(),
        audio: z.boolean(),
        image: z.boolean(),
        video: z.boolean(),
        pdf: z.boolean(),
      }),
      interleaved: z.union([
        z.boolean(),
        z.object({
          field: z.enum(["reasoning_content", "reasoning_details"]),
        }),
      ]),
    }),
    transform: z
      .object({
        sampling: z
          .object({
            temperature: z.number().optional(),
            topP: z.number().optional(),
            topK: z.number().optional(),
          })
          .optional(),
        options: z.record(z.string(), z.any()).optional(),
      })
      .optional(),
    cost: ComponentRates.extend({
      /** Whether a catalog, Provider, or explicit config supplied authoritative pricing. */
      available: z.boolean(),
      experimentalOver200K: ComponentRates.optional(),
    }),
    limit: z.object({
      context: z.number(),
      input: z.number().optional(),
      output: z.number(),
    }),
    status: z.enum(["alpha", "beta", "active"]),
    options: z.record(z.string(), z.any()),
    headers: z.record(z.string(), z.string()),
    release_date: z.string(),
    variants: z.record(z.string(), z.record(z.string(), z.any())).optional(),
  })
  .meta({
    ref: "Model",
  })

export type ProviderModel = z.infer<typeof ProviderModelSchema>

export const ProviderInfoSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    source: z.enum(["env", "config", "custom", "api"]),
    env: z.string().array(),
    key: z.string().optional(),
    apiKeyConfigured: z
      .boolean()
      .optional()
      .describe(
        "Observed non-empty API-key configuration; omitted when unknown. Does not indicate credential validity or runnable models.",
      ),
    options: z.record(z.string(), z.any()),
    models: z.record(z.string(), ProviderModelSchema),
  })
  .meta({
    ref: "Provider",
  })

export type ProviderInfo = z.infer<typeof ProviderInfoSchema>
