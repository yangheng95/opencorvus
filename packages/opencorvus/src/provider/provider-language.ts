import { isDeepStrictEqual } from "node:util"
import fuzzysort from "fuzzysort"
import { Config } from "../config/config"
import { APICallError, NoSuchModelError, type LanguageModel } from "ai"
import { Auth, OAUTH_DUMMY_KEY } from "../auth"
import { installProvider, loadProviderModule } from "./install"
import { ProviderError } from "./error"
import { transportTimeouts } from "./protocol"
import { protocolCapabilities, ProviderProtocolError } from "./protocol-resolver"
import { BUNDLED_PROVIDERS, createProtocolModel } from "./bundled"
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
  mergeProviderHeaders,
  providerCredential,
  customOpenAIEndpoint,
  prepareProviderRequest,
  resolveFetchProxy,
  providerFetchInit,
} from "./provider-fetch"
import {
  Model,
  ModelNotFoundError,
  InitError,
  type Info,
  type ProviderState,
  log,
  type LanguageModelProvider,
  selectedAPIKey,
  runnableProviders,
  runnableProvider,
} from "./provider-declarations"
import { globalStateFor, stateFor } from "./provider-state"

async function getSDK(
  model: Model,
  provider: Info,
  s: ProviderState,
  requestContext?: PhysicalRequestContext,
) {
  try {
    using _ = log.time("getSDK", {
      providerID: model.providerID,
    })
    const config = s.config
    const options = { ...provider.options }
    const capabilities = protocolCapabilities(model)
    Object.assign(options, providerCredential(provider, undefined, s.credentialSources[model.providerID], model.api))
    if (model.api.npm === "@ai-sdk/openai-compatible") {
      options.includeUsage = capabilities.usage.includeStreamUsage
      options.supportsMultiPartToolContent = capabilities.toolResults.imageTransport === "chat-multipart"
    }
    const baseURL = model.api.url
    if (baseURL !== undefined) options.baseURL = baseURL
    options.headers = mergeProviderHeaders(options.headers, model.headers)
    const anonymous = model.api.npm === "@ai-sdk/openai" && customOpenAIEndpoint(model.api) && !options.apiKey
    if (anonymous) options.apiKey = "anonymous"
    const hasPostSignBodyMutation =
      (options.encoding !== undefined && options.encoding !== "none") ||
      (options.body !== undefined &&
        typeof options.body === "object" &&
        options.body !== null &&
        Object.keys(options.body).length > 0)
    if (model.api.protocol === "bedrock-converse" && !options.apiKey && hasPostSignBodyMutation) {
      throw new ProviderProtocolError(
        "PROVIDER_PROTOCOL_UNSUPPORTED",
        "AWS Signature Version 4 Bedrock requests do not support post-sign request compression or body overlays.",
      )
    }

    const apiKey =
      anonymous || options.apiKey === OAUTH_DUMMY_KEY
        ? undefined
        : (options.authToken ?? selectedAPIKey(options, provider.key))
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
    const proxyUrl = resolveFetchProxy(config)
    const declarativeOptions = Object.fromEntries(
      Object.entries(options).filter(([key, value]) => key !== "fetch" && value !== undefined),
    )
    const sdkSource =
      requestContext || customFetch || containsRuntimeCapability(declarativeOptions)
        ? undefined
        : canonicalDigestSource("opencorvus.provider.sdk-instance.v1", {
            providerID: model.providerID,
            npm: model.api.npm,
            protocol: model.api.protocol,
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
      const baseSignal = opts.signal ? AbortSignal.any([opts.signal, capacity.signal]) : capacity.signal
      opts.signal = baseSignal

      const { headerMs, chunkMs } = transportTimeouts(model.providerID, options, model.api.protocol)
      const headerActivity = headerMs
        ? withStreamActivity({
            idleMs: headerMs,
            signal: baseSignal,
            label: `provider:${model.providerID}:headers`,
          })
        : undefined
      if (headerActivity) opts.signal = headerActivity.signal
      let fetchActivity: ReturnType<typeof withStreamActivity> | undefined
      let response: Response
      let owned: ReadableStream<Uint8Array> | null = null
      let released = false
      const release = () => {
        if (released) return
        released = true
        capacity.release()
      }
      try {
        if (anonymous) {
          const headers = new Headers(opts.headers)
          headers.delete("authorization")
          opts.headers = headers
        }
        prepareProviderRequest(model, opts, options)
        response = await fetchFn(input, providerFetchInit(opts, proxyUrl, customFetch ? requestContext : undefined))
        owned = response.body
        opts.signal.throwIfAborted()
        headerActivity?.dispose()
        opts.signal = baseSignal
        if (chunkMs) {
          fetchActivity = withStreamActivity({
            idleMs: chunkMs,
            signal: baseSignal,
            label: `provider:${model.providerID}`,
          })
          opts.signal = fetchActivity.signal
        }
        if (owned) {
          const observer = response.ok ? takeProviderResponseObserver(response) : undefined
          const body = {
            source: owned,
            onChunk: observer ? (chunk: Uint8Array) => observer.onChunk(chunk.byteLength) : undefined,
            onSettlement(settlement: ReadableStreamActivitySettlement, error?: ReadableStreamErrorFacts) {
              try {
                observer?.onSettlement(settlement, error)
              } finally {
                release()
              }
            },
          }
          const wrapped = fetchActivity
            ? activityTrackedReadableStream({ ...body, activity: fetchActivity })
            : settlementTrackedReadableStream({ ...body, signal: opts.signal ?? undefined })
          owned = wrapped
          observer?.onBind(requestContext && "streamRequest" in requestContext ? requestContext : undefined)
          response = new Response(wrapped, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          })
        } else {
          fetchActivity?.dispose()
          release()
        }
      } catch (error) {
        headerActivity?.dispose()
        fetchActivity?.dispose()
        try {
          await owned?.cancel(error)
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], "Provider request and body cancellation failed", { cause: error })
        } finally {
          release()
        }
        throw error
      }
      if (response.ok) return response

      // Some streaming clients mask HTTP errors as empty output. Preserve
      // their status and retry headers, letting the reader own physical cleanup.
      const text = ProviderError.redactSensitiveProviderPayload(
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
        requestBodyValues: ProviderError.redactSensitiveProviderValue(requestBodyValues),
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
    if (e instanceof ProviderProtocolError) throw e
    throw new InitError({ providerID: model.providerID }, { cause: e })
  }
}

