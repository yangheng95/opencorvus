import * as materialization from "./skill-materialization"
import { withCatalogProjection } from "./publication-owner"
import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import z from "zod"
import path from "path"
import { isDeepStrictEqual } from "node:util"
import { Config } from "../config/config"
import { ConfigPaths } from "../config/paths"
import { Instance } from "../project/instance"
import { createInstanceState } from "../project/instance-state"
import { Global } from "@/global"
import { Context } from "@/util/context"
import { Filesystem } from "@/util/filesystem"
import { Flag } from "@/flag/flag"
import { Discovery } from "./discovery"
import { parseStrictExpirationTimestamp } from "./definition"
import { Glob } from "../util/glob"
import { builtinSkillSources } from "./builtin-payload"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { MissionSkillRoots } from "@/mission-skill/roots"
import { SkillReadDiagnostics } from "./read-diagnostics"
import { mapBounded } from "@/util/queue"
import {
  EXTERNAL_PROJECT_DIRS,
  claudeHome,
  codexHome,
  dshAgentsHome,
  dshHome,
  ecosystemForDirectoryName,
  globalExternalSkillScanTargets,
} from "./external"
import {
  loadSkillCatalog,
  type CatalogProjectScope,
  EXTERNAL_SKILL_PATTERN,
  OPENCORVUS_SKILL_PATTERN,
  SKILL_PATTERN,
} from "./skill-catalog-loader"

export namespace Skill {
  export const BundleFile = materialization.BundleFile
  export type BundleFile = materialization.BundleFile
  export const Bundle = materialization.Bundle
  export type Bundle = materialization.Bundle
  export const Info = materialization.Info
  export type Info = materialization.Info
  export const Summary = materialization.Summary
  export type Summary = materialization.Summary
  export const Definition = materialization.Definition
  export type Definition = materialization.Definition
  export const PackageDefinition = materialization.PackageDefinition
  export type PackageDefinition = materialization.PackageDefinition
  export const InvalidError = materialization.InvalidError
  export const parseDefinition = materialization.parseDefinition
  export const supportingFilePathSegments = materialization.supportingFilePathSegments
  export const builtinCacheKey = materialization.builtinCacheKey
  export const materializeBuiltinSource = materialization.materializeBuiltinSource

  export const Warning = z
    .object({
      kind: z.enum([
        "invalid_external_skill",
        "duplicate_external_skill",
        "external_skill_shadowed",
        "external_skill_scan_failed",
        "invalid_explicit_skill",
        "duplicate_explicit_skill",
        "explicit_skill_shadowed",
        "explicit_skill_scan_failed",
        "skill_source_failed",
      ]),
      path: z.string(),
      message: z.string(),
      skillName: z.string().optional(),
      locations: z.array(z.string()).optional(),
      authoritative: z.string().optional(),
      authoritativeScope: z.enum(["builtin", "canonical", "project"]).optional(),
      scanScope: z.enum(["project", "global", "remote"]).optional(),
      sourceKind: z.enum(["opencorvus", "configured", "configured_not_dir", "remote", "external"]).optional(),
      detail: z.string().optional(),
    })
    .strict()
  export type Warning = z.infer<typeof Warning>

  export function isMissionSkillLocation(location: string, projectDirectory = Instance.current()?.directory) {
    const target = path.resolve(location)
    const roots = [MissionSkillRoots.global()]
    if (projectDirectory) roots.push(path.join(projectDirectory, ".opencorvus", "mission-skills"))
    if (roots.some((root) => Filesystem.contains(path.resolve(root), target))) return true
    const normalized = target.replace(/\\/g, "/").toLowerCase()
    return normalized.includes("/.opencorvus/mission-skills/") || normalized.endsWith("/.opencorvus/mission-skills")
  }

  function builtinPath() {
    return path.join(Global.Path.cache, "builtin-skills")
  }

  function builtins() {
    return builtinSkillSources
  }

  function builtinSource(name: string) {
    return builtins().find((source) => source.name === name)
  }

  export function hasBuiltin(name: string) {
    return builtinSource(name) !== undefined
  }

