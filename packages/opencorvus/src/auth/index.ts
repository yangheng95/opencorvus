import type { BigIntStats } from "node:fs"
import fs from "node:fs/promises"
import path from "path"
import { Global } from "../global"
import { Context } from "../util/context"
import z from "zod"
import { Filesystem } from "../util/filesystem"
import { withSharedJsonFactLock } from "../util/process-lock"
import { NamedError } from "@opencorvus-ai/util/error"
import crypto from "node:crypto"

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String((error as { code?: unknown }).code) === "ENOENT"
  )
}

export const OAUTH_DUMMY_KEY = "opencorvus-oauth-dummy-key"

export namespace Auth {
  export const InvalidProviderKeyError = NamedError.create(
    "AuthInvalidProviderKeyError",
    z.object({
      providerID: z.string(),
      message: z.string(),
    }),
  )

  export const ReadError = NamedError.create(
    "AuthReadError",
    z
      .object({
        operation: z.literal("read_saved_credentials"),
        reason: z.enum(["io", "malformed_json", "invalid_credential"]),
        message: z.string(),
      })
      .strict(),
  )
  export type ReadError = InstanceType<typeof ReadError>

  export function findReadError(error: unknown): ReadError | undefined {
    const seen = new Set<unknown>()
    let current = error
    while (current && typeof current === "object" && !seen.has(current)) {
      if (ReadError.isInstance(current)) return current
      seen.add(current)
      current = "cause" in current ? (current as { cause?: unknown }).cause : undefined
    }
    return undefined
  }

  const REDACTED_CREDENTIAL_SENTINEL = "<redacted>"

  function notRedactedSentinel(value: string): boolean {
    return value.trim() !== REDACTED_CREDENTIAL_SENTINEL
  }

