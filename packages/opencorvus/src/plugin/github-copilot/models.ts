import type { Model } from "@opencorvus-ai/sdk"
import z from "zod"
import { advertisedProtocols, resolveProtocol } from "@/provider/protocol-resolver"

const price = z.number().nonnegative()
const tokenPrices = z.object({
  batch_size: z.number().positive(),
  default: z.object({ cache_read_price: price, input_price: price, output_price: price }),
})

const item = z.object({
  model_picker_enabled: z.boolean(),
  id: z.string(),
  name: z.string(),
  version: z.string(),
  supported_endpoints: z.array(z.string()).optional(),
  policy: z.object({ state: z.string().optional() }).optional(),
  // Pricing evolves independently of endpoint availability.
  billing: z.unknown().optional(),
  capabilities: z.object({
    family: z.string(),
    limits: z.object({
      max_context_window_tokens: z.number().optional(),
      max_output_tokens: z.number(),
      max_prompt_tokens: z.number(),
      vision: z.object({ supported_media_types: z.array(z.string()).optional() }).optional(),
    }),
    supports: z.object({
      adaptive_thinking: z.boolean().optional(),
      max_thinking_budget: z.number().optional(),
      min_thinking_budget: z.number().optional(),
      reasoning_effort: z.array(z.string()).optional(),
      streaming: z.boolean().optional(),
      tool_calls: z.boolean(),
      vision: z.boolean().optional(),
    }),
  }),
})
export const schema = z.object({ data: z.array(z.unknown()) })
type SelectableItem = z.infer<typeof item>

function build(key: string, remote: SelectableItem, url: string, prev?: Model): Model {
  const reasoning =
    !!remote.capabilities.supports.adaptive_thinking ||
    !!remote.capabilities.supports.reasoning_effort?.length ||
    remote.capabilities.supports.max_thinking_budget !== undefined ||
    remote.capabilities.supports.min_thinking_budget !== undefined
  const image =
    (remote.capabilities.supports.vision ?? false) ||
    (remote.capabilities.limits.vision?.supported_media_types ?? []).some((item) => item.startsWith("image/"))

  const route = resolveProtocol({ providerID: "github-copilot", endpoints: remote.supported_endpoints })
  const isMsgApi = route.protocol === "anthropic-messages"
  const prices = z.object({ token_prices: tokenPrices }).safeParse(remote.billing).data?.token_prices
  // Copilot prices are AIC per billing batch; OpenCode stores USD per million tokens.
  const usdPerMillion = prices ? 10_000 / prices.batch_size : 0
  const cost = prices
    ? {
        available: true,
        input: prices.default.input_price * usdPerMillion,
        output: prices.default.output_price * usdPerMillion,
        cache: {
          read: prices.default.cache_read_price * usdPerMillion,
          // `/models` exposes cached-input reads only; per-request billing accounts for cache writes.
          write: 0,
        },
        experimentalOver200K: prev?.cost.experimentalOver200K,
      }
    : (prev?.cost ?? {
        available: false,
        input: 0,
        output: 0,
        cache: { read: 0, write: 0 },
      })

  const model: Model & { api: Model["api"] & typeof route } = {
    id: key,
    providerID: "github-copilot",
    api: {
      id: remote.id,
      url: isMsgApi ? `${url}/v1` : url,
      ...route,
    },
    // API response wins
    status: "active",
    limit: {
      context: remote.capabilities.limits.max_context_window_tokens ?? remote.capabilities.limits.max_prompt_tokens,
      input: remote.capabilities.limits.max_prompt_tokens,
      output: remote.capabilities.limits.max_output_tokens,
    },
    capabilities: {
      temperature: prev?.capabilities.temperature ?? true,
      reasoning: reasoning || !!prev?.capabilities.reasoning,
      attachment: prev?.capabilities.attachment ?? true,
      toolcall: remote.capabilities.supports.tool_calls,
      input: {
        text: true,
        audio: false,
        image,
        video: false,
        pdf: false,
      },
      output: {
        text: true,
        audio: false,
        image: false,
        video: false,
        pdf: false,
      },
      interleaved: false,
    },
    // existing wins
    family: prev?.family ?? remote.capabilities.family,
    name: prev?.name ?? remote.name,
    cost,
    options: { ...prev?.options, adaptiveThinking: remote.capabilities.supports.adaptive_thinking },
    headers: prev?.headers ?? {},
    release_date:
      prev?.release_date ??
      (remote.version.startsWith(`${remote.id}-`) ? remote.version.slice(remote.id.length + 1) : remote.version),
  }

  const efforts = remote.capabilities.supports.reasoning_effort
  const variants: NonNullable<Model["variants"]> = {}
  if (!isMsgApi && efforts?.length) {
    efforts.forEach((effort) => {
      variants[effort] = {
        reasoningEffort: effort,
        ...(route.protocol === "open-responses"
          ? { reasoningSummary: "auto", include: ["reasoning.encrypted_content"] }
          : {}),
      }
    })
  } else {
    if (efforts?.length && remote.capabilities.supports.adaptive_thinking) {
      efforts.forEach((effort) => {
        variants[effort] = {
          thinking: {
            type: "adaptive",
            ...(model.api.id.includes("opus-4.7") ? { display: "summarized" } : {}),
          },
          effort,
        }
      })
    } else if (remote.capabilities.supports.max_thinking_budget) {
      const max = remote.capabilities.supports.max_thinking_budget
      variants["max"] = {
        thinking: {
          type: "enabled",
          budgetTokens: max - 1,
        },
      }
      variants["high"] = {
        thinking: {
          type: "enabled",
          budgetTokens: Math.floor(max / 2),
        },
      }
    }
  }
  if (Object.keys(variants).length > 0) {
    model.variants = variants
  }

  return model
}

async function get(
  baseURL: string,
  headers: HeadersInit = {},
  existing: Record<string, Model> = {},
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<{ models: Record<string, Model>; pickerEnabled: Set<string> }> {
  const data = await request(`${baseURL}/models`, {
    headers,
    signal: AbortSignal.timeout(5_000),
  }).then(async (res) => {
    if (!res.ok) {
      throw new Error(`Failed to fetch models: ${res.status}`)
    }
    return schema.parse(await res.json())
  })

  const result = { ...existing }
  const remote = new Map(
    data.data.flatMap((raw) => {
      const remote = item.safeParse(raw).data
      if (!remote || remote.policy?.state === "disabled" || remote.capabilities.supports.streaming === false) return []
      if (remote.supported_endpoints && !advertisedProtocols(remote.supported_endpoints).length) return []
      return [[remote.id, remote] as const]
    }),
  )

  // prune existing models whose api.id isn't in the endpoint response
  for (const [key, model] of Object.entries(result)) {
    const m = remote.get(model.api.id)
    if (!m) {
      delete result[key]
      continue
    }
    result[key] = build(key, m, baseURL, model)
  }

  // add new endpoint models not already keyed in result
  for (const [id, m] of remote) {
    if (id in result) continue
    result[id] = build(id, m, baseURL)
  }

  return {
    models: result,
    pickerEnabled: new Set([...remote].filter(([, item]) => item.model_picker_enabled).map(([id]) => id)),
  }
}

export const CopilotModels = { schema, get } as const
