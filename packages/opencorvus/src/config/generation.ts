import { Flag } from "../flag/flag"
import { createHash } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { Filesystem } from "@/util/filesystem"
import { Glob } from "@/util/glob"
import { Lock } from "@/util/lock"
import { readFile, type ConfigLoadOptions } from "./schema"
import { migrateCanonicalConfigText, loadParsed } from "./parse"
import { ensureCanonicalConfigMigration } from "./file"

export type SourceRevision = Readonly<{
  origin: string | { source: "OPENCORVUS_CONFIG_CONTENT"; dir: string }
  digest: string
  expandedDigest?: string
}>

export type ResourceDirectoryRevision = Readonly<{
  dir: string
  pattern: string
  digest: string
}>

type SourceSnapshot = Readonly<{
  revision: SourceRevision
  text?: string
}>

const MISSING_SOURCE_DIGEST = createHash("sha256").update("opencorvus.config-source.missing.v1\0").digest("hex")

const GLOBAL_PROJECT_GENERATION_LOCK = "config-global-project-generation"

type ConfigGenerationToken = {
  active: boolean
  pending: Set<Promise<unknown>>
}

export const configGenerationOwner = new AsyncLocalStorage<ConfigGenerationToken | undefined>()

const readOnlyConfigValidationContext = new AsyncLocalStorage<boolean>()

export function runInReadOnlyConfigValidation<T>(fn: () => Promise<T>): Promise<T> {
  return readOnlyConfigValidationContext.run(true, fn)
}

export function isReadOnlyConfigValidation(): boolean {
  return readOnlyConfigValidationContext.getStore() === true
}

export class ConfigGenerationReentrantMutationError extends Error {
  constructor() {
    super("A Config mutation cannot start inside another Config generation settlement")
    this.name = "ConfigGenerationReentrantMutationError"
  }
}

async function runWithinConfigGeneration<T>(token: ConfigGenerationToken, fn: () => Promise<T>): Promise<T> {
  const operation = Promise.resolve().then(fn)
  token.pending.add(operation)
  try {
    return await operation
  } finally {
    token.pending.delete(operation)
  }
}

/** Admit configuration-dependent initialization before publishing its shared promise. */
export async function withConfigGenerationRead<T>(fn: () => Promise<T>): Promise<T> {
  const token = configGenerationOwner.getStore()
  if (token?.active) return runWithinConfigGeneration(token, fn)
  await using _owner = await Lock.read(GLOBAL_PROJECT_GENERATION_LOCK)
  const owned: ConfigGenerationToken = { active: true, pending: new Set() }
  try {
    return await configGenerationOwner.run(owned, fn)
  } finally {
    while (owned.pending.size > 0) await Promise.allSettled([...owned.pending])
    owned.active = false
  }
}

export async function withConfigGenerationWrite<T>(fn: () => Promise<T>): Promise<T> {
  const inherited = configGenerationOwner.getStore()
  if (inherited?.active) throw new ConfigGenerationReentrantMutationError()
  await using _owner = await Lock.write(GLOBAL_PROJECT_GENERATION_LOCK)
  const token: ConfigGenerationToken = { active: true, pending: new Set() }
  try {
    return await configGenerationOwner.run(token, fn)
  } finally {
    while (token.pending.size > 0) await Promise.allSettled([...token.pending])
    token.active = false
  }
}

function sourceDigest(text: string | undefined): string {
  if (text === undefined) return MISSING_SOURCE_DIGEST
  return createHash("sha256").update("opencorvus.config-source.bytes.v1\0").update(text).digest("hex")
}

export async function readSourceSnapshot(input: SourceRevision["origin"]): Promise<SourceSnapshot> {
  const origin = typeof input === "string" ? Filesystem.resolve(input) : input
  const text = typeof origin === "string" ? await readFile(origin) : Flag[origin.source]
  return { revision: { origin, digest: sourceDigest(text) }, text }
}

export async function loadSourceSnapshot({ text, revision }: SourceSnapshot, options?: ConfigLoadOptions) {
  const { origin } = revision
  if (!text || (typeof origin === "string" && !text.trim())) return { config: {}, revision }
  const { expanded, source, changed } = await migrateCanonicalConfigText(text, origin)
  const config = loadParsed(source, origin, options)
  if (changed && typeof origin === "string" && options?.persistMigrations !== false) {
    await ensureCanonicalConfigMigration(origin)
  }
  return {
    config,
    revision: expanded.referenced ? { ...revision, expandedDigest: sourceDigest(expanded.text) } : revision,
  }
}

export async function sourceRevisionsAreCurrent(revisions: readonly SourceRevision[]): Promise<boolean> {
  const current = await Promise.all(
    revisions.map(async (expected) => {
      const { text, revision } = await readSourceSnapshot(expected.origin)
      if (revision.digest !== expected.digest) return false
      if (expected.expandedDigest === undefined) return true
      if (text === undefined) return false
      const { expanded } = await migrateCanonicalConfigText(text, expected.origin)
      return sourceDigest(expanded.text) === expected.expandedDigest
    }),
  )
  return current.every(Boolean)
}

export async function readResourceDirectoryRevision(
  dir: string,
  pattern: string,
): Promise<ResourceDirectoryRevision> {
  const resolvedDir = Filesystem.resolve(dir)
  const scanned = (
    await Glob.scan(pattern, {
      cwd: resolvedDir,
      absolute: true,
      dot: true,
      symlink: true,
    })
  ).toSorted((left, right) => left.localeCompare(right))
  const hash = createHash("sha256")
    .update("opencorvus.config-resource-dir.v1\0")
    .update(resolvedDir)
    .update("\0")
    .update(pattern)
    .update("\0")
  for (const item of scanned) {
    const text = await readFile(item)
    hash
      .update(Filesystem.resolve(item))
      .update("\0")
      .update(sourceDigest(text))
      .update("\0")
  }
  return {
    dir: resolvedDir,
    pattern,
    digest: hash.digest("hex"),
  }
}

export async function resourceRevisionsAreCurrent(
  revisions: readonly ResourceDirectoryRevision[],
): Promise<boolean> {
  const current = await Promise.all(
    revisions.map(async (expected) => {
      const latest = await readResourceDirectoryRevision(expected.dir, expected.pattern)
      return latest.digest === expected.digest
    }),
  )
  return current.every(Boolean)
}
