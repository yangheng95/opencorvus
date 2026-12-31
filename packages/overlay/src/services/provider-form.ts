import type { ProviderConfig } from "@opencorvus-ai/sdk"

export type LanguageProtocol = NonNullable<ProviderConfig["protocol"]>
type ProviderOptions = NonNullable<ProviderConfig["options"]>

export const DEFAULT_CUSTOM_PROVIDER_PROTOCOL: LanguageProtocol = "openai-chat"

export const CUSTOM_PROVIDER_PROTOCOLS = [
  "openai-chat",
  "open-responses",
  "openai-responses",
  "anthropic-messages",
  "google-gemini",
  "google-interactions",
] as const satisfies readonly LanguageProtocol[]

export const PROVIDER_ENCODINGS = ["none", "gzip", "zstd"] as const satisfies readonly ProviderOptions["encoding"][]

const SDK_PROTOCOLS: Record<string, readonly LanguageProtocol[]> = {
  "@ai-sdk/openai": ["openai-responses", "openai-chat", "open-responses"],
  "@ai-sdk/openai-compatible": ["openai-chat", "open-responses", "openai-responses"],
  "@ai-sdk/azure": ["openai-responses", "openai-chat"],
  "@ai-sdk/xai": ["openai-responses"],
  "@ai-sdk/amazon-bedrock/mantle": ["openai-responses", "openai-chat"],
  "@ai-sdk/anthropic": ["anthropic-messages"],
  "@ai-sdk/google-vertex/anthropic": ["anthropic-messages"],
  "@ai-sdk/google": ["google-gemini", "google-interactions"],
  "@ai-sdk/google-vertex": ["google-gemini", "google-interactions"],
  "@ai-sdk/amazon-bedrock": ["bedrock-converse"],
  "gitlab-ai-provider": ["gitlab-agentic", "gitlab-workflow"],
  "@gitlab/gitlab-ai-provider": ["gitlab-agentic", "gitlab-workflow"],
}

function npmSupportsProtocol(npm: unknown, protocol: LanguageProtocol): boolean {
  if (typeof npm !== "string" || !npm.trim()) return true
  const supported = Object.hasOwn(SDK_PROTOCOLS, npm) ? SDK_PROTOCOLS[npm]! : ["openai-chat"]
  return supported.includes(protocol)
}

export interface ProviderTransportFields {
  headerTimeout: string | false
  chunkTimeout: string | false
  encoding: "" | ProviderOptions["encoding"]
  supportsMultiPartToolContent: "" | "true" | "false"
  headers: string
  body: string
}

export const modelLimitFields = ["input", "context", "output"] as const
export type ProviderModelLimitFields = Record<typeof modelLimitFields[number], string>
type ModelLimit = Partial<Record<keyof ProviderModelLimitFields, number>>
export interface DiscoveredModelLimitMetadata {
  limit?: ModelLimit
}

export interface ProviderFormValues {
  name: string
  api: string
  protocol: LanguageProtocol
  env: string
  models: string
  modelProtocols: ReadonlyMap<string, LanguageProtocol>
  modelLimits: ReadonlyMap<string, ProviderModelLimitFields>
  transport: ProviderTransportFields
}

function sanitizeProviderId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
}

/** Resolve the declaration key shared by the form preview, discovery and save. */
export function providerFormID(input: { existing?: string | null; id: string; name: string; api: string }): string {
  if (input.existing) return input.existing
  const explicit = sanitizeProviderId(input.id) || sanitizeProviderId(input.name)
  if (explicit) return explicit
  try {
    const url = new URL(input.api.trim())
    const host = url.hostname
    if (host.startsWith("[") && host.endsWith("]")) {
      const address = host.slice(1, -1).replaceAll(":", "_")
      return sanitizeProviderId(`ipv6-${address}${url.port ? `-${url.port}` : ""}`)
    }
    if (/^\d+(?:\.\d+){3}$/.test(host) || host === "localhost" || host.endsWith(".localhost")) {
      return sanitizeProviderId(url.host)
    }
    const parts = host.split(".").filter(Boolean)
    return sanitizeProviderId(parts.length >= 2 ? parts[parts.length - 2]! : (parts[0] ?? ""))
  } catch {
    return ""
  }
}

type ProviderFormApiCode = "PROVIDER_API_REQUIRED" | "PROVIDER_API_INVALID"