  /** A shadowed or conflicting definition can change the next lookup, too. */
  export function catalogLifetime() {
    const now = Date.now()
    let expiresAt = Infinity
    return {
      expired(info: Pick<Info, "expires_at">) {
        if (info.expires_at === undefined) return false
        const deadline = parseStrictExpirationTimestamp(info.expires_at)
        if (Number.isNaN(deadline) || deadline <= now) return true
        expiresAt = Math.min(expiresAt, deadline)
        return false
      },
      get expiresAt() { return expiresAt },
    }
  }

  export function registerStrict(skills: Record<string, Info>, skill: Info) {
    const existing = Object.hasOwn(skills, skill.name) ? skills[skill.name] : undefined
    if (existing?.location === skill.location) return
    if (existing) {
      throw new InvalidError({
        path: skill.location,
        message: `Skill name ${JSON.stringify(skill.name)} is defined by both ${existing.location} and ${skill.location}.`,
      })
    }
    skills[skill.name] = skill
  }

  export async function materializeBuiltin(name: string) {
    const source = builtinSource(name)
    if (!source)
      throw new InvalidError({ path: `builtin:${name}`, message: `Unknown built-in Skill ${JSON.stringify(name)}.` })
    return materializeBuiltinSource({
      source,
      cacheRoot: builtinPath(),
      label: "builtin skill",
    })
  }

  export async function refreshBuiltin(name: string) {
    if (!builtinSource(name)) {
      throw new InvalidError({ path: `builtin:${name}`, message: `Unknown built-in Skill ${JSON.stringify(name)}.` })
    }
    return materializeBuiltin(name)
  }

  export async function materialize(info: Info) {
    if (info.builtin) return materializeBuiltin(info.name)
    if (!info.bundle) {
      const directory = path.dirname(info.location)
      if (Filesystem.contains(path.resolve(Discovery.dir()), path.resolve(directory))) {
        await Discovery.requirePublishedSnapshot(directory, { skill: info.name })
      }
      return info.location
    }
    return materialization.installBundle(info)
  }

  export function builtinRisk(name: string) {
    const source = builtinSource(name)
    if (!source)
      throw new InvalidError({ path: `builtin:${name}`, message: `Unknown built-in Skill ${JSON.stringify(name)}.` })
    const files = Object.keys(source.files)
    const under = (roots: readonly string[]) =>
      files.some((file) => roots.some((root) => file === root || file.startsWith(`${root}/`)))
    const hasScripts =
      under(["script", "scripts"]) ||
      files.some((file) =>
        [".bash", ".cjs", ".js", ".mjs", ".ps1", ".py", ".sh", ".ts"].includes(path.extname(file).toLowerCase()),
      )
    const hasAgents = under(["agent", "agents"])
    const hasReferences = under(["reference", "references"])
    const hasTemplates = under(["template", "templates", "asset", "assets"])
    return {
      level: hasScripts ? "high" : hasAgents || hasReferences ? "medium" : "low",
      has_scripts: hasScripts,
      has_agents: hasAgents,
      has_references: hasReferences,
      has_templates: hasTemplates,
    } as const
  }

  export function bundleRisk(bundle: Bundle) {
    const files = Object.keys(bundle.files)
    const under = (roots: readonly string[]) =>
      files.some((file) => roots.some((root) => file === root || file.startsWith(`${root}/`)))
    const hasScripts =
      under(["script", "scripts"]) ||
      files.some((file) =>
        [".bash", ".cjs", ".js", ".mjs", ".ps1", ".py", ".sh", ".ts"].includes(path.extname(file).toLowerCase()),
      )
    const hasAgents = under(["agent", "agents"])
    const hasReferences = under(["reference", "references"])
    const hasTemplates = under(["template", "templates", "asset", "assets"])
    return {
      level: hasScripts ? "high" : hasAgents || hasReferences ? "medium" : "low",
      has_scripts: hasScripts,
      has_agents: hasAgents,
      has_references: hasReferences,
      has_templates: hasTemplates,
    } as const
  }

