import fuzzysort from "fuzzysort"
import { Config } from "../config/config"
import { APICallError, NoSuchModelError, type LanguageModel } from "ai"
import { Auth } from "../auth"
import { installProvider, loadProviderModule } from "./install"
import { ProviderError } from "./error"
import { BUNDLED_PROVIDERS } from "./bundled"
import { canonicalDigestSource, containsRuntimeCapability } from "@/util/canonical-digest"
import {
  activityTrackedReadableStream,
  settlementTrackedReadableStream,
  withStreamActivity,
  type ReadableStreamActivitySettlement,
  type ReadableStreamErrorFacts,
} from "@/util/stream-activity"
import { takeProviderResponseObserver, type PhysicalRequestContext } from "@/util/provider-response-observation"
import { DurableExecutionCapacity } from "@/runtime/durable-execution-capacity"
import { globalExecutionCapacity } from "@/runtime/execution-capacity"
import {
  resolveFetchInactivityMs,
  resolveFetchProxy,
  normalizeOpenAIReplayBody,
  providerFetchInit,
  loadBaseURL,
} from "./provider-fetch"
import {
  Model,
  ModelNotFoundError,
  InitError,
  type ProviderState,
  log,
  type LanguageModelProvider,
  selectedAPIKey,
  runnableProviders,
  runnableProvider,
} from "./provider-declarations"
import { globalStateFor, stateFor } from "./provider-state"
import { supportsOpenAICompatibleMultiPartToolImages } from "./transform-media"

