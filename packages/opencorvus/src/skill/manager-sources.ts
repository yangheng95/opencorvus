import { rm } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Filesystem } from "@/util/filesystem"
import { ConfigMarkdown } from "@/config/markdown"
import { InvalidSkillEncodingError } from "./external"
import { ImportError } from "./manager-bundles"
import { SkillMarket } from "./market"

type Skills = { paths?: string[]; urls?: string[] }
type SourceConfig = {
  skills?: Skills
  skill_policy?: Record<string, unknown>
  skill_mounts?: Record<string, Record<string, unknown> | undefined>
  primary_assistant_capabilities?: Partial<Record<"chat" | "work", { skills?: { enabled?: string[]; disabled?: string[] } }>>
}
type DiscoveryIssue = { message: string; detail?: string }
type Validation = { ok: true } | { ok: false; message: string }
type SourceError = { path: string; reason: "missing_directory" | "not_directory" | "empty_directory"; message: string }

export function createSkillSources<ConfigInfo extends SourceConfig, Removal>({
  Config, Instance, Skill, Discovery, SkillDirectoryError, SkillOwnershipError, LocalSourceError, RemoveInput,
  validateGitSource, validateSkillDirectory, registeredDirectories, resolveSource, resolveGlobalConfiguredPath,
  sameConfiguredSkillPath, assertInstallationTarget, assertMarketTargetOwnership, assertPhysicalSkillPath,
  normalizeGit, managedGitTarget, managedMarketTarget, managedRoot, importedSkillDirectoryName,
  migrateProjectSkillDirectories, readManifest, patchGlobal,
  withSkillSourceMutation, withSkillCatalogMutation, resetInstalledDiscoveryState,
}: {
  Config: {
    get(): Promise<ConfigInfo>
    getGlobal(): Promise<{ skills?: Skills }>
    updateProjectPatchAtomic(change: (project: SourceConfig) => Record<string, unknown>): Promise<unknown>
    state: { reset(): Promise<unknown>; resetAll(): Promise<unknown> }
  }
  Instance: {
    current(): { directory: string } | undefined
    provide(input: { directory: string; fn(): Promise<void> }): Promise<unknown>
  }
  Skill: {
    InvalidError: new (data: { path: string; message: string }, options?: ErrorOptions) => Error
    hasBuiltin(name: string): boolean
    all(): Promise<readonly { name: string; location: string; builtin?: unknown; bundle?: unknown }[]>
    snapshotForConfig(config: ConfigInfo, removed?: string): Promise<{
      warnings: readonly { kind: string; message: string }[]; skills: Record<string, unknown>
    }>
  }
  Discovery: {
    validateRemoteSourceUrl(value: string): Validation
    normalizeSource(value: string): string
    pull(source: string, issue: (issue: DiscoveryIssue) => void): Promise<string[]>
    publishedSnapshotSource(path: string): Promise<string | undefined>
  }
  SkillDirectoryError: new (...args: never[]) => Error & SourceError
  SkillOwnershipError: new (source: string) => Error
  LocalSourceError: new (input: SourceError, options: ErrorOptions) => Error
  RemoveInput: { parse(value: Removal): { source: string; kind?: "path" | "url" | "market" | "git" } }
  validateGitSource(value: string): Validation
  validateSkillDirectory(dir: string): Promise<{ name: string }[]>
  registeredDirectories(): Iterable<string>
  resolveSource(value: string): string
  resolveGlobalConfiguredPath(value: string): string | undefined
  sameConfiguredSkillPath(left: string | undefined, right: string): boolean
  assertInstallationTarget(target: string, name: string, kind: "git_install", requireExisting: true): Promise<unknown>
  assertMarketTargetOwnership(target: string, id: string): Promise<unknown>
  assertPhysicalSkillPath(target: string, file?: boolean): Promise<boolean>
  normalizeGit(value: string): string
  managedGitTarget(value: string): string
  managedMarketTarget(id: string): string
  managedRoot(): string
  importedSkillDirectoryName(value: string): string
  migrateProjectSkillDirectories(): Promise<Map<string, string>>
  readManifest(dir: string, root: string): Promise<{ kind?: string; market_id?: string } | undefined>
  patchGlobal(mutator: (next: { skills?: Skills }) => void): Promise<unknown>
  withSkillSourceMutation<T>(source: string, run: () => Promise<T>): Promise<T>
  withSkillCatalogMutation<T>(run: () => Promise<T>): Promise<T>
  resetInstalledDiscoveryState(): Promise<unknown>
}) {
  function refineInstallSource(
    input: { kind: "url" | "git" | "path"; value: string },
    ctx: z.RefinementCtx,
  ): void {
    if (input.kind === "url") {
      const checked = Discovery.validateRemoteSourceUrl(input.value)
      if (!checked.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["value"],
          message: checked.message,
        })
      }
      return
    }
    if (input.kind === "git") {
      const checked = validateGitSource(input.value)
      if (!checked.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["value"],
          message: checked.message,
        })
      }
    }
  }

  async function validateSkillSourceDirectory(dir: string) {
    return validateSkillDirectory(dir).catch((error) => {
      if (error instanceof SkillDirectoryError) {
        throw new LocalSourceError(
          { path: error.path, reason: error.reason, message: error.message },
          { cause: error },
        )
      }
      if (error instanceof InvalidSkillEncodingError) {
        throw new ImportError({ reason: "invalid_utf8", message: error.message }, { cause: error })
      }
      if (ConfigMarkdown.FrontmatterError.isInstance(error)) {
        throw new Skill.InvalidError(
          { path: error.data.path, message: error.data.message },
          { cause: error },
        )
      }
      throw error
    })
  }

  async function installDefinitions(kind: "url" | "path", source: string, target: string) {
    if (kind === "url") {
      const issues: DiscoveryIssue[] = []
      const pulled = await Discovery.pull(source, (issue) => issues.push(issue))
      if (pulled.length === 0) {
        const primary = issues[0]
        const message = primary
          ? primary.detail
            ? `${primary.message} (${primary.detail})`
            : primary.message
          : `No skills discovered from ${source}`
        throw new Skill.InvalidError({ path: source, message })
      }
      return (await Promise.all(pulled.map(validateSkillSourceDirectory))).flat()
    }
    return validateSkillSourceDirectory(target)
  }

  function projectImportSkillDirectory(source: string): string | undefined {
    const current = Instance.current()
    if (!current) return undefined
    const projectSkillRoot = path.join(current.directory, ".opencorvus", "skill")
    const normalized = path.basename(source).toLowerCase() === "skill.md" ? path.dirname(source) : source
    if (!Filesystem.contains(projectSkillRoot, normalized)) return undefined
    if (path.dirname(normalized) !== projectSkillRoot) throw new SkillOwnershipError(source)
    return normalized
  }

  async function pruneRemovedSkillMounts(removedNames: ReadonlySet<string>): Promise<void> {
    if (removedNames.size === 0 || !Instance.current()) return
    const refsToRemove = new Set([...removedNames].map((name) => `default/skill/${name}`))
    const current = await Config.get()
    const mounts = current.skill_mounts
    let hasMountMatch = false
    if (mounts) {
      for (const squadMounts of Object.values(mounts)) {
        for (const agentMounts of Object.values(squadMounts ?? {})) {
          for (const ref of Object.keys(agentMounts ?? {})) {
            if (refsToRemove.has(ref)) {
              hasMountMatch = true
              break
            }
          }
        }
      }
    }
    const caps = current.primary_assistant_capabilities
    const hasCapabilityMatch = Boolean(
      caps &&
        (["chat", "work"] as const).some((agent) => {
          const skills = caps[agent]?.skills
          if (!skills) return false
          return (
            (skills.enabled ?? []).some((name) => removedNames.has(name)) ||
            (skills.disabled ?? []).some((name) => removedNames.has(name))
          )
        }),
    )
    const hasPolicyMatch = Boolean(
      current.skill_policy && [...removedNames].some((name) => Object.hasOwn(current.skill_policy!, name)),
    )
    if (!hasMountMatch && !hasCapabilityMatch && !hasPolicyMatch) return
    await Config.updateProjectPatchAtomic((currentProject) => {
      const nextPatch: Record<string, unknown> = {}
      const existingPolicy = currentProject.skill_policy
      if (existingPolicy) {
        const policyPatch: Record<string, null> = {}
        for (const name of removedNames) {
          if (Object.hasOwn(existingPolicy, name)) policyPatch[name] = null
        }
        if (Object.keys(policyPatch).length > 0) nextPatch.skill_policy = policyPatch
      }
      const existing = currentProject.skill_mounts
      if (existing) {
        const mountPatch: Record<string, Record<string, Record<string, null>>> = {}
        for (const [squadID, squadMounts] of Object.entries(existing)) {
          for (const [agentID, agentMounts] of Object.entries(squadMounts ?? {})) {
            for (const ref of Object.keys(agentMounts ?? {})) {
              if (!refsToRemove.has(ref)) continue
              mountPatch[squadID] ??= {}
              mountPatch[squadID][agentID] ??= {}
              mountPatch[squadID][agentID][ref] = null
            }
          }
        }
        if (Object.keys(mountPatch).length > 0) nextPatch.skill_mounts = mountPatch
      }
      const existingCaps = currentProject.primary_assistant_capabilities
      if (existingCaps) {
        const capPatch: Record<string, { skills: { enabled?: string[]; disabled?: string[] } }> = {}
        for (const agent of ["chat", "work"] as const) {
          const skills = existingCaps[agent]?.skills
          if (!skills) continue
          const nextEnabled = skills.enabled?.filter((name) => !removedNames.has(name))
          const nextDisabled = skills.disabled?.filter((name) => !removedNames.has(name))
          const enabledChanged = skills.enabled !== undefined && nextEnabled?.length !== skills.enabled.length
          const disabledChanged = skills.disabled !== undefined && nextDisabled?.length !== skills.disabled.length
          if (!enabledChanged && !disabledChanged) continue
          capPatch[agent] = {
            skills: {
              ...(enabledChanged ? { enabled: nextEnabled } : {}),
              ...(disabledChanged ? { disabled: nextDisabled } : {}),
            },
          }
        }
        if (Object.keys(capPatch).length > 0) nextPatch.primary_assistant_capabilities = capPatch
      }
      return nextPatch
    })
  }

  async function planRemovedSkillReferences(input: {
    source: string
    projectOnly: boolean
    deleteDirectory: boolean
    remote: boolean
    matchesPath: (value: string) => boolean
    matchesUrl: (value: string) => boolean
  }) {
    const current = Instance.current()?.directory
    const directories = new Set([...(current ? [current] : []), ...(input.projectOnly ? [] : registeredDirectories())])
    const plans = new Map<string, Set<string>>()
    const inProject = (directory: string, fn: () => Promise<void>) =>
      directory === current ? fn() : Instance.provide({ directory, fn })

    // Complete the inventory pass before changing grants. A failed read leaves the
    // installation in place so the same removal can be retried under the catalog lock.
    for (const directory of directories) {
      if (!(await Filesystem.isDir(directory))) continue
      await inProject(directory, async () => {
        const config = await Config.get()
        if (!config.skill_mounts && !config.primary_assistant_capabilities && !config.skill_policy) return
        const affected = new Set<string>()
        for (const skill of await Skill.all()) {
          if (skill.builtin || skill.bundle || !path.isAbsolute(skill.location)) continue
          const admitted = input.remote
            ? (await Discovery.publishedSnapshotSource(path.dirname(skill.location))) === input.source
            : Filesystem.contains(input.source, skill.location)
          if (admitted) affected.add(skill.name)
        }
        if (!affected.size) return
        const candidate = await Skill.snapshotForConfig({
          ...config,
          skills: {
            ...config.skills,
            paths: config.skills?.paths?.filter((item) => !input.matchesPath(item)),
            urls: config.skills?.urls?.filter((item) => !input.matchesUrl(item)),
          },
        }, input.deleteDirectory ? input.source : undefined)
        const incomplete = candidate.warnings.find((issue) =>
          issue.kind === "explicit_skill_scan_failed" || issue.kind === "external_skill_scan_failed" ||
          issue.kind === "skill_source_failed")
        if (incomplete) throw new Error(incomplete.message)
        const removed = new Set([...affected].filter((name) => !candidate.skills[name]))
        if (removed.size) plans.set(directory, removed)
      })
    }
    return async () => {
      for (const [directory, names] of plans) await inProject(directory, () => pruneRemovedSkillMounts(names))
    }
  }

  async function remove(raw: Removal) {
    const input = RemoveInput.parse(raw)
    const marketID = input.kind === "market" ? SkillMarket.identity(input.source).id : undefined
    const url = input.kind === "url" || !input.kind ? configuredUrl(input.source) : undefined
    const remote = input.kind === "url" || url !== undefined
    const rawSource = marketID
      ? managedMarketTarget(marketID)
      : input.kind === "git"
        ? managedGitTarget(normalizeGit(input.source))
        : remote
          ? url ?? input.source
          : resolveSource(input.source)
    const projectImportDir = !remote && !marketID && input.kind !== "git" ? projectImportSkillDirectory(rawSource) : undefined
    return withSkillCatalogMutation(async () => {
      const relocated = projectImportDir ? await migrateProjectSkillDirectories() : undefined
      const source = projectImportDir ? relocated?.get(projectImportDir) ?? projectImportDir : rawSource
      if (!remote && !marketID && input.kind !== "git" && Filesystem.contains(managedRoot(), source)) {
        throw new SkillOwnershipError(source)
      }
      return withSkillSourceMutation(source, async () => {
        const ownedDirectory = Boolean(projectImportDir || marketID || input.kind === "git")
        const exists = ownedDirectory && await assertPhysicalSkillPath(source)
        const verifyOwner = async () => {
          if (input.kind === "git") return assertInstallationTarget(source, normalizeGit(input.source), "git_install", true)
          if (marketID) await assertMarketTargetOwnership(source, marketID)
          if (!(await assertPhysicalSkillPath(path.join(source, "SKILL.md"), true))) throw new SkillOwnershipError(source)
          const definitions = await validateSkillDirectory(source)
          const name = definitions[0]?.name
          if (!name || definitions.length !== 1 || (projectImportDir && path.basename(source) !== importedSkillDirectoryName(name))) {
            throw new SkillOwnershipError(source)
          }
        }
        if (exists) await verifyOwner()
        const resolvePath = input.kind === "market" || input.kind === "git" ? resolveGlobalConfiguredPath : resolveSource
        const matchesPath = (value: string) =>
          !remote &&
          (sameConfiguredSkillPath(resolvePath(value), rawSource) || sameConfiguredSkillPath(resolvePath(value), source))
        const matchesUrl = (value: string) =>
          (remote || !input.kind) && (value === input.source || (url !== undefined && configuredUrl(value) === url))

        const globalBefore = await Config.getGlobal()
        const matchedInGlobal =
          globalBefore.skills?.paths?.some(matchesPath) || globalBefore.skills?.urls?.some(matchesUrl)
        if (!matchedInGlobal && !exists) return false

        const pruneGrants = await planRemovedSkillReferences({
          source, remote, projectOnly: Boolean(projectImportDir), deleteDirectory: exists, matchesPath, matchesUrl,
        })

        // Prune explicit project skill mounts before removing the skill from
        // global config so candidate config validation does not fail on the
        // very references being retired by this removal.
        await pruneGrants()

        let removedFromGlobal = false
        if (matchedInGlobal) {
          await patchGlobal((next) => {
            next.skills = next.skills || {}
            const beforePaths = next.skills.paths ?? []
            const beforeUrls = next.skills.urls ?? []
            const afterPaths = beforePaths.filter((item) => !matchesPath(item))
            const afterUrls = beforeUrls.filter((item) => !matchesUrl(item))
            if (afterPaths.length !== beforePaths.length || afterUrls.length !== beforeUrls.length) {
              removedFromGlobal = true
            }
            next.skills.paths = afterPaths
            next.skills.urls = afterUrls
          })
          const effective = await Config.getGlobal()
          const stillConfigured =
            effective.skills?.paths?.some(matchesPath) || effective.skills?.urls?.some(matchesUrl)
          if (stillConfigured) {
            throw new Error(`Skill source is owned by a lower-priority global config file: ${input.source}`)
          }
        }

        if (exists) {
          await verifyOwner()
          await rm(source, { recursive: true, force: false })
        }
        if (!removedFromGlobal && !exists) return false
        if (removedFromGlobal) {
          await Config.state.resetAll()
        } else {
          await Config.state.reset()
        }
        await resetInstalledDiscoveryState()
        return true
      })
    })
  }

  async function installedMarketIDs() {
    const config = await Config.getGlobal()
    const result = new Set<string>()
    for (const configured of config.skills?.paths ?? []) {
      const dir = resolveGlobalConfiguredPath(configured)
      if (!dir || !Filesystem.contains(managedRoot(), dir) || !(await Filesystem.isDir(dir))) continue
      const manifest = await readManifest(dir, managedRoot())
      if (manifest?.kind === "market" && manifest.market_id) result.add(manifest.market_id)
    }
    return result
  }

  async function configuredGlobalSkillDefinition(name: string, target: string) {
    if (Skill.hasBuiltin(name)) return "builtin"
    const config = await Config.getGlobal()
    for (const configured of config.skills?.paths ?? []) {
      const dir = resolveGlobalConfiguredPath(configured)
      if (!dir || sameConfiguredSkillPath(dir, target) || !(await Filesystem.isDir(dir))) continue
      const definitions = await validateSkillDirectory(dir)
      const existing = definitions.find((definition) => definition.name === name)
      if (existing) return dir
    }
    return undefined
  }

  function configuredUrl(value: string) {
    try {
      return Discovery.normalizeSource(value)
    } catch {
      // Discovery reports invalid entries. They can still be removed by their exact text.
      return undefined
    }
  }

  return { refineInstallSource, remove, installedMarketIDs, configuredGlobalSkillDefinition, installDefinitions, configuredUrl }
}
