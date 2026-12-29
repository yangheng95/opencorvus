import { withSharedJsonFactLock } from "@/util/process-lock"
import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import { Global } from "../global"
import { ConfigPaths } from "./paths"
import { Filesystem } from "@/util/filesystem"
import {
  parseConfigData,
  migrateCanonicalConfigText,
  parseStoredLayer,
  canonicalBuiltinText,
  parseSourceLayer,
  patchJsonc,
} from "./parse"
import { configEffects } from "@/application/execution"
import { modelOnlyVariantClearCandidates } from "./model-references"
import { assertNoRedactedSecretsInPatch, log, LiteralPatchProjectionError } from "./core"
import { ConfigCandidateValidationError } from "./candidate-error"
import { type Source, Info, InvalidError, ReadError, CONFIG_SCHEMA_URL } from "./schema"

// Serializes read-modify-write of each config file. Two concurrent
// PATCH /config requests (e.g. user picks build=A then integrity=B in the
// overlay panel before the first save returns) would otherwise both
// readText() against the same "before" snapshot and the second write would
// clobber the first agent's override. Keyed by absolute filepath so the
// project file and the global file get independent locks.
const writeConfigLocks = new Map<string, Promise<unknown>>()

type ConfigFileOwner = { key: string; active: boolean; parent?: ConfigFileOwner }

export const configFileOwner = new AsyncLocalStorage<ConfigFileOwner | undefined>()

export async function ensureCanonicalConfigMigration(filepath: string) {
  const key = Filesystem.normalizeForCompare(filepath)
  for (let owner = configFileOwner.getStore(); owner; owner = owner.parent) {
    if (owner.active && owner.key === key) return
  }
  await withConfigFileLock(filepath, async () => undefined, "expanded")
}

function configFileMode(filepath: string, explicitMode?: number): number | undefined {
  if (explicitMode !== undefined) return explicitMode
  return Filesystem.contains(Global.Path.config, filepath) ? 0o600 : undefined
}

/** Every writer of a config file takes the same cross-process lock. */
function withConfigFileLock<T>(
  filepath: string,
  run: () => Promise<T>,
  sourceSyntax: "literal" | "expanded" = "literal",
  explicitMode?: number,
): Promise<T> {
  filepath = Filesystem.resolve(filepath)
  const mode = configFileMode(filepath, explicitMode)
  return withSharedJsonFactLock({
    locks: writeConfigLocks,
    filepath,
    // Exactly what `loadFile` synthesizes for a missing file.
    empty: "{}",
    mode,
    run: async () => {
      const owner: ConfigFileOwner = {
        key: Filesystem.normalizeForCompare(filepath),
        active: true,
        parent: configFileOwner.getStore(),
      }
      return configFileOwner.run(owner, async () => {
        try {
          // Normalize this target before a commit hook can read any source.
          // Migration owns only these bytes; it never enters a Config/cache
          // owner or acquires another file lock.
          const current = await Filesystem.readText(filepath)
          if (current.trim()) {
            // Explicit writers diagnose their authored JSONC before any
            // substitution. Reader-triggered migration has the reader's
            // expanded syntax contract, including unquoted env values.
            if (sourceSyntax === "literal") parseConfigData(current, filepath)
            const migrated = await migrateCanonicalConfigText(current, filepath)
            if (migrated.changed) {
              await Filesystem.writeAtomic(filepath, migrated.text, mode)
              log.info("stored configuration migrated", { source: filepath })
            }
          }
          return await run()
        } finally {
          owner.active = false
        }
      })
    },
  })
}