  function catalogSources(config: Config.Info, discovery = ConfigPaths.discovery()) {
    const external = !Flag.OPENCORVUS_DISABLE_EXTERNAL_SKILLS
    const projectID = Instance.current()?.project?.id ?? null
    const genome = GenomeTreeCache.cacheIdentity(projectID)
    return {
      paths: config.skills?.paths?.map(value => Filesystem.expandHomePrefix(value, Global.Path.home)),
      urls: config.skills?.urls,
      discovery,
      genome,
      external,
      externalHomes: external
        ? {
            agents: dshAgentsHome(),
            claude: Flag.OPENCORVUS_DISABLE_CLAUDE_CODE_SKILLS ? undefined : claudeHome(),
            codex: codexHome(),
            dsh: dshHome(),
          }
        : undefined,
    }
  }

  async function loadCatalogState(config: ReturnType<typeof catalogSources>, projectScope?: CatalogProjectScope, removedDirectory?: string) {
    return loadSkillCatalog<Warning>(config, {
      lifetime: catalogLifetime(), registerStrict, isMissionSkillLocation, hasBuiltin, warning: Warning,
    }, projectScope, removedDirectory)
  }

  const MAX_FINGERPRINT_FILE_BYTES = 262_144n
  const FINGERPRINT_CONCURRENCY = 16

  function compareCodeUnits(left: string, right: string) {
    return left < right ? -1 : left > right ? 1 : 0
  }

  async function fingerprintSupportingTree(skillFile: string): Promise<string> {
    const dir = path.dirname(skillFile)
    const skillBasename = path.basename(skillFile)
    const hash = createHash("sha256")

    const visit = async (absolute: string, relative: string): Promise<void> => {
      const stat = await fs.lstat(absolute, { bigint: true })
      if (stat.isDirectory()) {
        hash.update(`d\0${relative}\0${stat.mode & 0o777n}\0`)
        const children = (await fs.readdir(absolute)).sort(compareCodeUnits)
        for (const child of children) {
          await visit(path.join(absolute, child), relative ? `${relative}/${child}` : child)
        }
        return
      }
      if (stat.isFile()) {
        hash.update(`f\0${relative}\0${stat.mode & 0o777n}\0${stat.size}\0${stat.mtimeNs}\0${stat.ctimeNs}\0`)
        if (stat.size <= MAX_FINGERPRINT_FILE_BYTES) {
          hash.update(await fs.readFile(absolute))
        }
        return
      }
      if (stat.isSymbolicLink()) {
        hash.update(`l\0${relative}\0${await fs.readlink(absolute)}\0`)
        return
      }
      hash.update(`o\0${relative}\0${stat.mode}\0`)
    }

    const topEntries = (await fs.readdir(dir)).sort(compareCodeUnits)
    for (const name of topEntries) {
      if (name === skillBasename) continue
      await visit(path.join(dir, name), name)
    }
    return hash.digest("hex")
  }

