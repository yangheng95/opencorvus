import path from "node:path"
import { Config } from "../../config/config"
import {
  EMBEDDING_MODEL_NAME_PATTERN,
  type DiscoveredLocalRuntime,
  LOCAL_RUNTIME_HTTP_TIMEOUT_MS,
  MAX_OLLAMA_INSPECT_MODELS,
  OLLAMA_SHOW_CONCURRENCY,
} from "./contract"
import { pathExists } from "./static"

function isEmbeddingModelName(modelId: string): boolean {
  return EMBEDDING_MODEL_NAME_PATTERN.test(modelId)
}

function extractOllamaContextLength(modelInfo: Record<string, unknown> | undefined): number {
  if (!modelInfo || typeof modelInfo !== "object") return 32_768
  for (const [key, value] of Object.entries(modelInfo)) {
    if (key.endsWith(".context_length") && typeof value === "number" && Number.isFinite(value) && value > 0) {
      return value
    }
  }
  return 32_768
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await worker(items[index]!)
    }
  })
  await Promise.all(runners)
  return results
}

export async function probeOllamaRuntime(input: {
  origin: string
  home: string
  which: (cmd: string) => string | undefined
  fetchFn: typeof fetch
}): Promise<DiscoveredLocalRuntime> {
  const installed = Boolean(input.which("ollama")) || (await pathExists(path.join(input.home, ".ollama")))
  try {
    const tagsRes = await input.fetchFn(`${input.origin}/api/tags`, {
      signal: AbortSignal.timeout(LOCAL_RUNTIME_HTTP_TIMEOUT_MS),
    })
    if (!tagsRes.ok) {
      return {
        providerID: "ollama",
        providerName: "Ollama (Local)",
        sourceName: "Ollama",
        running: false,
        installed,
        origin: input.origin,
        models: {},
        modelIds: [],
      }
    }
    const tagsJson = (await tagsRes.json()) as {
      models?: Array<{
        name?: unknown
        model?: unknown
        details?: { family?: unknown }
      }>
    }
    const rawModels = (Array.isArray(tagsJson?.models) ? tagsJson.models : [])
      .map((entry) => {
        const id =
          typeof entry?.name === "string" && entry.name.trim()
            ? entry.name.trim()
            : typeof entry?.model === "string" && entry.model.trim()
              ? entry.model.trim()
              : undefined
        return id
          ? {
              id,
              family: typeof entry?.details?.family === "string" ? entry.details.family : undefined,
            }
          : undefined
      })
      .filter((v): v is { id: string; family: string | undefined } => Boolean(v))
      .slice(0, MAX_OLLAMA_INSPECT_MODELS)

    const inspected = await mapWithConcurrency(rawModels, OLLAMA_SHOW_CONCURRENCY, async (entry) => {
      try {
        const showRes = await input.fetchFn(`${input.origin}/api/show`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: entry.id }),
          signal: AbortSignal.timeout(LOCAL_RUNTIME_HTTP_TIMEOUT_MS),
        })
        if (!showRes.ok) return { entry, capabilities: undefined, contextLength: 32_768 }
        const showJson = (await showRes.json()) as {
          capabilities?: unknown
          model_info?: Record<string, unknown>
        }
        const capabilities = Array.isArray(showJson?.capabilities)
          ? showJson.capabilities.filter((c): c is string => typeof c === "string")
          : undefined
        return {
          entry,
          capabilities,
          contextLength: extractOllamaContextLength(showJson?.model_info),
        }
      } catch {
        return { entry, capabilities: undefined, contextLength: 32_768 }
      }
    })

    const models: NonNullable<Config.Provider["models"]> = {}
    for (const { entry, capabilities, contextLength } of inspected) {
      if (capabilities && capabilities.length > 0) {
        if (!capabilities.includes("completion")) continue
      } else if (isEmbeddingModelName(entry.id)) {
        continue
      }

      const hasTools = capabilities ? capabilities.includes("tools") : true
      const hasVision = capabilities
        ? capabilities.includes("vision")
        : /(?:^|[-_/:])(?:vl|vision|llava|pixtral|minicpm-v|gemma3)(?:$|[-_/:0-9])/i.test(entry.id)
      const hasThinking = capabilities
        ? capabilities.includes("thinking")
        : /(?:deepseek-r1|qwq|qwen3|gpt-oss|r1)/i.test(entry.id)

      models[entry.id] = {
        name: entry.id,
        ...(entry.family ? { family: entry.family } : {}),
        tool_call: hasTools,
        reasoning: hasThinking,
        temperature: true,
        attachment: hasVision,
        modalities: {
          input: hasVision ? ["text", "image"] : ["text"],
          output: ["text"],
        },
        limit: {
          context: contextLength,
          output: Math.min(Math.max(4_096, Math.floor(contextLength / 4)), 32_768),
        },
      }
    }

    return {
      providerID: "ollama",
      providerName: "Ollama (Local)",
      sourceName: "Ollama",
      running: true,
      installed: true,
      origin: input.origin,
      models,
      modelIds: Object.keys(models),
    }
  } catch {
    return {
      providerID: "ollama",
      providerName: "Ollama (Local)",
      sourceName: "Ollama",
      running: false,
      installed,
      origin: input.origin,
      models: {},
      modelIds: [],
    }
  }
}

