import { withCatalogProjection } from "./publication-owner"
import z from "zod"
import path from "path"
import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { rename, rm } from "node:fs/promises"
import { Config } from "../config/config"
import { ConfigPaths } from "../config/paths"
import { Instance } from "../project/instance"
import { createInstanceState } from "../project/instance-state"
import { NamedError } from "@opencorvus-ai/util/error"
import { ConfigMarkdown } from "../config/markdown"
import { Log } from "../util/log"
import { Global } from "@/global"
import { Context } from "@/util/context"
import { Filesystem } from "@/util/filesystem"
import { Flag } from "@/flag/flag"
import { Discovery } from "./discovery"
import { Glob } from "../util/glob"
import {DefinitionFields,Definition as SkillDefinition,PackageDefinition as SkillPackageDefinition} from "./definition"
import { SkillNameSchema } from "./name"
import { builtinSkillSources } from "./builtin-payload"
import type { BuiltinSkillFile } from "./builtin-source"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { MissionSkillRoots } from "@/mission-skill/roots"
import { SkillReadDiagnostics } from "./read-diagnostics"
import {
  EXTERNAL_PROJECT_DIRS,
  ExternalSkillEcosystem,
  claudeHome,
  codexHome,
  deduplicateExternalScopeCandidates,
  externalSkillCandidate,
  sameExternalSkillOrigin,
  type ResolvedExternalSkillEntry,
  dshAgentsHome,
  dshHome,
  ecosystemForDirectoryName,
  globalExternalSkillScanTargets,
  parseExternalSkillFile,
  type ExternalSkillCandidate,
} from "./external"

export namespace Skill {
  const log = Log.create({ service: "skill" })
  const builtinMaterializations = new Map<string, Promise<string>>()
  const bundleMaterializations = new Map<string, Promise<string>>()
  export const BundleFile = z.union([
    z.string(),
    z
      .object({
        encoding: z.enum(["utf8", "base64"]),
        content: z.string(),
      })
      .strict(),
  ])
  export type BundleFile = z.infer<typeof BundleFile>
  export const Bundle = z
    .object({
      key: z.string().regex(/^[a-f0-9]{64}$/),
      skill: z.string(),
      files: z.record(z.string(), BundleFile),
    })
    .strict()
  export type Bundle = z.infer<typeof Bundle>
  export const Info = DefinitionFields.extend({
    builtin: z.boolean().optional().default(false),
    external_ecosystem: ExternalSkillEcosystem.optional(),
    merged_locations: z.array(z.string()).optional(),
    location: z.string(),
    content: z.string(),
    bundle: Bundle.optional(),
  })
  export type Info = z.infer<typeof Info>
  export const Summary = Info.pick({
    name: true,
    description: true,
  }).strict()
  export type Summary = z.infer<typeof Summary>

  export const Definition=SkillDefinition
  export type Definition=z.infer<typeof Definition>
  export const PackageDefinition=SkillPackageDefinition
  export type PackageDefinition=z.infer<typeof PackageDefinition>

  export const InvalidError = NamedError.create(
    "SkillInvalidError",
    z.object({
      path: z.string(),
      message: z.string().optional(),
      issues: z.custom<z.core.$ZodIssue[]>().optional(),
    }),
  )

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

  export function parseDefinition(data: unknown, source: string): Definition {
    const parsed = Definition.safeParse(data)
    if (parsed.success) return parsed.data
    throw new InvalidError(
      {
        path: source,
        message: parsed.error.message,
        issues: parsed.error.issues,
      },
      { cause: parsed.error },
    )
  }