  async function localSkillFingerprint(
    config: ReturnType<typeof catalogSources>,
    projectScope?: CatalogProjectScope,
  ): Promise<string> {
    type ScanJob = { root: string; pattern: string; dot: boolean; label: string; external?: boolean }
    type FingerprintEntry = { key: string; target?: string; marker?: string; external?: boolean }

    const scanJobs: ScanJob[] = []
    const entries: FingerprintEntry[] = []

    const configDirectories = projectScope
      ? await ConfigPaths.directories(projectScope.directory, projectScope.worktree, config.discovery)
      : [Global.Path.config, ...(config.discovery.extra ? [config.discovery.extra] : [])]
    for (const dir of configDirectories) {
      scanJobs.push({ root: dir, pattern: OPENCORVUS_SKILL_PATTERN, dot: false, label: "opencorvus" })
    }

    const configuredChecks = await Promise.all(
      (config.paths ?? []).map(async (expanded) => {
        const resolved = path.isAbsolute(expanded)
          ? expanded
          : path.join(projectScope?.directory ?? Global.Path.config, expanded)
        return { resolved, isDir: await Filesystem.isDir(resolved) }
      }),
    )
    for (const { resolved, isDir } of configuredChecks) {
      if (isDir) {
        scanJobs.push({ root: resolved, pattern: SKILL_PATTERN, dot: true, label: "configured" })
      } else {
        entries.push({ key: `configured:not-dir:${Filesystem.normalizeForCompare(resolved)}`, marker: "not-dir" })
      }
    }

    if (config.external) {
      const [projectRoots, globalTargets] = await Promise.all([
        (async () => {
          if (!projectScope) return [] as Array<{ root: string; ecosystem: string }>
          const found: Array<{ root: string; ecosystem: string }> = []
          for await (const root of Filesystem.up({
            targets: [...EXTERNAL_PROJECT_DIRS],
            start: projectScope.directory,
            stop: projectScope.worktree,
          })) {
            const ecosystem = ecosystemForDirectoryName(path.basename(root)) ?? "agents"
            if (ecosystem === "claude" && !config.externalHomes?.claude) continue
            found.push({ root, ecosystem })
          }
          return found
        })(),
        globalExternalSkillScanTargets(
          process.env,
          Global.Path.home,
          config.externalHomes?.claude !== undefined,
        ),
      ])
      for (const { root, ecosystem } of projectRoots) {
        scanJobs.push({
          root,
          pattern: EXTERNAL_SKILL_PATTERN,
          dot: true,
          label: `ext-project:${ecosystem}`,
          external: true,
        })
      }
      const globalChecks = await Promise.all(
        globalTargets.map(async (target) => ({ target, isDir: await Filesystem.isDir(target.root) })),
      )
      for (const { target, isDir } of globalChecks) {
        if (isDir) {
          scanJobs.push({
            root: target.root,
            pattern: target.pattern,
            dot: true,
            label: `ext-global:${target.ecosystem}`,
            external: true,
          })
        }
      }
    }

    const scanResults = await mapBounded(scanJobs, FINGERPRINT_CONCURRENCY, async (job): Promise<FingerprintEntry[]> => {
      try {
        const matches = await Glob.scan(job.pattern, {
          cwd: job.root,
          absolute: true,
          include: "file",
          dot: job.dot,
          symlink: true,
        })
        return matches.map((match) => ({
          key: `${job.label}:${Filesystem.normalizeForCompare(match)}`,
          target: match,
          external: job.external,
        }))
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error
            ? String((error as { code?: unknown }).code ?? "error")
            : "error"
        return [{ key: `${job.label}:err:${Filesystem.normalizeForCompare(job.root)}`, marker: code }]
      }
    })

    const seenFiles = new Set<string>()
    for (const batch of scanResults) {
      for (const entry of batch) {
        if (entry.target) {
          if (seenFiles.has(entry.key)) continue
          seenFiles.add(entry.key)
        }
        entries.push(entry)
      }
    }

    entries.sort((a, b) => compareCodeUnits(a.key, b.key))
    const entryDigests = await mapBounded(entries, FINGERPRINT_CONCURRENCY, async (entry): Promise<string> => {
      const entryHash = createHash("sha256")
      entryHash.update(entry.key)
      entryHash.update("\0")
      if (entry.marker !== undefined) {
        entryHash.update("m:")
        entryHash.update(entry.marker)
        entryHash.update("\0")
        return entryHash.digest("hex")
      }
      const target = entry.target!
      try {
        const [real, stat, supporting] = await Promise.all([
          fs.realpath(target).catch(() => target),
          fs.stat(target, { bigint: true }),
          fingerprintSupportingTree(target),
        ])
        entryHash.update(`f:${Filesystem.normalizeForCompare(real)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:`)
        if (stat.size <= MAX_FINGERPRINT_FILE_BYTES) {
          entryHash.update(await fs.readFile(target))
        }
        entryHash.update(supporting)
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error
            ? String((error as { code?: unknown }).code ?? "error")
            : "error"
        entryHash.update(`e:${code}`)
      }
      entryHash.update("\0")
      return entryHash.digest("hex")
    })

    const hash = createHash("sha256")
    for (const digest of entryDigests) {
      hash.update(digest)
      hash.update("\0")
    }
    return hash.digest("hex")
  }