export async function writeConfigFile<T>(
  filepath: string,
  config: unknown | ((existing: Source) => unknown | Promise<unknown>),
  hooks: {
    literalField?: "mcp"
    mode?: number
    resolve(source: Source): Promise<Info>
    scope: "project" | "global"
    commit(merged: Source, persist: () => Promise<void>, explicitVariant: boolean, existing: Source): Promise<T>
  },
) {
  const mode = configFileMode(Filesystem.resolve(filepath), hooks.mode)
  // The read has to happen inside the cross-process lock. Two backends over
  // one data root would otherwise read the same "before" snapshot, patch
  // different keys, and let the later atomic replacement discard the
  // earlier override — the same lost update the in-process queue already
  // prevents between two requests to this process.
  return withConfigFileLock(filepath, async () => {
    const before = await Filesystem.readText(filepath).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return "{}"
      throw new ReadError({ path: filepath, message: err.message }, { cause: err })
    })

    const authored = parseConfigData(before, filepath) as Source
    const existing = parseStoredLayer(authored, filepath, await hooks.resolve(authored))
    // A null patch must clear the migrated switch, including on the first edit.
    const canonical = canonicalBuiltinText(before, authored, existing)
    const appliedPatch = typeof config === "function" ? await config(existing) : config
    assertNoRedactedSecretsInPatch(appliedPatch)
    const literalField = hooks.literalField
    // A registration supplies a complete definition. Ordinary config patches still merge nested fields.
    const expectedLiteral =
      literalField === undefined
        ? undefined
        : {
            ...((await ConfigPaths.parseText(canonical, filepath)) as Source)[literalField],
            ...JSON.parse(JSON.stringify((appliedPatch as Source)[literalField])),
          }
    const prepare = async (text: string) => {
      // The projected source drives both the text migration and runtime settlement.
      // Schema errors produced after applying the caller's patch belong to the
      // incoming candidate (HTTP 400), whereas errors while loading the prior
      // stored file remain Config.InvalidError (HTTP 409).
      try {
        const candidate = await migrateCanonicalConfigText(text, filepath).catch((cause) => {
          if (literalField !== undefined) throw new LiteralPatchProjectionError({ cause })
          throw cause
        })
        const source = candidate.source as Source
        const merged = parseSourceLayer(source, filepath, await hooks.resolve(source))
        const updated = canonicalBuiltinText(candidate.text, source, merged)
        if (
          literalField !== undefined &&
          (updated !== candidate.text || !isDeepStrictEqual(source[literalField], expectedLiteral))
        ) {
          throw new LiteralPatchProjectionError()
        }
        return { text: updated, merged }
      } catch (error) {
        if (InvalidError.isInstance(error) && error.data.path === filepath) {
          const issues = error.data.issues ?? []
          const detail =
            issues.length > 0
              ? issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ")
              : error.data.message?.trim() || "invalid configuration"
          const root = hooks.scope === "global" ? "global config" : "config"
          throw new ConfigCandidateValidationError({
            message: `${root}: ${detail}`,
          })
        }
        throw error
      }
    }

    let candidate = await prepare(patchJsonc(canonical, appliedPatch, [], literalField))
    const selection = appliedPatch as Source
    // Delete only incompatible saved variants authored in this file at paths
    // whose model changed without an explicit variant, under the same write lock.
    const implicitVariantPaths = modelOnlyVariantClearCandidates(appliedPatch, existing)
    if (implicitVariantPaths.length > 0) {
      const effective = await hooks.resolve(candidate.merged)
      const unsupported: string[][] = []
      await configEffects
        .get()
        .validateModels(
          effective,
          "config",
          hooks.scope,
          new Set(implicitVariantPaths.map((p) => p.join("."))),
          unsupported,
        )
      for (const variantPath of unsupported) {
        candidate = await prepare(patchJsonc(candidate.text, null, variantPath))
      }
    }
    if (Object.keys(candidate.merged).length > 0 && !candidate.merged.$schema) {
      candidate = await prepare(patchJsonc(candidate.text, CONFIG_SCHEMA_URL, ["$schema"]))
    }
    const { text: updated, merged } = candidate
    return hooks.commit(merged, () => Filesystem.writeAtomic(filepath, updated, mode), typeof selection.variant === "string", existing)
  }, "literal", mode)
}