  const EXTERNAL_SKILL_PATTERN = "skills/**/SKILL.md"
  const OPENCORVUS_SKILL_PATTERN = "{skill,skills}/**/SKILL.md"
  const SKILL_PATTERN = "**/SKILL.md"
  export function isMissionSkillLocation(location: string, projectDirectory = Instance.current()?.directory) {
    const target = path.resolve(location)
    const roots = [MissionSkillRoots.global()]
    if (projectDirectory) roots.push(path.join(projectDirectory, ".opencorvus", "mission-skills"))
    return roots.some((root) => Filesystem.contains(path.resolve(root), target))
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
        const deadline = Date.parse(info.expires_at)
        if (deadline <= now) return true
        expiresAt = Math.min(expiresAt, deadline)
        return false
      },
      get expiresAt() { return expiresAt },
    }
  }

  export function registerStrict(skills: Record<string, Info>, skill: Info) {
    const existing = skills[skill.name]
    if (existing?.location === skill.location) return
    if (existing) {
      throw new InvalidError({
        path: skill.location,
        message: `Skill name ${JSON.stringify(skill.name)} is defined by both ${existing.location} and ${skill.location}.`,
      })
    }
    skills[skill.name] = skill
  }

  function decodeBundleFile(file: BundleFile | BuiltinSkillFile) {
    if (typeof file === "string") return file
    if (file.encoding === "base64") return Buffer.from(file.content, "base64")
    return file.content
  }

  export function supportingFilePathSegments(value: string) {
    const segments = value.split("/")
    if (
      !value ||
      value !== value.trim() ||
      value.includes("\\") ||
      value.includes(":") ||
      path.isAbsolute(value) ||
      path.win32.isAbsolute(value) ||
      segments.some((segment) => !segment || segment === "." || segment === "..")
    ) {
      throw new InvalidError({ path: value, message: `Unsafe Skill supporting-file path ${JSON.stringify(value)}.` })
    }
    if (value.toLowerCase() === "skill.md") {
      throw new InvalidError({ path: value, message: "Bundled supporting files cannot replace SKILL.md." })
    }
    return segments
  }

  function validateBundleFiles(files: Readonly<Record<string, BundleFile>>) {
    const fileKeys = new Set<string>()
    const directoryKeys = new Set<string>()
    for (const relativePath of Object.keys(files).sort()) {
      const segments = supportingFilePathSegments(relativePath)
      const fileKey = relativePath.toLowerCase()
      if (fileKeys.has(fileKey)) {
        throw new InvalidError({ path: relativePath, message: "Duplicate bundled Skill path after normalization." })
      }
      if (directoryKeys.has(fileKey)) {
        throw new InvalidError({ path: relativePath, message: "Bundled Skill file collides with a directory." })
      }
      for (let index = 1; index < segments.length; index++) {
        const directoryKey = segments.slice(0, index).join("/").toLowerCase()
        if (fileKeys.has(directoryKey)) {
          throw new InvalidError({ path: relativePath, message: "Bundled Skill directory collides with a file." })
        }
        directoryKeys.add(directoryKey)
      }
      fileKeys.add(fileKey)
    }
  }

  /** SHA-256 means Secure Hash Algorithm with a 256-bit digest. The digest is storage-only; Skill identity remains frontmatter-owned. */
  export function builtinCacheKey(name: string) {
    return createHash("sha256").update(SkillNameSchema.parse(name), "utf8").digest("hex")
  }

  export async function materializeBuiltinSource(input: {
    source: {
      name: string
      skill: string
      files: Readonly<Record<string, BuiltinSkillFile>>
    }
    cacheRoot: string
    label: string
  }) {
    const { source } = input
    const dir = path.join(input.cacheRoot, builtinCacheKey(source.name))
    const skillPath = path.join(dir, "SKILL.md")
    const parsedSource = ConfigMarkdown.parseText(source.skill, `${input.label} ${source.name}`)
    const definition = parseDefinition(parsedSource.data, `${input.label} ${source.name}`)
    if (definition.name !== source.name) {
      throw new InvalidError({
        path: `${input.label} ${source.name}`,
        message: `Built-in Skill descriptor identity ${JSON.stringify(source.name)} does not match frontmatter name ${JSON.stringify(definition.name)}.`,
      })
    }
    await rm(dir, { recursive: true, force: true })
    const next = ConfigMarkdown.stringify(parsedSource.content, parsedSource.data)
    await Filesystem.write(skillPath, next)
    await Promise.all(
      Object.entries(source.files).map(([file, content]) => {
        const target = path.join(dir, ...supportingFilePathSegments(file))
        if (!Filesystem.contains(dir, target)) {
          throw new InvalidError({ path: file, message: "Built-in Skill path escapes materialization root." })
        }
        return Filesystem.write(target, decodeBundleFile(content))
      }),
    )
    return skillPath
  }

  async function bundleMaterializedComplete(dir: string, bundle: NonNullable<Info["bundle"]>): Promise<boolean> {
    if (!(await Filesystem.exists(path.join(dir, "SKILL.md")))) return false
    for (const relativePath of Object.keys(bundle.files)) {
      const target = path.join(dir, ...supportingFilePathSegments(relativePath))
      if (!Filesystem.contains(dir, target) || !(await Filesystem.exists(target))) return false
    }
    return true
  }

  async function installBundle(info: Pick<Info, "name" | "bundle">) {
    const bundle = info.bundle
    if (!bundle) throw new InvalidError({ path: info.name, message: "Skill has no bundled directory snapshot." })
    validateBundleFiles(bundle.files)
    const parsed = ConfigMarkdown.parseText(bundle.skill, `bundled skill ${info.name}`)
    const definition = parseDefinition(parsed.data, `bundled skill ${info.name}`)
    if (definition.name !== info.name) {
      throw new InvalidError({
        path: `bundled skill ${info.name}`,
        message: `Bundled Skill identity ${JSON.stringify(definition.name)} does not match projected name ${JSON.stringify(info.name)}.`,
      })
    }
    const dir = path.join(Global.Path.cache, "projected-skills", bundle.key)
    const targetSkillPath = path.join(dir, "SKILL.md")
    if (await bundleMaterializedComplete(dir, bundle)) {
      return targetSkillPath
    }
    if (await Filesystem.exists(dir)) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
    const stagingDir = path.join(
      Global.Path.cache,
      "projected-skills",
      `.tmp-${bundle.key.slice(0, 12)}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    )
    try {
      await Filesystem.write(path.join(stagingDir, "SKILL.md"), bundle.skill)
      for (const [relativePath, content] of Object.entries(bundle.files)) {
        const target = path.join(stagingDir, ...supportingFilePathSegments(relativePath))
        if (!Filesystem.contains(stagingDir, target)) {
          throw new InvalidError({ path: relativePath, message: "Bundled Skill path escapes materialization root." })
        }
        await Filesystem.write(target, decodeBundleFile(content))
      }
      try {
        await rename(stagingDir, dir)
      } catch (renameError) {
        if (!(await bundleMaterializedComplete(dir, bundle))) {
          throw renameError
        }
      }
      return targetSkillPath
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  export async function materializeBuiltin(name: string) {
    const source = builtinSource(name)
    if (!source)
      throw new InvalidError({ path: `builtin:${name}`, message: `Unknown built-in Skill ${JSON.stringify(name)}.` })
    const current = builtinMaterializations.get(source.name)
    if (current) return current
    const materialized = materializeBuiltinSource({
      source,
      cacheRoot: builtinPath(),
      label: "builtin skill",
    })
    builtinMaterializations.set(source.name, materialized)
    try {
      return await materialized
    } catch (error) {
      if (builtinMaterializations.get(source.name) === materialized) builtinMaterializations.delete(source.name)
      throw error
    }
  }

  export async function refreshBuiltin(name: string) {
    if (!builtinSource(name)) {
      throw new InvalidError({ path: `builtin:${name}`, message: `Unknown built-in Skill ${JSON.stringify(name)}.` })
    }
    builtinMaterializations.delete(name)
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
    const current = bundleMaterializations.get(info.bundle.key)
    if (current) {
      const existing = await current
      if (await bundleMaterializedComplete(path.dirname(existing), info.bundle)) return existing
      if (bundleMaterializations.get(info.bundle.key) === current) bundleMaterializations.delete(info.bundle.key)
    }
    const materialized = installBundle(info)
    bundleMaterializations.set(info.bundle.key, materialized)
    try {
      return await materialized
    } catch (error) {
      if (bundleMaterializations.get(info.bundle.key) === materialized) bundleMaterializations.delete(info.bundle.key)
      throw error
    }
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

  interface CatalogProjectScope {
    directory: string
    worktree: string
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

  async function loadCatalogState(config: ReturnType<typeof catalogSources>, projectScope?: CatalogProjectScope) {
    const lifetime = catalogLifetime()
    const skills: Record<string, Info> = {}
    const dirs = new Set<string>()
    const warnings: Warning[] = []
    const explicitLocations = new Map<string, string>()
    const quarantinedExplicitLocations = new Map<string, string[]>()

    const warn = (warning: Warning) => {
      const parsed = Warning.parse(warning)
      warnings.push(parsed)
      log.warn("ignored automatically discovered Skill", parsed)
    }

    // Register immutable descriptor content without filesystem work. Supporting files materialize only on exact load.
    SkillReadDiagnostics.phase("skill.builtins", () => {
      for (const raw of builtins()) {
        const md = ConfigMarkdown.parseText(raw.skill, `builtin skill ${raw.name}`)
        const parsed = parseDefinition(md.data, "builtin skill")
        if (parsed.name !== raw.name) {
          throw new InvalidError({
            path: `builtin:${raw.name}`,
            message: `Built-in Skill descriptor identity ${JSON.stringify(raw.name)} does not match frontmatter name ${JSON.stringify(parsed.name)}.`,
          })
        }
        if (lifetime.expired(parsed)) continue
        registerStrict(skills, {
          name: parsed.name,
          description: parsed.description,
          aliases: [...parsed.aliases],
          license: parsed.license,
          compatibility: parsed.compatibility,
          metadata: parsed.metadata,
          platforms: parsed.platforms,
          builtin: true,
          location: `builtin:${parsed.name}`,
          content: md.content,
          auto_detect: parsed.auto_detect,
          priority: parsed.priority,
          required_tools: parsed.required_tools,
          expires_at: parsed.expires_at,
        })
      }
    })
    SkillReadDiagnostics.phase("skill.genome", () => {
      const projectID = Instance.current()?.project?.id ?? null
      for (const item of EffectiveGenome.resolveSkills({ projectID })) {
        try {
          const location = `genome:${item.source}:${item.name}`
          const md = ConfigMarkdown.parseText(item.skillMarkdown, location)
          const parsed = parseDefinition(md.data, location)
          if (parsed.name !== item.name || lifetime.expired(parsed)) continue
          skills[parsed.name] = {
            name: parsed.name,
            description: parsed.description,
            aliases: [...parsed.aliases],
            license: parsed.license,
            compatibility: parsed.compatibility,
            metadata: parsed.metadata,
            platforms: parsed.platforms,
            builtin: false,
            location,
            content: md.content,
            bundle: {
              key: item.bundleKey,
              skill: item.skillMarkdown,
              files: { ...item.supportingFiles },
            },
            auto_detect: parsed.auto_detect,
            priority: parsed.priority,
            required_tools: parsed.required_tools,
            expires_at: parsed.expires_at,
          }
        } catch (err) {
          log.warn("skipping invalid genome skill entry", {
            name: item.name,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    })
    const readSkill = async (match: string): Promise<Info | undefined> => {
      if (isMissionSkillLocation(match, projectScope?.directory)) return
      const md = await SkillReadDiagnostics.aggregate("skill.parse", () => ConfigMarkdown.parse(match))
      const parsed = parseDefinition(md.data, match)
      if (lifetime.expired(parsed)) return

      return {
        name: parsed.name,
        description: parsed.description,
        aliases: [...parsed.aliases],
        license: parsed.license,
        compatibility: parsed.compatibility,
        metadata: parsed.metadata,
        platforms: parsed.platforms,
        builtin: false,
        location: match,
        content: md.content,
        auto_detect: parsed.auto_detect,
        priority: parsed.priority,
        required_tools: parsed.required_tools,
        expires_at: parsed.expires_at,
      }
    }

    const scanScopeFor = (location: string) =>
      projectScope && Filesystem.contains(projectScope.worktree, location) ? "project" as const : "global" as const
    const addSkill = async (match: string, sourceKind: "opencorvus" | "configured" | "remote") => {
      const scanScope = sourceKind === "remote" ? "remote" : scanScopeFor(match)
      let skill: Info | undefined
      try {
        skill = await readSkill(match)
      } catch (error) {
        const invalidPath = InvalidError.isInstance(error) ? error.data.path : match
        const detail =
          InvalidError.isInstance(error) && error.data.message
            ? error.data.message
            : error instanceof Error
              ? error.message
              : String(error)
        warn({
          kind: "invalid_explicit_skill",
          sourceKind, scanScope,
          path: invalidPath,
          message: `Explicit Skill at ${invalidPath} was ignored: ${detail}`,
          detail,
        })
        return
      }
      if (!skill) return
      const duplicateLocations = quarantinedExplicitLocations.get(skill.name)
      if (duplicateLocations) {
        duplicateLocations.push(skill.location)
        warn({
          kind: "duplicate_explicit_skill",
          sourceKind, scanScope, detail: "Duplicate explicit skill identity",
          path: skill.location,
          message: `Explicit Skill name ${JSON.stringify(skill.name)} is duplicated by ${duplicateLocations.join(" and ")}. Every explicit definition was ignored.`,
          skillName: skill.name,
          locations: [...duplicateLocations],
        })
        return
      }
      const existing = skills[skill.name]
      if (existing?.builtin || (existing?.location.startsWith("genome:") && Boolean(builtinSource(skill.name)))) {
        warn({
          kind: "explicit_skill_shadowed",
          sourceKind, scanScope,
          path: skill.location,
          message: `Explicit Skill ${JSON.stringify(skill.name)} at ${skill.location} was ignored because built-in Skill ${existing.location} is authoritative.`,
          skillName: skill.name,
          authoritative: existing.location,
          authoritativeScope: "builtin",
        })
        return
      }
      if (existing?.location.startsWith("genome:")) {
        delete skills[skill.name]
      }
      const previousLocation = explicitLocations.get(skill.name)
      if (previousLocation && previousLocation !== skill.location) {
        delete skills[skill.name]
        explicitLocations.delete(skill.name)
        const locations = [previousLocation, skill.location]
        quarantinedExplicitLocations.set(skill.name, locations)
        warn({
          kind: "duplicate_explicit_skill",
          sourceKind, scanScope, detail: "Duplicate explicit skill identity",
          path: skill.location,
          message: `Explicit Skill name ${JSON.stringify(skill.name)} is duplicated by ${locations.join(" and ")}. Every explicit definition was ignored.`,
          skillName: skill.name,
          locations: [...locations],
        })
        return
      }
      registerStrict(skills, skill)
      explicitLocations.set(skill.name, skill.location)
    }

    const readExternalCandidate = async (
      match: string,
      scanScope: "project" | "global",
      ecosystem: ExternalSkillEcosystem,
    ): Promise<ExternalSkillCandidate | undefined> => {
      if (isMissionSkillLocation(match, projectScope?.directory)) return undefined
      try {
        const parsed = await SkillReadDiagnostics.aggregate("skill.parse", () => parseExternalSkillFile(match))
        if (lifetime.expired(parsed)) return undefined
        return externalSkillCandidate(match, ecosystem, parsed)
      } catch (error) {
        const invalidPath = Skill.InvalidError.isInstance(error) ? error.data.path : match
        const detail =
          Skill.InvalidError.isInstance(error) && error.data.message
            ? error.data.message
            : error instanceof Error
              ? error.message
              : String(error)
        warn({
          kind: "invalid_external_skill",
          sourceKind: "external", scanScope, locations: [match],
          path: invalidPath,
          message: `Automatically discovered Skill at ${invalidPath} was ignored: ${detail}`,
          detail,
        })
        return undefined
      }
    }

    const collectExternalRootCandidates = async (
      root: string,
      pattern: string,
      ecosystem: ExternalSkillEcosystem,
      scope: "global" | "project",
      out: ExternalSkillCandidate[],
    ) => {
      let matches: string[]
      try {
        matches = await Glob.scan(pattern, {
          cwd: root,
          absolute: true,
          include: "file",
          dot: true,
          symlink: true,
        })
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        warn({
          kind: "external_skill_scan_failed",
          path: root,
          message: `Automatic ${scope} Skill discovery at ${root} was ignored: ${detail}`,
          scanScope: scope, sourceKind: "external", locations: [root],
          detail,
        })
        return
      }
      for (const match of matches.sort()) {
        const candidate = await readExternalCandidate(match, scope, ecosystem)
        if (candidate) out.push(candidate)
      }
    }

    // Scan .opencorvus/skill/ directories
    const configDirectories = projectScope
      ? await SkillReadDiagnostics.phase("skill.config-directories", () =>
          ConfigPaths.directories(projectScope.directory, projectScope.worktree, config.discovery),
        )
      : [Global.Path.config, ...(config.discovery.extra ? [config.discovery.extra] : [])]
    for (const dir of configDirectories) {
      let matches: string[]
      try {
        matches = await SkillReadDiagnostics.phase("skill.explicit-scan", () =>
          Glob.scan(OPENCORVUS_SKILL_PATTERN, {
            cwd: dir,
            absolute: true,
            include: "file",
            symlink: true,
          }),
        )
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        warn({
          kind: "explicit_skill_scan_failed",
          path: dir,
          message: `Explicit OpenCorvus Skill discovery at ${dir} was ignored: ${detail}`,
          sourceKind: "opencorvus", scanScope: scanScopeFor(dir), locations: [dir],
          detail,
        })
        continue
      }
      for (const match of matches) {
        await addSkill(match, "opencorvus")
      }
    }

    // Scan additional skill paths from config
    for (const expanded of config.paths ?? []) {
      const resolved = path.isAbsolute(expanded)
        ? expanded
        : path.join(projectScope?.directory ?? Global.Path.config, expanded)
      if (!(await Filesystem.isDir(resolved))) {
        warn({
          kind: "explicit_skill_scan_failed",
          path: resolved,
          message: `Configured Skill path was ignored because it is not a directory: ${resolved}`,
          sourceKind: "configured_not_dir", scanScope: scanScopeFor(resolved), locations: [resolved], detail: "Not a directory",
        })
        continue
      }
      let matches: string[]
      try {
        matches = await SkillReadDiagnostics.phase("skill.configured-scan", () =>
          Glob.scan(SKILL_PATTERN, {
            cwd: resolved,
            absolute: true,
            include: "file",
            dot: true,
            symlink: true,
          }),
        )
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        warn({
          kind: "explicit_skill_scan_failed",
          path: resolved,
          message: `Configured Skill discovery at ${resolved} was ignored: ${detail}`,
          sourceKind: "configured", scanScope: scanScopeFor(resolved), locations: [resolved],
          detail,
        })
        continue
      }
      for (const match of matches) {
        await addSkill(match, "configured")
      }
    }

    // Download and load skills from URLs
    for (const url of config.urls ?? []) {
      let list: string[]
      try {
        list = await SkillReadDiagnostics.phase("skill.remote", () =>
          Discovery.pull(url, (issue) =>
            warn({
              kind: "skill_source_failed",
              path: url,
              ...issue,
            }),
          ),
        )
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        warn({
          kind: "skill_source_failed",
          path: url,
          message: `Remote Skill source ${url} was ignored: ${detail}`,
          sourceKind: "remote", scanScope: "remote", locations: [url],
          detail,
        })
        continue
      }
      for (const dir of list) {
        dirs.add(dir)
        let matches: string[]
        try {
          matches = await Glob.scan(SKILL_PATTERN, {
            cwd: dir,
            absolute: true,
            include: "file",
            dot: true,
            symlink: true,
          })
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          warn({
            kind: "explicit_skill_scan_failed",
            path: dir,
            message: `Remote Skill directory ${dir} was ignored: ${detail}`,
            sourceKind: "remote", scanScope: "remote", locations: [dir],
            detail,
          })
          continue
        }
        for (const match of matches) {
          await addSkill(match, "remote")
        }
      }
    }

    // Scan compatibility directories owned by Claude Code, Codex, DeepSeek Harness (DSH), and .agents.
    // Built-in and explicit OpenCorvus sources remain authoritative; identical symlinked or mirrored
    // external copies are merged cleanly, and project-scoped external definitions take precedence over global ones.
    if (config.external) {
      const projectCandidates: ExternalSkillCandidate[] = []
      if (projectScope) {
        for await (const root of Filesystem.up({
          targets: [...EXTERNAL_PROJECT_DIRS],
          start: projectScope.directory,
          stop: projectScope.worktree,
        })) {
          const ecosystem = ecosystemForDirectoryName(path.basename(root)) ?? "agents"
          if (ecosystem === "claude" && !config.externalHomes?.claude) continue
          await SkillReadDiagnostics.phase("skill.external-project", () =>
            collectExternalRootCandidates(root, EXTERNAL_SKILL_PATTERN, ecosystem, "project", projectCandidates),
          )
        }
      }

      const globalCandidates: ExternalSkillCandidate[] = []
      const globalTargets = await globalExternalSkillScanTargets(process.env, Global.Path.home, config.externalHomes?.claude !== undefined)
      for (const target of globalTargets) {
        if (!(await Filesystem.isDir(target.root))) continue
        await SkillReadDiagnostics.phase("skill.external-global", () =>
          collectExternalRootCandidates(target.root, target.pattern, target.ecosystem, "global", globalCandidates),
        )
      }

      const emitDuplicateWarning = (scanScope: "project" | "global") => ({ name, location, locations }: { name: string; location: string; locations: string[] }) => {
        warn({
          kind: "duplicate_external_skill",
          sourceKind: "external", scanScope, detail: "Duplicate external skill identity",
          path: location,
          message: `Automatically discovered Skill name ${JSON.stringify(name)} is duplicated by ${locations.join(" and ")}. Every automatic definition in that scope was ignored.`,
          skillName: name,
          locations: [...locations],
        })
      }

      const resolvedProject = await deduplicateExternalScopeCandidates(projectCandidates, emitDuplicateWarning("project"))
      const resolvedGlobal = await deduplicateExternalScopeCandidates(globalCandidates, emitDuplicateWarning("global"))

      const shadow = (entry: ResolvedExternalSkillEntry, source: "canonical" | "project", owner: string) => {
        const { name, location } = entry.candidate.skill
        if (Filesystem.normalizeForCompare(owner) === Filesystem.normalizeForCompare(location)) return
        warn({
          kind: "external_skill_shadowed",
          path: location,
          message: `Automatically discovered Skill ${JSON.stringify(name)} at ${location} was ignored because ${source} Skill ${owner} is authoritative.`,
          skillName: name,
          authoritative: owner,
          authoritativeScope: source,
        })
      }
      for (const name of new Set([...resolvedProject.keys(), ...resolvedGlobal.keys()])) {
        const project = resolvedProject.get(name)
        const global = resolvedGlobal.get(name)
        const canonical = skills[name]?.location ?? quarantinedExplicitLocations.get(name)?.[0]
        if (canonical) {
          if (project) shadow(project, "canonical", canonical)
          if (global) shadow(global, "canonical", canonical)
          continue
        }

        const chosen = project ?? global!
        const skill = chosen.candidate.skill
        let locations = chosen.mergedLocations
        if (project && global) {
          if (await sameExternalSkillOrigin(project.candidate, global.candidate)) {
            const primary = Filesystem.normalizeForCompare(skill.location)
            const merged = new Map<string, string>()
            for (const loc of [...locations, global.candidate.skill.location, ...global.mergedLocations]) {
              const key = Filesystem.normalizeForCompare(loc)
              if (key !== primary && !merged.has(key)) merged.set(key, loc)
            }
            locations = [...merged.values()]
          } else {
            shadow(global, "project", skill.location)
          }
        }
        skills[name] = locations.length ? { ...skill, merged_locations: locations } : skill
      }
    }

    return {
      expiresAt: lifetime.expiresAt,
      skills,
      dirs: Array.from(
        new Set([
          ...dirs,
          ...Object.values(skills)
            .filter((skill) => !skill.builtin && !skill.bundle)
            .map((skill) => path.dirname(skill.location)),
        ]),
      ),
      warnings,
    }
  }

  // The instance initializer must load the same inputs that admitted this read.
  const catalogInput = Context.create<{ revision: string; sources: ReturnType<typeof catalogSources> }>("skill-catalog-input")

  export const state = createInstanceState(
    () =>
      SkillReadDiagnostics.initialize("skill", async () => {
        const { revision, sources } = catalogInput.use()
        return {
          ...(await loadCatalogState(sources, { directory: Instance.directory, worktree: Instance.worktree })),
          sources,
          publicationRevision: revision,
        }
      }),
    undefined,
    "skill",
  )

  export async function withCatalogState<T>(read: (catalog: Awaited<ReturnType<typeof state>>) => T) {
    return withCatalogProjection(async (revision) => {
      const { config, discovery } = await SkillReadDiagnostics.phase("skill.config", () => Config.state())
      const sources = catalogSources(config, discovery)
      const current = await state.peek(Instance.directory)
      if (current && (
        current.expiresAt <= Date.now() ||
        current.publicationRevision !== revision ||
        !isDeepStrictEqual(current.sources, sources)
      )) {
        await state.reset()
      }
      return catalogInput.provide({ revision, sources }, async () =>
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
  export async function snapshotForConfig(config: Config.Info) {
    return withCatalogProjection(() =>
      loadCatalogState(catalogSources(config), { directory: Instance.directory, worktree: Instance.worktree }),
    )
  }

  export async function globalSummaries(): Promise<{ skills: Summary[]; issues: Warning[] }> {
    return withCatalogProjection(async () => {
      const snapshot = await loadCatalogState(
        catalogSources(await SkillReadDiagnostics.phase("skill.config", () => Config.getGlobal())),
      )
      return {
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
    })
  }

  export async function warnings() {
    return withCatalogState((x) => x.warnings)
  }
}