async function getSDK(
  model: Model,
  opts?: { config?: Config.Info; state?: Promise<ProviderState>; requestContext?: PhysicalRequestContext },
) {
  const requestContext = opts?.requestContext
  try {
    using _ = log.time("getSDK", {
      providerID: model.providerID,
    })
    const s = await (opts?.state ?? stateFor(opts?.config))
    const config = s.config
    const provider = runnableProvider(s, model.providerID)!
    const options = { ...provider.options }
    if (options["apiKey"] === undefined && provider.key) options["apiKey"] = provider.key

    if (model.providerID === "google-vertex" && !model.api.npm.includes("@ai-sdk/openai-compatible")) {
      delete options.fetch
    }

    if (model.api.npm.includes("@ai-sdk/openai-compatible") && options["includeUsage"] !== false) {
      options["includeUsage"] = true
    }

    const baseURL = loadBaseURL(model, options)
    if (baseURL !== undefined) options["baseURL"] = baseURL
    if (
      options["supportsMultiPartToolContent"] === undefined &&
      supportsOpenAICompatibleMultiPartToolImages(model, baseURL)
    ) {
      options["supportsMultiPartToolContent"] = true
    }
    if (model.headers)
      options["headers"] = {
        ...options["headers"],
        ...model.headers,
      }

    const apiKey = selectedAPIKey(options, provider.key)
    const credentialObservation = apiKey === undefined ? await Auth.inspect(model.providerID) : undefined
    const credentialGeneration =
      apiKey !== undefined
        ? canonicalDigestSource("opencorvus.provider.selected-credential.v1", {
            providerID: model.providerID,
            key: apiKey,
          }).sha256
        : (credentialObservation?.generation ??
          canonicalDigestSource("opencorvus.provider.credential-fallback.v1", {
            providerID: model.providerID,
            source: provider.source,
            baseURL: typeof baseURL === "string" ? baseURL : null,
          }).sha256)
    const capacityResourceKey = canonicalDigestSource("opencorvus.provider.capacity-resource.v1", {
      providerID: model.providerID,
      credentialGeneration,
      resourceClass: "language-model",
    }).sha256

    const customFetch = options["fetch"]
    const proxyUrl = customFetch ? undefined : resolveFetchProxy(config)
    const declarativeOptions = { ...options }
    delete declarativeOptions["fetch"]
    const sdkSource =
      requestContext || customFetch || containsRuntimeCapability(declarativeOptions)
        ? undefined
        : canonicalDigestSource("opencorvus.provider.sdk-instance.v1", {
            providerID: model.providerID,
            npm: model.api.npm,
            options: declarativeOptions,
          })
    const existing = sdkSource ? s.sdk.get(sdkSource) : undefined
    if (existing) return existing

    options["fetch"] = async (input: RequestInfo | URL, init?: BunFetchRequestInit) => {
      // Preserve custom fetch if it exists, wrap it with timeout logic
      const fetchFn = customFetch ?? fetch
      const opts: BunFetchRequestInit = { ...(init ?? {}) }
      const capacity = await DurableExecutionCapacity.acquire({
        resourceKey: capacityResourceKey,
        limit: await globalExecutionCapacity("provider"),
        signal: opts.signal ?? undefined,
      })
      opts.signal = opts.signal ? AbortSignal.any([opts.signal, capacity.signal]) : capacity.signal

      // Stable providers retain the 5min minimum for long model thinking.
      // alibaba-coding-plan-cn is documented to hang during peak hours, so
      // it is clamped fail-fast and never burns the orchestrator for 5min.
      const inactivityMs = resolveFetchInactivityMs(model.providerID, options["timeout"])

      // Inactivity-based abort: fires if no activity for the configured period.
      // The timer starts NOW (covers the initial connection phase) and resets
      // on every streaming chunk. This handles both:
      // - Server hangs before sending any response (initial connect timeout)
      // - Server stops sending data mid-stream (stream stall timeout)
      const fetchActivity =
        inactivityMs > 0
          ? withStreamActivity({
              idleMs: inactivityMs,
              signal: opts.signal ?? undefined,
              label: `provider:${model.providerID}`,
              onAbort(_reason, timedOut) {
                if (timedOut) {
                  log.warn("fetch inactivity timeout — no data for configured period, aborting", {
                    providerID: model.providerID,
                    inactivityMs,
                  })
                }
              },
            })
          : undefined

      if (fetchActivity) opts.signal = fetchActivity.signal

      let response: Response
      try {
        if (model.api.npm === "@ai-sdk/openai" && opts.body && opts.method === "POST") {
          opts.body = normalizeOpenAIReplayBody(opts.body as string, model.providerID)
        }

        response = await fetchFn(input, providerFetchInit(opts, proxyUrl, customFetch ? requestContext : undefined))
        fetchActivity?.observe()
        if (response.body) {
          const observer = response.ok ? takeProviderResponseObserver(response) : undefined
          const body = {
            source: response.body,
            onChunk: observer ? (chunk: Uint8Array) => observer.onChunk(chunk.byteLength) : undefined,
            onSettlement(settlement: ReadableStreamActivitySettlement, error?: ReadableStreamErrorFacts) {
              try {
                observer?.onSettlement(settlement, error)
              } finally {
                capacity.release()
              }
            },
          }
          const wrapped = fetchActivity
            ? activityTrackedReadableStream({ ...body, activity: fetchActivity })
            : settlementTrackedReadableStream({ ...body, signal: opts.signal ?? undefined })
          observer?.onBind(requestContext && "streamRequest" in requestContext ? requestContext : undefined)
          response = new Response(wrapped, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          })
        } else {
          fetchActivity?.dispose()
          capacity.release()
        }
      } catch (error) {
        fetchActivity?.dispose()
        capacity.release()
        throw error
      }
      if (response.ok) return response

      // Some streaming clients mask HTTP errors as empty output. Preserve
      // their status and retry headers, letting the reader own physical cleanup.
      const text = ProviderError.redactSensitiveProviderText(
        await response.text().catch(() => {
          opts.signal?.throwIfAborted()
          return ""
        }),
      )
      let detail = ""
      try {
        const json = JSON.parse(text)
        detail = json?.error?.message ?? json?.message ?? text
      } catch {
        detail = text
      }
      const responseHeaders: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        responseHeaders[key] = value
      })
      let requestBodyValues: unknown = undefined
      if (typeof opts.body === "string") {
        try {
          requestBodyValues = JSON.parse(opts.body)
        } catch {
          requestBodyValues = opts.body
        }
      }
      // fetch accepts string | URL | Request; URL has .href, Request has .url
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input?.url ?? "")
      throw new APICallError({
        message: ProviderError.redactSensitiveProviderText(
          `Provider ${model.providerID} returned HTTP ${response.status}: ${detail || response.statusText}`,
        ),
        url,
        requestBodyValues,
        statusCode: response.status,
        responseHeaders: ProviderError.redactSensitiveProviderHeaders(responseHeaders),
        responseBody: text,
      })
    }

    const bundledFn = BUNDLED_PROVIDERS[model.api.npm]
    if (bundledFn) {
      log.info("using bundled provider", { providerID: model.providerID, pkg: model.api.npm })
      const loaded = bundledFn({
        name: model.providerID,
        ...options,
      })
      if (sdkSource) s.sdk.set(sdkSource, loaded)
      return loaded as LanguageModelProvider
    }

    let installedPath: string
    if (!model.api.npm.startsWith("file://")) {
      installedPath = await installProvider(model.api.npm, "latest")
    } else {
      installedPath = model.api.npm
    }

    const fn = await loadProviderModule(installedPath)
    const loaded = fn({
      name: model.providerID,
      ...options,
    })
    if (sdkSource) s.sdk.set(sdkSource, loaded)
    return loaded as LanguageModelProvider
  } catch (e) {
    throw new InitError({ providerID: model.providerID }, { cause: e })
  }
}