export class ProviderFormApiError extends Error {
  constructor(readonly code: ProviderFormApiCode) {
    super(code === "PROVIDER_API_REQUIRED" ? "API URL is required." : "API URL must be a valid absolute HTTP(S) URL.")
    this.name = "ProviderFormApiError"
  }
}

/** Validate an explicit endpoint edit; untouched fields remain owned by the current definition. */
export function validateProviderFormApi(
  raw: string,
  initial?: string,
): { ok: true; changed: boolean; value: string } | { ok: false; changed: true; code: ProviderFormApiCode } {
  const normalize = (value: string) => value.trim().replace(/\/+$/, "")
  const value = normalize(raw)
  if (initial !== undefined && value === normalize(initial)) return { ok: true, changed: false, value }
  if (!value) return { ok: false, changed: true, code: "PROVIDER_API_REQUIRED" }
  try {
    const url = new URL(value)
    if (
      !/^https?:\/\//i.test(value) ||
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      return { ok: false, changed: true, code: "PROVIDER_API_INVALID" }
    }
    return { ok: true, changed: true, value }
  } catch {
    return { ok: false, changed: true, code: "PROVIDER_API_INVALID" }
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function providerModelIDs(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ]
}

export function mergeDiscoveredProviderModels(existing: string, discovered: readonly string[]): string {
  return providerModelIDs([existing, ...discovered].join("\n")).join("\n")
}

function positiveLimitText(value: unknown): string {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : ""
}

export function mergeDiscoveredProviderModelLimits(
  existing: ReadonlyMap<string, ProviderModelLimitFields>,
  discovered: Readonly<Record<string, DiscoveredModelLimitMetadata>> | undefined,
): Map<string, ProviderModelLimitFields> {
  const next = new Map(existing)
  if (!discovered) return next
  for (const [id, meta] of Object.entries(discovered)) {
    const limit = meta?.limit
    if (!limit) continue
    const draft = { input: "", context: "", output: "", ...next.get(id) }
    for (const field of modelLimitFields) {
      if (!draft[field].trim()) draft[field] = positiveLimitText(limit[field])
    }
    if (modelLimitFields.some(field => draft[field])) next.set(id, draft)
  }
  return next
}

export function modelTestTarget(values: ProviderFormValues, modelID: string) {
  return { modelID, protocol: values.modelProtocols.get(modelID) ?? values.protocol }
}

export function providerTestTarget(
  providerID: string,
  configuredModel: string | undefined,
  editorModel?: ReturnType<typeof modelTestTarget>,
): { providerID: string; modelID?: string; protocol?: LanguageProtocol } {
  if (editorModel) return { providerID, ...editorModel }
  const reference = configuredModel?.trim()
  const prefix = providerID + "/"
  if (reference?.startsWith(prefix) && reference.length > prefix.length) {
    return { providerID, modelID: reference.slice(prefix.length) }
  }
  return { providerID }
}

function environmentNames(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,\r\n]/)
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ]
}

function timeoutField(value: number | false | undefined) {
  return value === false ? false : String(value ?? "")
}

export function providerConfiguredApi(config: ProviderConfig): string {
  const baseURL = config.options?.baseURL
  if (typeof baseURL === "string" && baseURL.trim()) return baseURL
  return typeof config.api === "string" ? config.api : ""
}

export function providerFormValues(
  config: ProviderConfig,
  defaultProtocol: LanguageProtocol = DEFAULT_CUSTOM_PROVIDER_PROTOCOL,
): ProviderFormValues {
  const options = config.options ?? {}
  const modelProtocols = new Map<string, LanguageProtocol>()
  const modelLimits = new Map<string, ProviderModelLimitFields>()
  for (const [id, model] of Object.entries(config.models ?? {})) {
    if (model?.provider?.protocol) modelProtocols.set(id, model.provider.protocol)
    const input = String(model?.limit?.input ?? "")
    const context = String(model?.limit?.context ?? "")
    const output = String(model?.limit?.output ?? "")
    if (input || context || output) modelLimits.set(id, { input, context, output })
  }
  return {
    name: typeof config.name === "string" ? config.name : "",
    api: providerConfiguredApi(config),
    protocol: config.protocol ?? defaultProtocol,
    env: Array.isArray(config.env) ? config.env.filter((value) => typeof value === "string").join(", ") : "",
    models: record(config.models) ? Object.keys(config.models).join("\n") : "",
    modelProtocols,
    modelLimits,
    transport: {
      headerTimeout: timeoutField(options.headerTimeout),
      chunkTimeout: timeoutField(options.chunkTimeout),
      encoding: options.encoding ?? "",
      supportsMultiPartToolContent: options.supportsMultiPartToolContent === undefined
        ? "" : options.supportsMultiPartToolContent ? "true" : "false",
      headers: options.headers ? JSON.stringify(options.headers, null, 2) : "",
      body: options.body ? JSON.stringify(options.body, null, 2) : "",
    },
  }
}

