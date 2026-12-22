import type { BigIntStats } from "node:fs"
import fs from "node:fs/promises"
import path from "path"
import { Global } from "../global"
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

  export const Oauth = z
    .object({
      type: z.literal("oauth"),
      refresh: z.string(),
      access: z.string(),
      expires: z.number(),
      methodID: z.string().optional(),
      accountId: z.string().optional(),
      enterpriseUrl: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .meta({ ref: "OAuth" })

  export const Api = z
    .object({
      type: z.literal("api"),
      key: z.string(),
      metadata: z.record(z.string(), z.string()).optional(),
    })
    .meta({ ref: "ApiAuth" })

  export const External = z
    .object({
      type: z.literal("external"),
      methodID: z.string(),
      metadata: z.record(z.string(), z.string()).optional(),
    })
    .meta({ ref: "ExternalAuth" })

  export const WellKnown = z
    .object({
      type: z.literal("wellknown"),
      key: z.string(),
      token: z.string(),
    })
    .meta({ ref: "WellKnownAuth" })

  export const Info = z.discriminatedUnion("type", [Oauth, Api, External, WellKnown]).meta({ ref: "Auth" })
  export type Info = z.infer<typeof Info>

  const File = z.record(z.string(), z.unknown())
  const Entry = z.object({ generation: z.string().uuid(), info: Info.optional() })
  type Entry = z.infer<typeof Entry>
  export type Observation = { generation: string; info?: Info }

  function authFilePath(): string {
    return path.join(Global.Path.data, "auth.json")
  }
  const mutationLocks = new Map<string, Promise<unknown>>()
  const UNSAFE_PROVIDER_KEYS = new Set(["__proto__", "constructor", "prototype"])

  type AuthReadCache = {
    readonly filepath: string
    readonly ino: bigint
    readonly size: bigint
    readonly mtimeNs: bigint
    readonly ctimeNs: bigint
    readonly entries: Record<string, Entry>
  }
  let cachedEntries: AuthReadCache | undefined

  function assertSafeProviderKey(key: string): void {
    if (!key || UNSAFE_PROVIDER_KEYS.has(key)) {
      throw new Error(`Invalid Auth provider key: ${JSON.stringify(key)}`)
    }
  }

  function observation(entry: Entry): Observation {
    return structuredClone(entry)
  }

  export async function get(providerID: string) {
    if (!providerID || UNSAFE_PROVIDER_KEYS.has(providerID)) return undefined
    const entries = await readEntries()
    return Object.hasOwn(entries, providerID) ? observation(entries[providerID]).info : undefined
  }

  async function readEntries(options?: { bypassCache?: boolean }): Promise<Record<string, Entry>> {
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
          return cachedEntries.entries
        }
      } catch (error) {
        if (isEnoent(error)) {
          cachedEntries = undefined
          return Object.create(null) as Record<string, Entry>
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
    const parsed = Object.entries(file.data).reduce(
      (acc, [key, value]) => {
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
        acc[key] = entry.data
        return acc
      },
      Object.create(null) as Record<string, Entry>,
    )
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
          entries: parsed,
        }
      } else {
        cachedEntries = undefined
      }
    }
    return parsed
  }

  async function writeEntries(entries: Record<string, Entry>): Promise<void> {
    cachedEntries = undefined
    try {
      await Filesystem.writeAtomic(authFilePath(), JSON.stringify(entries, null, 2), 0o600)
    } finally {
      cachedEntries = undefined
    }
  }

  /** Cache identity for projections across all providers, including removed credentials. */
  function generationFor(entries: Record<string, Entry>) {
    return {
      file: authFilePath(),
      generations: Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, entry.generation])),
    }
  }

  export async function generations() {
    return generationFor(await readEntries())
  }

  export async function snapshot() {
    const entries = await readEntries()
    return { generation: generationFor(entries), credentials: credentialsFor(entries) }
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

  async function setWithGeneration(key: string, info: Info, generation: string): Promise<void> {
    assertSafeProviderKey(key)
    await mutate(async () => {
      const entries = await readEntries({ bypassCache: true })
      entries[key] = Entry.parse({ generation, info })
      await writeEntries(entries)
    })
  }

  /**
   * Establish a durable generation before starting an external credential
   * exchange. Missing credentials become generation-bearing tombstones so an
   * absent -> value -> absent ABA cannot make a stale exchange look current.
   */
  export async function observe(key: string): Promise<Observation> {
    assertSafeProviderKey(key)
    return mutate(async () => {
      const entries = await readEntries({ bypassCache: true })
      let entry = Object.hasOwn(entries, key) ? entries[key] : undefined
      if (!entry) {
        entry = { generation: crypto.randomUUID() }
        entries[key] = entry
      }
      if (!entry.info) await writeEntries(entries)
      return observation(entry)
    })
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
    assertSafeProviderKey(key)
    return mutate(async () => {
      const entries = await readEntries({ bypassCache: true })
      const current = Object.hasOwn(entries, key) ? entries[key] : undefined
      if (current?.generation !== expectedGeneration) return false
      entries[key] = Entry.parse({ generation, info })
      await writeEntries(entries)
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
      const entries = await readEntries({ bypassCache: true })
      if (expectedGeneration !== undefined && entries[key]?.generation !== expectedGeneration) return false
      entries[key] = { generation: crypto.randomUUID() }
      await writeEntries(entries)
      return true
    })
  }
}