  export const Oauth = z
    .object({
      type: z.literal("oauth"),
      refresh: z.string().refine(notRedactedSentinel, {
        message: "OAuth refresh token cannot be the redacted placeholder",
      }),
      access: z.string().refine(notRedactedSentinel, {
        message: "OAuth access token cannot be the redacted placeholder",
      }),
      expires: z.number(),
      methodID: z.string().optional(),
      accountId: z.string().optional(),
      enterpriseUrl: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .strict()
    .refine((value) => value.access.trim().length > 0 || value.refresh.trim().length > 0, {
      message: "OAuth credential requires a non-empty access or refresh token",
    })
    .meta({ ref: "OAuth" })

  export const Api = z
    .object({
      type: z.literal("api"),
      key: z
        .string()
        .min(1)
        .refine((value) => value.trim().length > 0, {
          message: "API key must contain non-whitespace characters",
        })
        .refine(notRedactedSentinel, {
          message: "API key cannot be the redacted placeholder",
        }),
      metadata: z.record(z.string(), z.string()).optional(),
    })
    .strict()
    .meta({ ref: "ApiAuth" })

  export const External = z
    .object({
      type: z.literal("external"),
      methodID: z
        .string()
        .min(1)
        .refine((value) => value.trim().length > 0, {
          message: "External auth methodID must contain non-whitespace characters",
        }),
      metadata: z.record(z.string(), z.string()).optional(),
    })
    .strict()
    .meta({ ref: "ExternalAuth" })

  export const WellKnown = z
    .object({
      type: z.literal("wellknown"),
      key: z
        .string()
        .min(1)
        .refine((value) => value.trim().length > 0, {
          message: "Well-known auth key must contain non-whitespace characters",
        })
        .refine(notRedactedSentinel, {
          message: "Well-known auth key cannot be the redacted placeholder",
        }),
      token: z
        .string()
        .min(1)
        .refine((value) => value.trim().length > 0, {
          message: "Well-known auth token must contain non-whitespace characters",
        })
        .refine(notRedactedSentinel, {
          message: "Well-known auth token cannot be the redacted placeholder",
        }),
    })
    .strict()
    .meta({ ref: "WellKnownAuth" })

  export const Info = z.discriminatedUnion("type", [Oauth, Api, External, WellKnown]).meta({ ref: "Auth" })
  export type Info = z.infer<typeof Info>

  const File = z.record(z.string(), z.unknown())
  const Entry = z.object({ generation: z.string().uuid(), info: Info.optional() })
  type Entry = z.infer<typeof Entry>
  export type Observation = { generation: string; info?: Info }
  export type InvalidEntryIssue = {
    providerID: string
    reason: "invalid_credential"
    message: string
  }

  function isWellKnownAuthEntry(key: string, value: unknown): boolean {
    if (/^https?:\/\//i.test(key)) return true
    if (!value || typeof value !== "object" || Array.isArray(value)) return false
    const record = value as { type?: unknown; info?: unknown }
    if (record.type === "wellknown") return true
    if (record.info && typeof record.info === "object" && !Array.isArray(record.info)) {
      return (record.info as { type?: unknown }).type === "wellknown"
    }
    return false
  }

  function authFilePath(): string {
    return path.join(Global.Path.data, "auth.json")
  }
  const mutationLocks = new Map<string, Promise<unknown>>()
  const UNSAFE_PROVIDER_KEYS = new Set(["__proto__", "constructor", "prototype"])

  export const ProviderKeySchema = z
    .string()
    .min(1)
    .regex(/^\S(?:.*\S)?$/, "providerID must not be blank or have leading/trailing whitespace")
    .refine((value) => !UNSAFE_PROVIDER_KEYS.has(value), {
      message: "providerID must not use a reserved JavaScript object key",
    })

  /** Exact-key contract for removing stored credentials, including historical padded keys. */
  export const RemovalProviderKeySchema = z
    .string()
    .min(1)
    .regex(/\S/, "providerID must contain non-whitespace characters")
    .refine((value) => !UNSAFE_PROVIDER_KEYS.has(value), {
      message: "providerID must not use a reserved JavaScript object key",
    })

  type ParsedAuthStore = {
    readonly entries: Record<string, Entry>
    readonly rawInvalid: Record<string, unknown>
    readonly issues: readonly InvalidEntryIssue[]
  }

  type AuthReadCache = {
    readonly filepath: string
    readonly ino: bigint
    readonly size: bigint
    readonly mtimeNs: bigint
    readonly ctimeNs: bigint
    readonly store: ParsedAuthStore
  }
  let cachedEntries: AuthReadCache | undefined

  function assertSafeProviderKey(key: string): void {
    if (!key || UNSAFE_PROVIDER_KEYS.has(key)) {
      throw new Error(`Invalid Auth provider key: ${JSON.stringify(key)}`)
    }
  }

  function assertValidWriteProviderKey(key: string, info?: Info): void {
    const parsed = ProviderKeySchema.safeParse(key)
    if (!parsed.success) {
      throw new InvalidProviderKeyError({
        providerID: key,
        message: `Invalid Auth provider key: ${JSON.stringify(key)} (${parsed.error.issues[0]?.message ?? "invalid"})`,
      })
    }
    if (info?.type !== "wellknown" && (key.includes("/") || key.includes("\\") || key === ".." || key.includes(".."))) {
      throw new InvalidProviderKeyError({
        providerID: key,
        message: `Invalid Auth provider key ${JSON.stringify(key)}: providerID must not contain "/", "\\\\", or ".."`,
      })
    }
  }

  function assertValidRemovalProviderKey(key: string): void {
    const parsed = RemovalProviderKeySchema.safeParse(key)
    if (!parsed.success) {
      throw new InvalidProviderKeyError({
        providerID: key,
        message: `Invalid Auth provider key: ${JSON.stringify(key)} (${parsed.error.issues[0]?.message ?? "invalid"})`,
      })
    }
  }

  function observation(entry: Entry): Observation {
    return structuredClone(entry)
  }

  // Vendor and plugin loaders use get() during discovery. A retained loader callback
  // must see live credentials again when it runs later (for example after a refresh).
  type Projection = { file: string; credentials?: Readonly<Record<string, Info>> }
  const projection = Context.create<Projection>("auth-projection")

  export async function withCredentialProjection<T>(credentials: Readonly<Record<string, Info>>, build: () => Promise<T>) {
    const scope: Projection = { file: authFilePath(), credentials }
    try {
      return await projection.provide(scope, build)
    } finally {
      // Async resources created by a plugin can outlive this projection.
      delete scope.credentials
    }
  }

  export async function get(providerID: string) {
    if (!providerID || UNSAFE_PROVIDER_KEYS.has(providerID)) return undefined
    const scope = projection.tryUse()
    if (scope?.credentials && scope.file === authFilePath()) {
      return Object.hasOwn(scope.credentials, providerID) ? structuredClone(scope.credentials[providerID]) : undefined
    }
    const entries = await readEntries()
    return Object.hasOwn(entries, providerID) ? observation(entries[providerID]).info : undefined
  }

  async function readStore(options?: { bypassCache?: boolean }): Promise<ParsedAuthStore> {
    const fp = authFilePath()
    let preStat: BigIntStats | undefined
    if (!options?.bypassCache) {
      try {
        preStat = await fs.stat(fp, { bigint: true })
        if (
          cachedEntries &&
          cachedEntries.filepath === fp &&
          cachedEntries.ino === preStat.ino &&
          cachedEntries.size === preStat.size &&
          cachedEntries.mtimeNs === preStat.mtimeNs &&
          cachedEntries.ctimeNs === preStat.ctimeNs
        ) {
          return cachedEntries.store
        }
      } catch (error) {
        if (isEnoent(error)) {
          cachedEntries = undefined
          return {
            entries: Object.create(null) as Record<string, Entry>,
            rawInvalid: Object.create(null) as Record<string, unknown>,
            issues: [],
          }
        }
      }
    }
    let data: Record<string, unknown>
    try {
      data = await Filesystem.readJson<Record<string, unknown>>(fp)
    } catch (error) {
      cachedEntries = undefined
      if (isEnoent(error)) data = {}
      else {
        const malformed = error instanceof SyntaxError
        throw new ReadError(
          {
            operation: "read_saved_credentials",
            reason: malformed ? "malformed_json" : "io",
            message: malformed
              ? "Saved Provider credentials contain malformed JSON"
              : "Saved Provider credentials could not be read",
          },
          { cause: error },
        )
      }
    }
    const file = File.safeParse(data)
    if (!file.success) {
      cachedEntries = undefined
      throw new ReadError(
        {
          operation: "read_saved_credentials",
          reason: "invalid_credential",
          message: "Saved Provider credentials do not satisfy the credential schema",
        },
        { cause: file.error },
      )
    }
    const parsed = Object.create(null) as Record<string, Entry>
    const rawInvalid = Object.create(null) as Record<string, unknown>
    const issues: InvalidEntryIssue[] = []
    for (const [key, value] of Object.entries(file.data)) {
      if (UNSAFE_PROVIDER_KEYS.has(key)) {
        cachedEntries = undefined
        throw new ReadError({
          operation: "read_saved_credentials",
          reason: "invalid_credential",
          message: "Saved Provider credentials do not satisfy the credential schema",
        })
      }
      const entry = Entry.safeParse(value)
      if (!entry.success) {
        // Remote well-known entries govern organization configuration and must fail closed.
        // Individual LLM provider entries are isolated so one corrupt provider credential
        // never cascades HTTP 503 onto unrelated providers or local project endpoints.
        if (isWellKnownAuthEntry(key, value)) {
          cachedEntries = undefined
          throw new ReadError(
            {
              operation: "read_saved_credentials",
              reason: "invalid_credential",
              message: "Saved Provider credentials do not satisfy the credential schema",
            },
            { cause: entry.error },
          )
        }
        rawInvalid[key] = value
        issues.push({
          providerID: key,
          reason: "invalid_credential",
          message: `Saved credential for provider "${key}" is incomplete or invalid; reconnect or remove it.`,
        })
        continue
      }
      parsed[key] = entry.data
    }
    const store: ParsedAuthStore = { entries: parsed, rawInvalid, issues }
    if (!options?.bypassCache && preStat) {
      const postStat = await fs.stat(fp, { bigint: true }).catch(() => undefined)
      if (
        postStat &&
        postStat.ino === preStat.ino &&
        postStat.size === preStat.size &&
        postStat.mtimeNs === preStat.mtimeNs &&
        postStat.ctimeNs === preStat.ctimeNs
      ) {
        cachedEntries = {
          filepath: fp,
          ino: postStat.ino,
          size: postStat.size,
          mtimeNs: postStat.mtimeNs,
          ctimeNs: postStat.ctimeNs,
          store,
        }
      } else {
        cachedEntries = undefined
      }
    }
    return store
  }

  async function readEntries(options?: { bypassCache?: boolean }): Promise<Record<string, Entry>> {
    return (await readStore(options)).entries
  }

  async function writeStore(entries: Record<string, Entry>, rawInvalid: Record<string, unknown>): Promise<void> {
    cachedEntries = undefined
    try {
      const merged: Record<string, unknown> = Object.create(null)
      for (const [key, value] of Object.entries(rawInvalid)) {
        if (!Object.hasOwn(entries, key)) merged[key] = value
      }
      for (const [key, value] of Object.entries(entries)) {
        merged[key] = value
      }
      await Filesystem.writeAtomic(authFilePath(), JSON.stringify(merged, null, 2), 0o600)
    } finally {
      cachedEntries = undefined
    }
  }

  /** Cache identity for projections across all providers, including removed credentials. */
  function generationFor(entries: Record<string, Entry>, rawInvalid: Record<string, unknown> = {}) {
    return {
      file: authFilePath(),
      generations: {
        ...Object.fromEntries(Object.keys(rawInvalid).map((id) => [id, "invalid"])),
        ...Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, entry.generation])),
      },
    }
  }