export class ProviderModelLimitError extends Error {
  constructor(
    readonly modelID: string,
    readonly field: keyof ProviderModelLimitFields,
    readonly reason: "invalid" | "exceeds_context" = "invalid",
    readonly limit?: Readonly<ModelLimit>,
  ) {
    super(`${modelID}.${field}`)
    this.name = "ProviderModelLimitError"
  }
}

function parseModelLimitField(
  modelID: string,
  field: keyof ProviderModelLimitFields,
  raw: string | undefined,
): number | undefined {
  const text = (raw ?? "").trim()
  if (!text) return undefined
  const value = Number(text)
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < 1) {
    throw new ProviderModelLimitError(modelID, field)
  }
  return value
}

function validateModelLimit(modelID: string, limit: ModelLimit) {
  for (const field of modelLimitFields) {
    const value = limit[field]
    if (value === undefined) continue
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new ProviderModelLimitError(modelID, field, "invalid", limit)
    }
    if (field !== "context" && limit.context !== undefined && value > limit.context) {
      throw new ProviderModelLimitError(modelID, field, "exceeds_context", limit)
    }
  }
}

// Historical fields are comparison data. A removed model must never be parsed,
// and even a malformed saved number must be distinguishable from a blank edit.
function changedLimitFields(initial: ProviderFormValues | null, id: string, values: ProviderFormValues) {
  const before = initial?.modelLimits.get(id)
  const submitted = values.modelLimits.get(id)
  const normalize = (value?: string) => (value ?? "").trim().replace(/^0+(?=\d)/, "")
  return modelLimitFields.filter(field => normalize(before?.[field]) !== normalize(submitted?.[field]))
}

export function collectProviderModelLimitErrors(
  modelIDs: Iterable<string>,
  limits: ReadonlyMap<string, ProviderModelLimitFields> | undefined,
): ProviderModelLimitError[] {
  const issues: ProviderModelLimitError[] = []
  if (!limits) return issues
  for (const modelID of modelIDs) {
    const entry = limits.get(modelID)
    if (!entry) continue
    const limit: ModelLimit = {}
    const parsedFields = new Set<keyof ProviderModelLimitFields>()
    for (const field of modelLimitFields) {
      try {
        const value = parseModelLimitField(modelID, field, entry[field])
        if (value !== undefined) {
          limit[field] = value
          parsedFields.add(field)
        }
      } catch (error) {
        if (error instanceof ProviderModelLimitError) {
          issues.push(error)
        } else {
          throw error
        }
      }
    }
    for (const field of modelLimitFields) {
      if (!parsedFields.has(field)) continue
      const value = limit[field]
      if (value === undefined) continue
      if (!Number.isSafeInteger(value) || value < 1) {
        issues.push(new ProviderModelLimitError(modelID, field, "invalid", limit))
      } else if (field !== "context" && limit.context !== undefined && value > limit.context) {
        issues.push(new ProviderModelLimitError(modelID, field, "exceeds_context", limit))
      }
    }
  }
  return issues
}

export function parseProviderModelLimits(
  modelIDs: Iterable<string>,
  limits: ReadonlyMap<string, ProviderModelLimitFields> | undefined,
): Map<string, ModelLimit> {
  const parsed = new Map<string, ModelLimit>()
  if (!limits) return parsed
  for (const modelID of modelIDs) {
    const entry = limits.get(modelID)
    if (!entry) continue
    const limit: ModelLimit = {}
    for (const field of modelLimitFields) {
      const value = parseModelLimitField(modelID, field, entry[field])
      if (value !== undefined) limit[field] = value
    }
    validateModelLimit(modelID, limit)
    if (Object.keys(limit).length) parsed.set(modelID, limit)
  }
  return parsed
}