  // The instance initializer must load the same inputs that admitted this read.
  const catalogInput = Context.create<{
    revision: string
    sources: ReturnType<typeof catalogSources>
    localFingerprint: string
  }>("skill-catalog-input")

  export const state = createInstanceState(
    () =>
      SkillReadDiagnostics.initialize("skill", async () => {
        const { revision, sources, localFingerprint } = catalogInput.use()
        return {
          ...(await loadCatalogState(sources, { directory: Instance.directory, worktree: Instance.worktree })),
          sources,
          publicationRevision: revision,
          localFingerprint,
        }
      }),
    undefined,
    "skill",
  )

  export async function withCatalogState<T>(read: (catalog: Awaited<ReturnType<typeof state>>) => T) {
    return withCatalogProjection(async (revision) => {
      const { config, discovery } = await SkillReadDiagnostics.phase("skill.config", () => Config.state())
      const sources = catalogSources(config, discovery)
      const localFingerprint = await localSkillFingerprint(sources, {
        directory: Instance.directory,
        worktree: Instance.worktree,
      })
      const current = await state.peek(Instance.directory)
      if (current && (
        current.expiresAt <= Date.now() ||
        current.publicationRevision !== revision ||
        current.localFingerprint !== localFingerprint ||
        !isDeepStrictEqual(current.sources, sources)
      )) {
        await state.reset()
      }
      return catalogInput.provide({ revision, sources, localFingerprint }, async () =>
        read(await SkillReadDiagnostics.readState("skill", state)),
      )
    })
  }

  export async function get(name: string) {
    return withCatalogState((x) => x.skills[name])
  }

  export async function all() {
    return withCatalogState((x) => Object.values(x.skills))
  }

  /** Resolve a candidate with the same discovery rules, without publishing it
   * into the current runtime catalog or retaining another configuration state. */
  export async function snapshotForConfig(config: Config.Info, removedDirectory?: string) {
    return withCatalogProjection(() =>
      loadCatalogState(catalogSources(config), { directory: Instance.directory, worktree: Instance.worktree }, removedDirectory),
    )
  }

  let globalSummariesCache:
    | {
        publicationRevision: string
        sources: ReturnType<typeof catalogSources>
        localFingerprint: string
        expiresAt: number
        result: { skills: Summary[]; issues: Warning[] }
      }
    | undefined

  export async function globalSummaries(): Promise<{ skills: Summary[]; issues: Warning[] }> {
    return withCatalogProjection(async (revision) => {
      const sources = catalogSources(await SkillReadDiagnostics.phase("skill.config", () => Config.getGlobal()))
      const localFingerprint = await localSkillFingerprint(sources)
      if (
        globalSummariesCache &&
        globalSummariesCache.expiresAt > Date.now() &&
        globalSummariesCache.publicationRevision === revision &&
        globalSummariesCache.localFingerprint === localFingerprint &&
        isDeepStrictEqual(globalSummariesCache.sources, sources)
      ) {
        return {
          skills: globalSummariesCache.result.skills.map((skill) => ({ ...skill })),
          issues: globalSummariesCache.result.issues.map((issue) => ({ ...issue })),
        }
      }
      const snapshot = await loadCatalogState(sources)
      const result = {
        skills: Object.values(snapshot.skills)
          .sort((left, right) => left.name.localeCompare(right.name))
          .map((skill) =>
            Summary.parse({
              name: skill.name,
              description: skill.description,
            }),
          ),
        issues: snapshot.warnings,
      }
      const hasTransientRemoteFailure =
        Boolean(sources.urls?.length) &&
        snapshot.warnings.some((warning) => warning.kind === "skill_source_failed")
      globalSummariesCache = hasTransientRemoteFailure
        ? undefined
        : {
            publicationRevision: revision,
            sources,
            localFingerprint,
            expiresAt: snapshot.expiresAt,
            result,
          }
      return {
        skills: result.skills.map((skill) => ({ ...skill })),
        issues: result.issues.map((issue) => ({ ...issue })),
      }
    })
  }

  export async function warnings() {
    return withCatalogState((x) => x.warnings)
  }
}
