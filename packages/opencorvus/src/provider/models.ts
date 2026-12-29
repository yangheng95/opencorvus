import { LanguageProtocol } from "./protocol"
import { Global } from "../global"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import { isModelReference } from "./model-ref"
import { Log } from "../util/log"
import path from "path"
import fs from "fs/promises"
import z from "zod"
import { Installation } from "../installation"
import { Flag } from "../flag/flag"
import { statSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"
import { Filesystem } from "../util/filesystem"
import { withKeyedLock } from "../util/lock"
import bootstrapCatalogText from "./models-bootstrap.json" with { type: "text" }

export namespace ModelsDev {
  const log = Log.create({ service: "models.dev" })
  const KILO_API_URL = "https://api.kilo.ai/api/gateway"

  const Cost = z
    .object({
      input: z.number(),
      output: z.number(),
      cache_read: z.number().optional(),
      cache_write: z.number().optional(),
      reasoning: z.number().optional(),
      input_audio: z.number().optional(),
      output_audio: z.number().optional(),
    })
    .strict()

  const ExperimentalMode = z
    .object({
      cost: Cost.optional(),
      provider: z
        .object({
          body: z.record(z.string(), z.unknown()),
          headers: z.record(z.string(), z.string()).optional(),
        })
        .strict(),
    })
    .strict()

  const Experimental = z
    .object({
      modes: z.record(z.string(), ExperimentalMode),
    })
    .strict()

  export const Model = z
    .object({
      id: z.string(),
      name: z.string(),
      family: z.string().optional(),
      release_date: z.string(),
      attachment: z.boolean(),
      reasoning: z.boolean(),
      temperature: z.boolean().default(false),
      tool_call: z.boolean(),
      interleaved: z
        .union([
          z.literal(true),
          z
            .object({
              field: z.enum(["reasoning_content", "reasoning_details"]),
            })
            .strict(),
        ])
        .optional(),
      cost: Cost
        .extend({
          context_over_200k: Cost.strip().optional(),
        })
        .strip()
        .optional(),
      limit: z.object({
        context: z.number().int().min(0),
        input: z.number().int().min(0).optional(),
        output: z.number().int().min(0),
      }),
      modalities: z
        .object({
          input: z.array(z.enum(["text", "audio", "image", "video", "pdf"])),
          output: z.array(z.enum(["text", "audio", "image", "video", "pdf"])),
        })
        .optional(),
      experimental: Experimental.optional(),
      status: z.enum(["alpha", "beta", "deprecated"]).optional(),
      options: z.record(z.string(), z.any()).default({}),
      headers: z.record(z.string(), z.string()).optional(),
      provider: z.object({ protocol: LanguageProtocol.optional(), npm: z.string().optional(), api: z.string().optional() }).optional(),
      variants: z.record(z.string(), z.record(z.string(), z.any())).optional(),
    })
    .passthrough()
  export type Model = z.infer<typeof Model>

  /** Authoritative live metadata has no persisted-catalog defaults or extension fields. */
  export const LiveModelInfo = Model.strict()
    .safeExtend({
      temperature: z.boolean(),
      options: z.record(z.string(), z.any()),
    })
    .strict()
  export type LiveModelInfo = z.infer<typeof LiveModelInfo>

  const ModelMap = z.record(z.string(), Model).superRefine((models, ctx) => {
    for (const [key, model] of Object.entries(models)) {
      if (key !== model.id)
        ctx.addIssue({
          code: "custom",
          path: [key, "id"],
          message: "Model id must match its catalog key",
        })
    }
  })

  export const Provider = z
    .object({
      api: z.string().optional(),
      name: z.string(),
      env: z.array(z.string()),
      id: z.string(),
      protocol: LanguageProtocol.optional(),
      npm: z.string().optional(),
      models: ModelMap,
    })
    .passthrough()

  export type Provider = z.infer<typeof Provider>

  type Immutable<T> = T extends readonly unknown[]
    ? ReadonlyArray<Immutable<T[number]>>
    : T extends object
      ? { readonly [K in keyof T]: Immutable<T[K]> }
      : T
  export type ModelSnapshot = Immutable<Model>
  export type ProviderSnapshot = Immutable<Provider>
  export type CatalogSnapshot = Readonly<Record<string, ProviderSnapshot>>

  function freezeCatalog(catalog: Record<string, Provider>): CatalogSnapshot {
    function freeze(value: unknown): void {
      if (!value || typeof value !== "object" || Object.isFrozen(value)) return
      for (const child of Object.values(value)) freeze(child)
      Object.freeze(value)
    }
    freeze(catalog)
    return catalog
  }

  const Catalog = z.record(z.string(), Provider).superRefine((providers, ctx) => {
    for (const [providerID, provider] of Object.entries(providers)) {
      for (const modelID of Object.keys(provider.models)) {
        if (!isModelReference(`${providerID}/${modelID}`)) {
          ctx.addIssue({
            code: "custom",
            path: [providerID, "models", modelID, "id"],
            message: `Invalid model reference "${providerID}/${modelID}"`,
          })
        }
      }
    }
  })

  function kiloModel(id: string): Model {
    return {
      id,
      name: id === "inclusionai/ling-2.6-1t" ? "inclusionAI: Ling-2.6-1T" : id,
      family: "ling",
      attachment: false,
      reasoning: false,
      tool_call: true,
      temperature: true,
      release_date: "2026-04-23",
      modalities: {
        input: ["text"],
        output: ["text"],
      },
      limit: {
        context: 262_144,
        output: 32_768,
      },
      cost: {
        input: 0.3,
        output: 2.5,
        cache_read: 0.06,
      },
      options: {},
    }
  }

  function kiloProvider(input?: Provider): Provider {
    const ids = Object.keys(input?.models ?? {})
    const modelIDs = ids.length > 0 ? ids : ["inclusionai/ling-2.6-1t"]
    return {
      id: "kilo",
      env: input?.env ?? ["KILO_API_KEY"],
      npm: "@ai-sdk/openai-compatible",
      api: input?.api ?? KILO_API_URL,
      name: input?.name ?? "Kilo Gateway",
      models: Object.fromEntries(modelIDs.map((id) => [id, input?.models?.[id] ?? kiloModel(id)])),
    }
  }

  function opencorvusProvider(input?: Provider): Provider {
    const bundled = bootstrapCatalogSource().opencorvus
    if (!bundled) throw new Error("Bundled model catalog is missing required provider opencorvus")
    return input ?? bundled
  }

  export function migrateDefaultCatalog(input: Record<string, Provider>): Record<string, Provider> {
    if (input.opencorvus) return input
    return {
      ...input,
      opencorvus: opencorvusProvider(),
    }
  }

  export function withLocalProviders(input: Record<string, Provider>): Record<string, Provider> {
    return {
      ...input,
      opencorvus: opencorvusProvider(input.opencorvus),
      kilo: kiloProvider(input.kilo),
    }
  }

  const DEFAULT_CATALOG_URL = "https://models.dev/api.json"

  export function catalogUrl(): string {
    return Flag.OPENCORVUS_MODELS_URL?.trim() || DEFAULT_CATALOG_URL
  }

  const LOCAL_PROVIDER_IDS = ["opencorvus", "kilo"] as const
  const catalogWriterLocks = new Map<string, Promise<unknown>>()

  export function catalogPath(): string {
    return path.resolve(Flag.OPENCORVUS_MODELS_PATH ?? path.join(Global.Path.data, "models.json"))
  }

  function bootstrapCatalogSource(): Record<string, Provider> {
    let input: unknown
    try {
      input = JSON.parse(bootstrapCatalogText as unknown as string)
    } catch (error) {
      throw new Error(
        `Bundled model catalog is invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    return parseCatalog(input, "bundled bootstrap", false)
  }

  function bootstrapCatalog(): Record<string, Provider> {
    return parseCatalog(withLocalProviders(bootstrapCatalogSource()), "bundled bootstrap")
  }

  async function provisionDefaultCatalog(source: string): Promise<void> {
    if (Flag.OPENCORVUS_MODELS_PATH) return
    if (await Filesystem.exists(source)) return
    const body = JSON.stringify(bootstrapCatalog(), null, 2)
    const created = await Filesystem.writeAtomicIfAbsent(source, body, 0o600)
    if (created) log.info("provisioned bundled model catalog", { source })
  }

  export async function migrateDefaultCatalogFile(source = catalogPath()): Promise<boolean> {
    if (source === catalogPath() && Flag.OPENCORVUS_MODELS_PATH) return false
    await fs.mkdir(path.dirname(source), { recursive: true })
    return withKeyedLock(catalogWriterLocks, source, async () => {
      return withProcessLock(source, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY }, async () => {
        const current = parseCatalog(await Filesystem.readJson<unknown>(source), source, false)
        if (current.opencorvus) return false
        const next = parseCatalog(migrateDefaultCatalog(current), source)
        await Filesystem.writeAtomic(source, JSON.stringify(next, null, 2), 0o600)
        return true
      })
    })
  }

  async function writeCatalogTransaction(
    update: (current: Record<string, Provider>) => Record<string, Provider>,
    expectedRevision?: string,
  ): Promise<Record<string, Provider>> {
    const source = catalogPath()
    await provisionDefaultCatalog(source)
    await migrateDefaultCatalogFile(source)
    await fs.mkdir(path.dirname(source), { recursive: true })
    return withKeyedLock(catalogWriterLocks, source, async () => {
      return withProcessLock(source, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY }, async () => {
        const current = parseCatalog(await Filesystem.readJson<unknown>(source), source)
        if (expectedRevision !== undefined && revisionFor(source) !== expectedRevision)
          throw new Error("Model catalog revision changed before publication")
        const updated = update(current)
        if (updated === current) return current
        const next = parseCatalog(updated, source)
        await Filesystem.writeAtomic(source, JSON.stringify(next, null, 2), 0o600)
        ModelsDev.Data.reset()
        return next
      })
    })
  }

  function parseCatalog(input: unknown, source: string, requireLocalProviders = true): Record<string, Provider> {
    const parsed = Catalog.safeParse(input)
    if (!parsed.success) {
      const details = parsed.error.issues
        .slice(0, 20)
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ")
      throw new Error(`Model catalog ${source} is invalid: ${details}`)
    }
    const catalog = parsed.data
    if (requireLocalProviders) {
      for (const providerID of LOCAL_PROVIDER_IDS) {
        if (!catalog[providerID]) {
          throw new Error(`Model catalog ${source} is missing required provider ${providerID}`)
        }
      }
    }
    return catalog
  }

  export function validateExplicitCatalog(input: unknown): Record<string, Provider> {
    return parseCatalog(input, "explicit model catalog")
  }

  function revisionFor(source: string) {
    const stat = statSync(source, { bigint: true, throwIfNoEntry: false })
    return JSON.stringify([source, stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)])
  }

  let cache: { revision: string; promise: Promise<CatalogSnapshot> } | undefined

  async function readCatalog(source: string): Promise<CatalogSnapshot> {
    try {
      await provisionDefaultCatalog(source)
      await migrateDefaultCatalogFile(source)
      const before = revisionFor(source)
      const input = await Filesystem.readJson<unknown>(source)
      if (source !== catalogPath() || before !== revisionFor(source)) return Data()
      return freezeCatalog(parseCatalog(input, source))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      throw new Error(`Model catalog ${source} is unreadable: ${message}`, { cause })
    }
  }

  export function revision() {
    return revisionFor(catalogPath())
  }

  // Share only reads of the same physical generation. Failed reads are retryable.
  export const Data = Object.assign(function data(): Promise<CatalogSnapshot> {
    const source = catalogPath()
    let revision: string
    try {
      revision = revisionFor(source)
    } catch (cause) {
      return Promise.reject(new Error(`Model catalog ${source} is unreadable`, { cause }))
    }
    if (cache?.revision === revision) return cache.promise
    const promise = readCatalog(source).catch((error) => {
      if (cache?.promise === promise) cache = undefined
      throw error
    })
    cache = { revision, promise }
    return promise
  }, { reset() { cache = undefined } })

  export async function get() {
    return Data()
  }

  /** Provisioning can change the file during the first read. Associate a
   * refresh only with the stable declaration used to derive its new models. */
  export async function versionedCatalog() {
    for (;;) {
      const before = revision()
      const catalog = await get()
      if (before === revision()) return { catalog, revision: before }
    }
  }

  export async function replaceProviderModels(
    providerID: string,
    models: Readonly<Record<string, ModelSnapshot>>,
    expectedRevision?: string,
  ): Promise<Provider> {
    const parsedModels = ModelMap.parse(models)
    const next = await writeCatalogTransaction((current) => {
      const provider = current[providerID]
      if (!provider) throw new Error(`Model catalog is missing provider ${providerID}`)
      return {
        ...current,
        [providerID]: {
          ...provider,
          models: parsedModels,
        },
      }
    }, expectedRevision)
    return next[providerID]!
  }

  /**
   * Atomically merge models that are missing from `providerID` in the persisted
   * catalog without overwriting any existing entries.
   */
  export async function mergeMissingProviderModels(
    providerID: string,
    models: Readonly<Record<string, ModelSnapshot>>,
    expectedRevision?: string,
  ): Promise<Provider | undefined> {
    if (Object.keys(models).length === 0) return undefined
    const parsedModels = ModelMap.parse(models)
    const next = await writeCatalogTransaction((current) => {
      const provider = current[providerID]
      if (!provider) return current
      let changed = false
      const merged = { ...provider.models }
      for (const [id, model] of Object.entries(parsedModels)) {
        if (merged[id]) continue
        merged[id] = model
        changed = true
      }
      if (!changed) return current
      return {
        ...current,
        [providerID]: {
          ...provider,
          models: merged,
        },
      }
    }, expectedRevision)
    return next[providerID]
  }

  /**
   * Pull a fresh registry catalog from the configured URL and atomically replace
   * the canonical catalog file. Returns `{ ok: true, fetchedAt }` on a
   * successful update, otherwise `{ ok: false, error }`. Callers are the
   * UI button in ProvidersPanel, `opencorvus models --refresh`, and
   * `POST /provider/refresh` — there is no implicit invocation.
   */
  export async function refresh(): Promise<{ ok: true; fetchedAt: number } | { ok: false; error: string }> {
    try {
      const before = await versionedCatalog()
      const source = catalogUrl()
      const result = await fetch(source, {
        headers: { "User-Agent": Installation.USER_AGENT },
        signal: AbortSignal.timeout(10 * 1000),
      })
      if (!result.ok) {
        await result.body?.cancel?.().catch(() => undefined)
        const error = `${result.status} ${result.statusText}`
        log.error("registry refresh non-2xx", { error, source })
        return { ok: false, error }
      }
      const remote = parseCatalog(await result.json(), source, false)
      if (Object.keys(remote).length === 0) {
        throw new Error(`Registry refresh returned an empty provider catalog from ${source}`)
      }
      await writeCatalogTransaction(current => {
        const next = withLocalProviders(remote)
        for (const [id, provider] of Object.entries(current)) {
          // Live discovery owns the complete OpenCorvus model set. Preserve
          // other model publications that raced this registry fetch too.
          if (id !== "opencorvus" && isDeepStrictEqual(provider.models, before.catalog[id]?.models)) continue
          next[id] = { ...(next[id] ?? provider), models: provider.models }
        }
        return next
      })
      const fetchedAt = Date.now()
      log.info("registry refreshed", { fetchedAt })
      return { ok: true, fetchedAt }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      log.error("registry refresh failed", { error })
      return { ok: false, error }
    }
  }
}