export class ProviderTransportError extends Error {
  constructor(readonly field: keyof ProviderTransportFields) {
    super(field)
    this.name = "ProviderTransportError"
  }
}

/** Blank fields inherit the server policy. A disabled timeout is distinct from an inherited one. */
export function parseProviderTransport(fields: ProviderTransportFields): ProviderOptions {
  const options: ProviderOptions = {}
  for (const key of ["headerTimeout", "chunkTimeout"] as const) {
    const raw = fields[key]
    if (raw === false) {
      options[key] = false
      continue
    }
    const text = raw.trim()
    if (!text) continue
    const ms = Number(text)
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(ms) || ms < 1) throw new ProviderTransportError(key)
    options[key] = ms
  }
  if (fields.encoding !== "") {
    if (!PROVIDER_ENCODINGS.includes(fields.encoding)) throw new ProviderTransportError("encoding")
    options.encoding = fields.encoding
  }
  if (fields.supportsMultiPartToolContent !== "") {
    if (fields.supportsMultiPartToolContent !== "true" && fields.supportsMultiPartToolContent !== "false") {
      throw new ProviderTransportError("supportsMultiPartToolContent")
    }
    options.supportsMultiPartToolContent = fields.supportsMultiPartToolContent === "true"
  }
  for (const key of ["headers", "body"] as const) {
    const text = fields[key].trim()
    if (!text) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new ProviderTransportError(key)
    }
    if (!record(parsed)) throw new ProviderTransportError(key)
    if (key === "headers") {
      if (Object.values(parsed).some((value) => typeof value !== "string")) throw new ProviderTransportError(key)
      options.headers = parsed as Record<string, string>
    } else {
      options.body = parsed
    }
  }
  return options
}

/** Merge only submitted changes, including individual keys in request headers and nested body extensions. */
function applyTransportEdits(
  current: Record<string, unknown>,
  initial: Record<string, unknown>,
  submitted: Record<string, unknown>,
) {
  for (const key of Object.keys(initial)) {
    if (!Object.hasOwn(submitted, key)) delete current[key]
  }
  for (const [key, value] of Object.entries(submitted)) {
    const before = Object.hasOwn(initial, key) ? initial[key] : undefined
    if (JSON.stringify(before) === JSON.stringify(value)) continue
    let next = value
    if (record(value)) {
      const nested = Object.hasOwn(current, key) && record(current[key]) ? current[key] : {}
      applyTransportEdits(nested, record(before) ? before : {}, value)
      next = nested
    }
    Object.defineProperty(current, key, { value: next, enumerable: true, configurable: true, writable: true })
  }
}

export class ProviderFormConflictError extends Error {
  constructor(readonly code: "PROVIDER_ALREADY_EXISTS" | "PROVIDER_REMOVED") {
    super(
      code === "PROVIDER_ALREADY_EXISTS"
        ? "This provider ID already exists. Choose another ID or edit the existing provider."
        : "This provider was removed while editing. Reopen the provider list before saving.",
    )
    this.name = "ProviderFormConflictError"
  }
}