function freezeRequestContext(caller?: PhysicalRequestContext): PhysicalRequestContext | undefined {
  if (!caller) return undefined
  return "streamRequest" in caller
    ? Object.freeze({
        sessionID: caller.sessionID,
        affinity: caller.affinity,
        interaction: caller.interaction,
        origin: caller.origin,
        streamRequest: Object.freeze({ ...caller.streamRequest }),
        ...(caller.activity ? { activity: Object.freeze({ ...caller.activity }) } : {}),
      })
    : Object.freeze({ origin: caller.origin })
}

export async function resolveLanguageRoute(
  model: Model,
  opts?: { config?: Config.Info; state?: Promise<ProviderState> },
) {
  const s = await (opts?.state ?? stateFor(opts?.config))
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

  if (canonical.providerID !== model.providerID || canonical.id !== model.id ||
      !isDeepStrictEqual(canonical.api, model.api) || !isDeepStrictEqual(canonical.limit, model.limit) ||
      !isDeepStrictEqual(canonical.capabilities, model.capabilities)) {
    throw new ProviderProtocolError("PROVIDER_PROTOCOL_UNSUPPORTED", "Physical model route changed after request preparation")
  }
  const physicalID = canonical.api.protocol === "bedrock-converse" && s.modelIDs[canonical.providerID]
    ? s.modelIDs[canonical.providerID](canonical.api.id, provider.options)
    : canonical.api.id
  const route = Model.parse(canonical)
  route.api.id = physicalID
  route.options = { ...route.options, ...model.options }
  route.headers = { ...route.headers, ...model.headers }
  Object.freeze(route.api)
  Object.freeze(route.limit)
  Object.freeze(route.capabilities.input)
  Object.freeze(route.capabilities.output)
  Object.freeze(route.capabilities.interleaved)
  Object.freeze(route.capabilities)
  Object.freeze(route.cost.cache)
  Object.freeze(route.cost)
  Object.freeze(route.headers)
  Object.freeze(route.options)
  Object.freeze(route)
  const boundProvider = Object.freeze({
    ...provider,
    options: Object.freeze({ ...provider.options }),
    models: Object.freeze({ ...provider.models, [route.id]: route }),
  })
  const key = canonicalDigestSource("opencorvus.provider.language.v1", {
    providerID: route.providerID, modelID: route.id, api: [route.api.id, route.api.url ?? null, route.api.protocol, route.api.npm],
    headers: mergeProviderHeaders(boundProvider.options.headers, route.headers) ?? {},
  }).sha256
  return Object.freeze({ model: route, provider: boundProvider, language })

  async function language(caller?: PhysicalRequestContext): Promise<LanguageModel> {
    // A delayed SDK step retains this caller's immutable provenance. Shared
    // models and SDKs only own context-free declarative Provider state.
    const requestContext = freezeRequestContext(caller)
    if (!requestContext && s.models.has(key)) return s.models.get(key)!

    const sdk = await getSDK(route, boundProvider, s, requestContext)

    try {
      const language = createProtocolModel(sdk, route.api.protocol, route.api.id, route.api.npm)
      if (!requestContext) s.models.set(key, language)
      return language
    } catch (e) {
      if (e instanceof NoSuchModelError)
        throw new ModelNotFoundError(
          {
            modelID: route.id,
            providerID: route.providerID,
          },
          { cause: e },
        )
      throw e
    }
  }
}

export async function getLanguage(
  model: Model,
  opts?: { config?: Config.Info; state?: Promise<ProviderState>; requestContext?: PhysicalRequestContext },
): Promise<LanguageModel> {
  // Snapshot caller provenance synchronously before awaiting route resolution
  // so subsequent caller mutations cannot contaminate delayed physical fetches.
  const requestContext = freezeRequestContext(opts?.requestContext)
  const route = await resolveLanguageRoute(model, opts)
  return route.language(requestContext)
}

export async function getLanguageGlobal(
  model: Model,
  config: Config.Info,
  requestContext?: PhysicalRequestContext,
): Promise<LanguageModel> {
  const frozenContext = freezeRequestContext(requestContext)
  const globalState = globalStateFor(config)
  return getLanguage(model, { config, state: globalState, requestContext: frozenContext })
}