  export async function generations() {
    const store = await readStore()
    return generationFor(store.entries, store.rawInvalid)
  }

  export async function snapshot() {
    const store = await readStore()
    return { generation: generationFor(store.entries, store.rawInvalid), credentials: credentialsFor(store.entries) }
  }

  function freezeSnapshot(value: unknown): void {
    if (!value || typeof value !== "object" || Object.isFrozen(value)) return
    for (const child of Object.values(value)) freezeSnapshot(child)
    Object.freeze(value)
  }

  export async function snapshotWithIssues() {
    const store = await readStore()
    const snapshot = {
      generation: generationFor(store.entries, store.rawInvalid),
      credentials: credentialsFor(store.entries),
      issues: structuredClone(store.issues),
    }
    freezeSnapshot(snapshot)
    return snapshot
  }

  export async function all(): Promise<Record<string, Info>> {
    return credentialsFor(await readEntries())
  }

  function credentialsFor(entries: Record<string, Entry>): Record<string, Info> {
    return Object.fromEntries(
      Object.entries(entries).flatMap(([key, entry]) => (entry.info ? [[key, observation(entry).info!] as const] : [])),
    )
  }

  /**
   * Read, change and replace the credential store under one cross-process
   * lock. Two backends over the same data root otherwise read the same
   * snapshot, set different providers, and the later replacement drops the
   * earlier credential entirely.
   */
  function mutate<T>(run: () => Promise<T>): Promise<T> {
    return withSharedJsonFactLock({ locks: mutationLocks, filepath: authFilePath(), empty: "{}", mode: 0o600, run })
  }