/** Apply only explicit edits to the latest canonical definition read by the config writer. */
export function applyProviderForm(input: {
  id: string
  current: unknown
  initial: ProviderFormValues | null
  values: ProviderFormValues
}): ProviderConfig {
  const { id, initial, values } = input
  const current = record(input.current) ? input.current : undefined
  if (!initial && current) throw new ProviderFormConflictError("PROVIDER_ALREADY_EXISTS")
  if (initial && !current) throw new ProviderFormConflictError("PROVIDER_REMOVED")
  const next: ProviderConfig = structuredClone(current ?? {})
  const name = (value: string) => value.trim() || id
  if (!initial || name(values.name) !== name(initial.name)) next.name = name(values.name)
  const api = validateProviderFormApi(values.api, initial?.api)
  if (api.ok === false) throw new ProviderFormApiError(api.code)
  if (api.changed) {
    next.api = api.value
    if (next.options && typeof next.options === "object" && "baseURL" in next.options) {
      delete (next.options as Record<string, unknown>).baseURL
      if (!Object.keys(next.options).length) delete next.options
    }
  }
  if (values.protocol !== initial?.protocol) {
    next.protocol = values.protocol
    if (!npmSupportsProtocol(next.npm, values.protocol)) delete next.npm
  }
  const options = next.options ?? {}
  const previous = initial ? parseProviderTransport(initial.transport) : {}
  const submitted = parseProviderTransport(values.transport)
  if (JSON.stringify(previous) !== JSON.stringify(submitted)) {
    applyTransportEdits(options, previous, submitted)
    if (Object.keys(options).length) next.options = options
    else delete next.options
  }
  const env = environmentNames(values.env)
  if (!initial || JSON.stringify(env) !== JSON.stringify(environmentNames(initial.env))) next.env = env

  const initialIDs = new Set(initial ? providerModelIDs(initial.models) : [])
  const selectedIDs = new Set(providerModelIDs(values.models))
  const submittedLimits = parseProviderModelLimits(selectedIDs, values.modelLimits)
  const changedModels =
    !initial || initialIDs.size !== selectedIDs.size || [...selectedIDs].some((modelID) =>
      !initialIDs.has(modelID) ||
      initial.modelProtocols.get(modelID) !== values.modelProtocols.get(modelID) ||
      changedLimitFields(initial, modelID, values).length > 0)
  if (changedModels) {
    const models = next.models ?? {}
    for (const modelID of initialIDs) {
      if (!selectedIDs.has(modelID)) delete models[modelID]
    }
    for (const modelID of selectedIDs) {
      const isNewModel = !initialIDs.has(modelID)
      // An unchanged ID removed by a concurrent writer remains removed.
      if (isNewModel && !Object.hasOwn(models, modelID)) {
        Object.defineProperty(models, modelID, {
          value: { name: modelID, tool_call: true },
          enumerable: true,
          configurable: true,
          writable: true,
        })
      }
      if (!Object.hasOwn(models, modelID)) continue
      const model = models[modelID]
      const protocol = values.modelProtocols.get(modelID)
      if (protocol !== initial?.modelProtocols.get(modelID)) {
        const provider = model.provider ?? {}
        if (protocol) {
          provider.protocol = protocol
          if (!npmSupportsProtocol(provider.npm, protocol)) delete provider.npm
        } else {
          delete provider.protocol
        }
        if (Object.keys(provider).length) model.provider = provider
        else delete model.provider
      }
      const nextLimit = submittedLimits.get(modelID)
      const changes = changedLimitFields(initial, modelID, values)
      if (changes.length) {
        const limit: ModelLimit = { ...model.limit }
        for (const field of changes) {
          const value = nextLimit?.[field]
          if (value === undefined) delete limit[field]
          else limit[field] = value
        }
        if (Object.keys(limit).length) model.limit = limit as NonNullable<typeof model.limit>
        else delete model.limit
      }
    }
    next.models = models
  }
  for (const [modelID, model] of Object.entries(next.models ?? {})) {
    if (model?.limit) validateModelLimit(modelID, model.limit)
  }
  return next
}

/** Check whether an edit form differs from its saved canonical definition or carries a new API key. */
export function isProviderFormDirty(input: {
  id: string
  initial: ProviderFormValues | null
  values: ProviderFormValues
  apiKey: string
}): boolean {
  const { id, initial, values, apiKey } = input
  if (!initial) return true
  if (apiKey.trim()) return true
  const normalizeName = (value: string) => value.trim() || id
  if (normalizeName(values.name) !== normalizeName(initial.name)) return true
  if (validateProviderFormApi(values.api, initial.api).changed) return true
  if (values.protocol !== initial.protocol) return true
  if (JSON.stringify(environmentNames(values.env)) !== JSON.stringify(environmentNames(initial.env))) return true
  try {
    const previousTransport = parseProviderTransport(initial.transport)
    const nextTransport = parseProviderTransport(values.transport)
    if (JSON.stringify(previousTransport) !== JSON.stringify(nextTransport)) return true
  } catch {
    return true
  }
  const initialIDs = new Set(providerModelIDs(initial.models))
  const selectedIDs = new Set(providerModelIDs(values.models))
  if (initialIDs.size !== selectedIDs.size) return true
  for (const modelID of selectedIDs) {
    if (!initialIDs.has(modelID)) return true
    if (initial.modelProtocols.get(modelID) !== values.modelProtocols.get(modelID)) return true
    if (changedLimitFields(initial, modelID, values).length > 0) return true
  }
  return false
}