export async function getLanguage(
  model: Model,
  opts?: { config?: Config.Info; state?: Promise<ProviderState>; requestContext?: PhysicalRequestContext },
): Promise<LanguageModel> {
  // A delayed SDK step retains this caller's immutable provenance. Shared
  // models and SDKs only own context-free declarative Provider state.
  const caller = opts?.requestContext
  const requestContext: PhysicalRequestContext | undefined = !caller
    ? undefined
    : "streamRequest" in caller
      ? Object.freeze({
          sessionID: caller.sessionID,
          origin: caller.origin,
          streamRequest: Object.freeze({ ...caller.streamRequest }),
          ...(caller.activity ? { activity: Object.freeze({ ...caller.activity }) } : {}),
        })
      : Object.freeze({ origin: caller.origin })
  const state = opts?.state ?? stateFor(opts?.config)
  const s = await state
  const provider = runnableProvider(s, model.providerID)
  const canonical = provider?.models[model.id]
  if (!provider || !canonical) {
    const availableModels = provider ? Object.keys(provider.models) : Object.keys(runnableProviders(s))
    const matches = fuzzysort.go(provider ? model.id : model.providerID, availableModels, {
      limit: 3,
      threshold: -10000,
    })
    const suggestions = matches.map((m) => m.target)
    throw new ModelNotFoundError({ providerID: model.providerID, modelID: model.id, suggestions })
  }

  const key = `${canonical.providerID}/${canonical.id}`
  if (!requestContext && s.models.has(key)) return s.models.get(key)!

  const sdk = await getSDK(canonical, { ...opts, state, requestContext })

  try {
    const language = s.modelLoaders[canonical.providerID]
      ? await s.modelLoaders[canonical.providerID](sdk, canonical.api.id, provider.options)
      : sdk.languageModel(canonical.api.id)
    if (!requestContext) s.models.set(key, language)
    return language
  } catch (e) {
    if (e instanceof NoSuchModelError)
      throw new ModelNotFoundError(
        {
          modelID: canonical.id,
          providerID: canonical.providerID,
        },
        { cause: e },
      )
    throw e
  }
}

export async function getLanguageGlobal(
  model: Model,
  config: Config.Info,
  requestContext?: PhysicalRequestContext,
): Promise<LanguageModel> {
  const globalState = globalStateFor(config)
  return getLanguage(model, { config, state: globalState, requestContext })
}