  export async function set(key: string, info: Info) {
    await setWithGeneration(key, info, crypto.randomUUID())
  }

  /** Validate every key and credential before applying one atomic locked write. */
  export async function setMany(entries: Readonly<Record<string, Info>>): Promise<number> {
    const validated: Array<[string, Info]> = []
    for (const [key, rawInfo] of Object.entries(entries)) {
      assertValidWriteProviderKey(key)
      validated.push([key, Info.parse(rawInfo)])
    }
    if (validated.length === 0) return 0
    await mutate(async () => {
      const store = await readStore({ bypassCache: true })
      for (const [key, info] of validated) {
        store.entries[key] = Entry.parse({ generation: crypto.randomUUID(), info })
        delete store.rawInvalid[key]
      }
      await writeStore(store.entries, store.rawInvalid)
    })
    return validated.length
  }

  async function setWithGeneration(key: string, info: Info, generation: string): Promise<void> {
    const parsedInfo = Info.parse(info)
    assertValidWriteProviderKey(key, parsedInfo)
    await mutate(async () => {
      const store = await readStore({ bypassCache: true })
      store.entries[key] = Entry.parse({ generation, info: parsedInfo })
      delete store.rawInvalid[key]
      await writeStore(store.entries, store.rawInvalid)
    })
  }