export async function probeLmStudioRuntime(input: {
  origin: string
  home: string
  which: (cmd: string) => string | undefined
  fetchFn: typeof fetch
}): Promise<DiscoveredLocalRuntime> {
  const installed = Boolean(input.which("lms")) || (await pathExists(path.join(input.home, ".lmstudio")))
  const models: NonNullable<Config.Provider["models"]> = {}

  try {
    const v0Res = await input.fetchFn(`${input.origin}/api/v0/models`, {
      signal: AbortSignal.timeout(LOCAL_RUNTIME_HTTP_TIMEOUT_MS),
    })
    if (v0Res.ok) {
      const v0Json = (await v0Res.json()) as {
        data?: Array<{
          id?: unknown
          type?: unknown
          max_context_length?: unknown
          loaded_context_length?: unknown
        }>
      }
      for (const item of Array.isArray(v0Json?.data) ? v0Json.data : []) {
        const id = typeof item?.id === "string" ? item.id.trim() : ""
        if (!id) continue
        const modelType = typeof item?.type === "string" ? item.type.toLowerCase() : undefined
        if (modelType) {
          if (modelType !== "llm" && modelType !== "vlm") continue
        } else if (isEmbeddingModelName(id)) {
          continue
        }
        const hasVision = modelType === "vlm"
        const ctxLen =
          typeof item?.loaded_context_length === "number" && item.loaded_context_length > 0
            ? item.loaded_context_length
            : typeof item?.max_context_length === "number" && item.max_context_length > 0
              ? item.max_context_length
              : 32_768
        models[id] = {
          name: id,
          tool_call: true,
          reasoning: /(?:deepseek-r1|qwq|qwen3|gpt-oss|r1)/i.test(id),
          temperature: true,
          attachment: hasVision,
          modalities: {
            input: hasVision ? ["text", "image"] : ["text"],
            output: ["text"],
          },
          limit: {
            context: ctxLen,
            output: Math.min(Math.max(4_096, Math.floor(ctxLen / 4)), 32_768),
          },
        }
      }
      return {
        providerID: "lmstudio",
        providerName: "LM Studio (Local)",
        sourceName: "LM Studio",
        running: true,
        installed: true,
        origin: input.origin,
        models,
        modelIds: Object.keys(models),
      }
    }

    const v1Res = await input.fetchFn(`${input.origin}/v1/models`, {
      signal: AbortSignal.timeout(LOCAL_RUNTIME_HTTP_TIMEOUT_MS),
    })
    if (v1Res.ok) {
      const v1Json = (await v1Res.json()) as { data?: Array<{ id?: unknown }> }
      for (const item of Array.isArray(v1Json?.data) ? v1Json.data : []) {
        const id = typeof item?.id === "string" ? item.id.trim() : ""
        if (!id || isEmbeddingModelName(id)) continue
        models[id] = {
          name: id,
          tool_call: true,
          reasoning: /(?:deepseek-r1|qwq|qwen3|gpt-oss|r1)/i.test(id),
          temperature: true,
          attachment: false,
          modalities: {
            input: ["text"],
            output: ["text"],
          },
          limit: {
            context: 32_768,
            output: 8_192,
          },
        }
      }
      return {
        providerID: "lmstudio",
        providerName: "LM Studio (Local)",
        sourceName: "LM Studio",
        running: true,
        installed: true,
        origin: input.origin,
        models,
        modelIds: Object.keys(models),
      }
    }
  } catch {
    // LM Studio local server is not listening on loopback.
  }

  return {
    providerID: "lmstudio",
    providerName: "LM Studio (Local)",
    sourceName: "LM Studio",
    running: false,
    installed,
    origin: input.origin,
    models: {},
    modelIds: [],
  }
}
