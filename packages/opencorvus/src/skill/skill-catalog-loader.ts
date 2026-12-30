import * as fs from "node:fs/promises"
import type z from "zod"
import path from "path"
import { ConfigPaths } from "../config/paths"
import { Instance } from "../project/instance"
import { ConfigMarkdown } from "../config/markdown"
import { Log } from "../util/log"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { Discovery } from "./discovery"
import { Glob } from "../util/glob"
import { builtinSkillSources } from "./builtin-payload"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { SkillReadDiagnostics } from "./read-diagnostics"
import { mapBounded } from "@/util/queue"
import {
  EXTERNAL_PROJECT_DIRS,
  ExternalSkillEcosystem,
  deduplicateExternalScopeCandidates,
  externalSkillCandidate,
  sameExternalSkillOrigin,
  type ResolvedExternalSkillEntry,
  ecosystemForDirectoryName,
  globalExternalSkillScanTargets,
  parseExternalSkillFile,
  parseSkillDocument,
  type ExternalSkillCandidate,
} from "./external"
import { type Info, InvalidError, parseDefinition } from "./skill-materialization"

const log = Log.create({ service: "skill" })
export const EXTERNAL_SKILL_PATTERN = "skills/**/SKILL.md"
export const OPENCORVUS_SKILL_PATTERN = "{skill,skills}/**/SKILL.md"
export const SKILL_PATTERN = "**/SKILL.md"

export interface CatalogProjectScope { directory: string; worktree: string }

type Sources = {
  discovery: ReturnType<typeof ConfigPaths.discovery>
  paths?: string[]
  urls?: string[]
  external: boolean
  externalHomes?: { claude?: string }
}

export async function loadSkillCatalog<Warning extends object>(
  config: Sources,
  policy: {
    lifetime: { expired(info: Pick<Info, "expires_at">): boolean; readonly expiresAt: number }
    registerStrict(skills: Record<string, Info>, skill: Info): void
    isMissionSkillLocation(location: string, directory?: string): boolean
    hasBuiltin(name: string): boolean
    warning: z.ZodType<Warning>
  },
  projectScope?: CatalogProjectScope,
  removedDirectory?: string,
) {
  const { lifetime, registerStrict, isMissionSkillLocation, hasBuiltin } = policy
  const skills: Record<string, Info> = Object.create(null)
  const dirs = new Set<string>()
  const warnings: Warning[] = []
  const explicitLocations = new Map<string, string>()
  const quarantinedExplicitLocations = new Map<string, string[]>()

  const warn = (warning: Record<string, unknown>) => {
    const parsed = policy.warning.parse(warning)
    warnings.push(parsed)
    log.warn("ignored automatically discovered Skill", parsed)
  }

  // Register immutable descriptor content without filesystem work. Supporting files materialize only on exact load.
  SkillReadDiagnostics.phase("skill.builtins", () => {
    for (const raw of builtinSkillSources) {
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
  const assertWithinScanRoot = async (scanRoot: string, match: string): Promise<void> => {
    const [realRoot, realMatch] = await Promise.all([Filesystem.realpath(scanRoot), Filesystem.realpath(match)])
    if (!Filesystem.contains(realRoot, realMatch)) {
      throw new InvalidError({
        path: match,
        message: `Skill path escapes its allowed root (${realRoot}) via symlink to ${realMatch}`,
      })
    }
  }
  const readSkill = async (match: string, containmentRoot?: string): Promise<Info | undefined> => {
    if (removedDirectory && Filesystem.contains(removedDirectory, match)) return
    if (isMissionSkillLocation(match, projectScope?.directory)) return
    if (containmentRoot) await assertWithinScanRoot(containmentRoot, match)
    const bytes = await fs.readFile(match)
    const md = await SkillReadDiagnostics.aggregate("skill.parse", async () => parseSkillDocument(bytes, match))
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
  const addSkill = async (match: string, sourceKind: "opencorvus" | "configured" | "remote", containmentRoot?: string) => {
    const scanScope = sourceKind === "remote" ? "remote" : scanScopeFor(match)
    let skill: Info | undefined
    try {
      skill = await readSkill(match, containmentRoot)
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
    if (existing?.builtin || (existing?.location.startsWith("genome:") && hasBuiltin(skill.name))) {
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
    if (previousLocation) {
      if (
        Filesystem.normalizeForCompare(path.resolve(previousLocation)) ===
        Filesystem.normalizeForCompare(path.resolve(skill.location))
      ) {
        return
      }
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

  const readExternalCandidateOutcome = async (
    match: string,
    scanScope: "project" | "global",
    ecosystem: ExternalSkillEcosystem,
    containmentRoot?: string,
  ): Promise<{ candidate: ExternalSkillCandidate } | { warning: Record<string, unknown> } | undefined> => {
    if (isMissionSkillLocation(match, projectScope?.directory)) return undefined
    try {
      if (containmentRoot) await assertWithinScanRoot(containmentRoot, match)
      const parsed = await SkillReadDiagnostics.aggregate("skill.parse", () => parseExternalSkillFile(match))
      if (lifetime.expired(parsed)) return undefined
      return { candidate: externalSkillCandidate(match, ecosystem, parsed) }
    } catch (error) {
      const invalidPath = InvalidError.isInstance(error) ? error.data.path : match
      const detail =
        InvalidError.isInstance(error) && error.data.message
          ? error.data.message
          : error instanceof Error
            ? error.message
            : String(error)
      return {
        warning: {
          kind: "invalid_external_skill",
          sourceKind: "external",
          scanScope,
          locations: [match],
          path: invalidPath,
          message: `Automatically discovered Skill at ${invalidPath} was ignored: ${detail}`,
          detail,
        },
      }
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
    const containmentRoot = scope === "project" ? (projectScope?.worktree ?? root) : undefined
    // A definition owns its entire resource tree, independent of glob order,
    // the names of its subdirectories or whether that definition parses.
    const roots = new Set(matches.map(match => Filesystem.normalizeForCompare(path.dirname(match))))
    function nested(match: string) {
      for (let dir = path.dirname(match); dir !== path.dirname(dir); dir = path.dirname(dir)) {
        if (roots.has(Filesystem.normalizeForCompare(path.dirname(dir)))) return true
      }
      return false
    }
    const topLevelMatches = matches.sort().filter((match) => !nested(match))
    const outcomes = await mapBounded(topLevelMatches, 16, (match) =>
      readExternalCandidateOutcome(match, scope, ecosystem, containmentRoot),
    )
    for (const outcome of outcomes) {
      if (!outcome) continue
      if ("warning" in outcome) {
        warn(outcome.warning)
        continue
      }
      out.push(outcome.candidate)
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
    const containmentRoot = scanScopeFor(dir) === "project" ? (projectScope?.worktree ?? dir) : undefined
    for (const match of matches) {
      await addSkill(match, "opencorvus", containmentRoot)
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