  async function observeExactKey(key: string): Promise<Observation> {
    return mutate(async () => {
      const store = await readStore({ bypassCache: true })
      let entry = Object.hasOwn(store.entries, key) ? store.entries[key] : undefined
      if (!entry) {
        entry = { generation: crypto.randomUUID() }
        store.entries[key] = entry
        delete store.rawInvalid[key]
      }
      if (!entry.info) await writeStore(store.entries, store.rawInvalid)
      return observation(entry)
    })
  }

  /**
   * Establish a durable generation before starting an external credential
   * exchange. Missing credentials become generation-bearing tombstones so an
   * absent -> value -> absent ABA cannot make a stale exchange look current.
   */
  export async function observe(key: string): Promise<Observation> {
    assertValidWriteProviderKey(key)
    return observeExactKey(key)
  }

  /**
   * Establish a durable generation for exact-key credential removal, including
   * historically persisted keys that predate stricter write-key whitespace rules.
   */
  export async function observeForRemoval(key: string): Promise<Observation> {
    assertValidRemovalProviderKey(key)
    return observeExactKey(key)
  }

  /** Read the current durable generation without creating one. */
  export async function inspect(key: string): Promise<Observation | undefined> {
    if (!key || UNSAFE_PROVIDER_KEYS.has(key)) return undefined
    const entries = await readEntries()
    const entry = Object.hasOwn(entries, key) ? entries[key] : undefined
    return entry ? observation(entry) : undefined
  }

  /** Commit only while the exact observed credential generation is current. */
  export async function setIfGeneration(
    key: string,
    expectedGeneration: string | undefined,
    info: Info,
    generation: string,
  ): Promise<boolean> {
    const parsedInfo = Info.parse(info)
    assertValidWriteProviderKey(key, parsedInfo)
    return mutate(async () => {
      const store = await readStore({ bypassCache: true })
      const current = Object.hasOwn(store.entries, key) ? store.entries[key] : undefined
      if (current?.generation !== expectedGeneration) return false
      store.entries[key] = Entry.parse({ generation, info: parsedInfo })
      delete store.rawInvalid[key]
      await writeStore(store.entries, store.rawInvalid)
      return true
    })
  }

  /**
   * Replace only the metadata of the exact API or OAuth credential a caller observed.
   * A concurrent credential replacement wins; stale metadata must never
   * restore its old key or overwrite a newly authorized OAuth credential.
   */
  export async function updateApiMetadata(
    key: string,
    generation: string,
    patch: Record<string, string>,
  ): Promise<"updated" | "generation_conflict"> {
    const observed = await inspect(key)
    if ((observed?.info?.type !== "api" && observed?.info?.type !== "oauth") || observed.generation !== generation) return "generation_conflict"
    const updated = { ...observed.info, metadata: { ...observed.info.metadata, ...patch } }
    return await setIfGeneration(key, generation, updated, crypto.randomUUID()) ? "updated" : "generation_conflict"
  }

  export async function remove(key: string, expectedGeneration?: string) {
    assertSafeProviderKey(key)
    return mutate(async () => {
      const store = await readStore({ bypassCache: true })
      if (expectedGeneration !== undefined && store.entries[key]?.generation !== expectedGeneration) return false
      store.entries[key] = { generation: crypto.randomUUID() }
      delete store.rawInvalid[key]
      await writeStore(store.entries, store.rawInvalid)
      return true
    })
  }
}
