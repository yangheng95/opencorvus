import * as Bundles from "./manager-bundles"
import { type ParsedSkillRoot, replaceSkillDirectories, replaceSkillDirectory } from "./manager-replacement"
import { rm } from "fs/promises"
import { NamedError } from "@opencorvus-ai/util/error"
import { isDeepStrictEqual } from "node:util"
import path from "path"
import z from "zod"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { CapabilityRules } from "@/capability/rules"
import { Instance } from "@/project/instance"
import { registeredDirectories } from "@/project/project-registry"
import { Filesystem } from "@/util/filesystem"
import { Discovery, type DiscoveryIssue } from "./discovery"
import { SkillNameSchema } from "./name"
import { Skill } from "./skill"
import { PackageUpdateClient } from "@/package-update/client"
import { withSkillCatalogMutation, withSkillSourceMutation, withSkillSourceMutations } from "./reference-lock"
import { SkillMarket } from "./market"
import { SkillReadDiagnostics } from "./read-diagnostics"
import {
  MANIFEST,
  SkillOwnershipError,
  assertPhysicalSkillPath,
  resolveSource,
  trustForSource,
  recommendedPolicy,
  readManifest,
  managedRoot as managedRootImpl,
  type InventoryInput,
  inventoryInput,
  installedInventoryState,
  resetInstalledDiscoveryState,
  refreshDiscoveryState as refreshDiscoveryStateImpl,
} from "./installed-inventory"
import {
  withCatalogMutationOwner as withCatalogMutationOwnerImpl,
  hasCatalogOwner as hasCatalogOwnerImpl,
  withCatalogProjection as withCatalogProjectionImpl,
} from "./publication-owner"
import {
  type SkillReplacementCut,
  setReplacementCutHook,
  SkillDirectoryError,
  resolveGlobalConfiguredPath,
  sameConfiguredSkillPath,
  dedupe,
  normalizeGit,
  slug,
  managedGitTarget,
  managedMarketTarget,
  assertMarketTargetOwnership,
  assertInstallationTarget,
  validateGitSource,
  validateSkillDirectory,
  patchGlobal,
  applyPolicyToConfig,
} from "./publication-recovery"

export namespace SkillManager {
  /** Test-only process-death injection for exact catalog publication cuts. */
  export namespace ReplacementTestHooks {
    export function setCutHook(hook?: (cut: SkillReplacementCut, targetIndex?: number) => void | Promise<void>): void {
      setReplacementCutHook(hook)
    }
  }

  export const Policy = Bundles.Policy
  export const Trust = Bundles.Trust
  export const Risk = Bundles.Risk
  export const MarketProvider = Bundles.MarketProvider
  export const MarketSearchInput = Bundles.MarketSearchInput
  export const MarketEntry = Bundles.MarketEntry
  export const MarketDetail = Bundles.MarketDetail
  export const MarketInstallInput = Bundles.MarketInstallInput
  export const MarketInspectInput = Bundles.MarketInspectInput
  export const MarketInstallResult = Bundles.MarketInstallResult
  export const ImportBundleFile = Bundles.ImportBundleFile
  export const ImportFileInput = Bundles.ImportFileInput
  export const ImportError = Bundles.ImportError

  export const Installed = Skill.Info.extend({
    dir: z.string().optional(),
    source_type: z.enum([
      "builtin",
      "genome",
      "managed_market",
      "managed_git",
      "config_path",
      "config_url",
      "external",
      "unknown",
    ]),
    source: z.string().optional(),
    market_id: z.string().optional(),
    market_hash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    trust: Trust,
    risk: Risk,
    recommended_policy: Policy,
    policy: Policy,
    managed: z.boolean(),
    writable: z.boolean(),
  })
  export type Installed = z.infer<typeof Installed>

  export const Directories = z.object({
    global_config: z.string(),
    managed_skills: z.string(),
    remote_cache: z.string(),
  })

  export const InstallInput = z.object({
    kind: z.enum(["path", "url", "git"]),
    value: z.string().min(1),
    policy: Policy.optional(),
  })

  export const LocalSourceError = NamedError.create(
    "SkillLocalSourceError",
    z.object({
      path: z.string(),
      reason: z.enum(["missing_directory", "not_directory", "empty_directory"]),
      message: z.string(),
    }),
  )

  export const RemoveInput = z.object({
    source: z.string().min(1),
    kind: z.enum(["path", "url", "git", "market"]).optional(),
  })

  export const PolicyInput = z.object({
    name: SkillNameSchema,
    action: Policy,
  })

  export const UpdateInput = z
    .object({
      name: SkillNameSchema,
      source: PackageUpdateClient.Source,
    })
    .strict()

  export const UpdateResult = z
    .object({
      name: SkillNameSchema,
      source: PackageUpdateClient.Source,
      version: z.string().optional(),
      location: z.string(),
    })
    .strict()
  export const managedRoot = managedRootImpl

  export function directories() {
    return Directories.parse({
      global_config: Global.Path.config,
      managed_skills: managedRoot(),
      remote_cache: Discovery.dir(),
    })
  }

  /** Returns the single current Skill Market provider authority. */
  export async function market() {
    return [SkillMarket.provider()]
  }

  export async function searchMarket(raw: z.input<typeof SkillMarket.SearchInput>) {
    const candidates = await SkillMarket.search(raw)
    const installedIDs = await installedMarketIDs()
    return MarketEntry.array().parse(
      candidates.map((candidate) => ({ ...candidate, installed: installedIDs.has(candidate.id) })),
    )
  }

  export async function inspectMarket(raw: z.input<typeof MarketInspectInput>) {
    const input = MarketInspectInput.parse(raw)
    const inspected = await Bundles.inspectMarketBundle(input.id, trustForSource, recommendedPolicy)
    const installedIDs = await installedMarketIDs()
    return MarketDetail.parse({ ...inspected.detail, installed: installedIDs.has(inspected.detail.id) })
  }

  export async function installMarket(raw: z.input<typeof MarketInstallInput>) {
    const input = MarketInstallInput.parse(raw)
    const identity = SkillMarket.repositoryIdentity(input.id)
    const target = managedMarketTarget(identity.id)
    return withSkillCatalogMutation(() =>
      withSkillSourceMutation(`market:${identity.id}`, async () => {
        const inspected = await Bundles.inspectMarketBundle(identity.id, trustForSource, recommendedPolicy)
        if (inspected.detail.hash !== input.expected_hash) {
          throw new Error(
            `Skill Market bundle changed after inspection: expected ${input.expected_hash}, received ${inspected.detail.hash}`,
          )
        }
        await assertMarketTargetOwnership(target, identity.id)
        const policy = input.policy ?? inspected.detail.recommended_policy
        Config.global.reset()
        await Config.state.resetAll()
        await resetInstalledDiscoveryState()
        const targetSkillFile = path.join(path.resolve(target), "SKILL.md")
        const existing = await configuredGlobalSkillDefinition(inspected.root.info.name, target)
        if (existing) {
          throw new Skill.InvalidError({
            path: targetSkillFile,
            message: `Skill name ${JSON.stringify(inspected.root.info.name)} is already defined by ${existing}.`,
          })
        }

        const manifest = {
          kind: "market",
          market_id: identity.id,
          hash: inspected.detail.hash,
          upstream_hash: inspected.detail.upstream_hash,
          source: inspected.detail.repository,
          installed_at: Date.now(),
        }
        const root: ParsedSkillRoot = {
          ...inspected.root,
          files: [
            ...inspected.root.files,
            {
              sourcePath: MANIFEST,
              relativePath: MANIFEST,
              bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
            },
          ],
        }
        await replaceSkillDirectories([{ targetDir: target, root }], false, {
          kind: "market_install",
          target,
          names: [root.info.name],
          policy,
        })
        return MarketInstallResult.parse({
          id: identity.id,
          name: root.info.name,
          source: inspected.detail.repository,
          path: target,
          hash: inspected.detail.hash,
          policy,
          available: "next_turn",
        })
      }),
    )
  }

  async function installedForCatalog(catalog: InventoryInput["catalog"]) {
    const [global, effective] = await SkillReadDiagnostics.phase("inventory.config", () =>
      Promise.all([Config.getGlobal(), Config.get()]),
    )
    const paths = global.skills?.paths ?? []
    const current = await installedInventoryState.peek(Instance.directory)
    if (current && (current.catalog !== catalog || !isDeepStrictEqual(current.paths, paths))) {
      await SkillReadDiagnostics.phase("catalog.inventory-reset", () => installedInventoryState.reset())
    }
    const rules = CapabilityRules.fromConfig({ skill: effective.skill_policy ?? global.skill_policy ?? {} })
    const { entries } = await inventoryInput.provide({ catalog, paths }, () =>
      SkillReadDiagnostics.readState("inventory", installedInventoryState),
    )
    return Installed.array().parse(
      entries.map((skill) => ({
        ...skill,
        policy: CapabilityRules.evaluate("skill", skill.name, rules).action,
      })),
    )
  }

  export async function installedCatalogSnapshot(): Promise<{
    revision: string
    skills: readonly Installed[]
  }> {
    return Skill.withCatalogState(async (catalog) =>
      Object.freeze({
        revision: catalog.publicationRevision,
        skills: Object.freeze(await installedForCatalog(catalog)),
      }),
    )
  }

  export async function installed() {
    return [...(await installedCatalogSnapshot()).skills]
  }
  export const refreshDiscoveryState = refreshDiscoveryStateImpl
  export const withCatalogMutationOwner = withCatalogMutationOwnerImpl
  export const hasCatalogOwner = hasCatalogOwnerImpl
  export const withCatalogProjection = withCatalogProjectionImpl

  export function refineInstallSource(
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

  export async function install(raw: z.input<typeof InstallInput>) {
    const { kind, value, policy } = InstallInput.parse(raw)
    if (value.includes("\0")) {
      throw new Skill.InvalidError({
        path: value,
        message: "Skill source path contains an invalid NUL byte.",
      })
    }
    if (kind === "git") {
      const checked = validateGitSource(value)
      if (!checked.ok) throw new Skill.InvalidError({ path: value, message: checked.message })
    }
    const repository = kind === "git" ? managedGitRepository(value) : undefined
    const source = repository?.source ?? (kind === "url" ? Discovery.normalizeSource(value) : resolveSource(value))
    const target = repository?.target ?? source
    return withSkillCatalogMutation(() =>
      withSkillSourceMutation(target, async () => {
        if (kind === "git") {
          try {
            await replaceSkillDirectories([{ targetDir: target, repository: source, policy }])
          } catch (error) {
            if (error instanceof SkillDirectoryError) {
              throw new LocalSourceError(
                {
                  path: source,
                  reason: error.reason,
                  message: error.message.replace(error.path, source),
                },
                { cause: error },
              )
            }
            throw error
          }
          return { source, path: target, kind }
        }
        const definitions = await installDefinitions(kind, source, target)
        // Always reject unresolved duplicate explicit skill identities before
        // publishing to global config, independent of whether a policy was passed.
        const catalog = Instance.current() ? await Skill.all() : undefined
        for (const { name } of definitions) {
          const owner = catalog?.find((skill) => skill.name === name)
          const existing = owner?.location ?? (await configuredGlobalSkillDefinition(name, target))
          if (!existing) continue
          const sameSource =
            path.isAbsolute(existing) &&
            (kind === "url"
              ? (await Discovery.publishedSnapshotSource(path.dirname(existing))) === source
              : Filesystem.contains(target, existing))
          if (!sameSource) {
            throw new Skill.InvalidError({
              path: target,
              message: `Skill name ${JSON.stringify(name)} is already defined by ${existing}.`,
            })
          }
        }
        await patchGlobal((next) => {
          const skills = (next.skills ??= {})
          if (kind === "url") {
            const urls = (skills.urls ??= [])
            if (!urls.some((item) => configuredUrl(item) === source)) urls.push(source)
          } else {
            skills.paths = dedupe([...(skills.paths ?? []), target])
          }
          if (policy)
            applyPolicyToConfig(
              next,
              definitions.map((definition) => definition.name),
              policy,
            )
        })
        await resetInstalledDiscoveryState()
        return { source, kind }
      }),
    )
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
      return (await Promise.all(pulled.map(validateSkillDirectory))).flat()
    }
    return validateSkillDirectory(target).catch((error) => {
      if (error instanceof SkillDirectoryError) {
        throw new LocalSourceError(
          { path: error.path, reason: error.reason, message: error.message },
          { cause: error },
        )
      }
      throw error
    })
  }

  export async function importFile(raw: z.input<typeof ImportFileInput>) {
    const input = ImportFileInput.parse(raw)
    const projectConfigDir = Config.projectConfigDirectory()
    const skillRoots = await Bundles.readImportSkillRoots(input)
    const targets = skillRoots.map((root) => {
      const dirName = slug(root.info.name)
      if (!dirName) {
        throw new ImportError({
          reason: "invalid_name",
          message: `Invalid skill name: ${root.info.name}`,
        })
      }
      const targetDir = path.join(projectConfigDir, "skill", dirName)
      if (!Filesystem.contains(projectConfigDir, targetDir)) {
        throw new ImportError({
          reason: "invalid_name",
          message: `Refusing to write skill outside project config directory: ${root.info.name}`,
        })
      }
      const targetSkillFile = path.join(path.resolve(targetDir), "SKILL.md")
      const manifest = {
        kind: "path",
        source: targetSkillFile,
        installed_at: Date.now(),
      }
      const rootWithManifest: ParsedSkillRoot = {
        ...root,
        files: [
          ...root.files.filter((file) => file.relativePath !== MANIFEST),
          {
            sourcePath: MANIFEST,
            relativePath: MANIFEST,
            bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
          },
        ],
      }
      return { targetDir, root: rootWithManifest }
    })
    if (new Set(targets.map((item) => item.targetDir)).size !== targets.length) {
      throw new ImportError({
        reason: "duplicate_identity",
        message: "Skill import contains duplicate identities",
      })
    }

    return withSkillCatalogMutation(() =>
      withSkillSourceMutations(
        targets.map((item) => item.targetDir),
        async () => {
          await Config.state.reset()
          await resetInstalledDiscoveryState()
          const discovered = await Skill.all()
          for (const { targetDir, root } of targets) {
            const existing = discovered.find((definition) => definition.name === root.info.name)
            const targetSkillFile = path.join(path.resolve(targetDir), "SKILL.md")
            if (existing && !sameConfiguredSkillPath(existing.location, targetSkillFile)) {
              throw new Skill.InvalidError({
                path: targetSkillFile,
                message: `Skill name ${JSON.stringify(root.info.name)} is already defined by ${existing.location}.`,
              })
            }
          }
          await replaceSkillDirectories(
            targets,
            false,
            input.policy
              ? {
                  kind: "policy",
                  names: targets.map((item) => item.root.info.name),
                  policy: input.policy,
                  projectDirectory: Instance.directory,
                }
              : { kind: "none" },
          )
          const imported = targets.map(({ targetDir, root }) => ({
            name: root.info.name,
            source: path.join(targetDir, "SKILL.md"),
          }))
          await Config.state.reset()
          await resetInstalledDiscoveryState()
          return {
            name: imported[0]!.name,
            source: imported[0]!.source,
            kind: "path" as const,
            names: imported.map((item) => item.name),
            sources: imported.map((item) => item.source),
          }
        },
      ),
    )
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
      const nextPatch: Config.ProjectMergePatch = {}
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
    const inProject = <T>(directory: string, fn: () => Promise<T>) =>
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

  export async function remove(raw: z.input<typeof RemoveInput>) {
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
    const source = projectImportDir ?? rawSource
    if (!remote && !marketID && input.kind !== "git" && Filesystem.contains(managedRoot(), source)) {
      throw new SkillOwnershipError(source)
    }

    return withSkillCatalogMutation(() =>
      withSkillSourceMutation(source, async () => {
        const ownedDirectory = Boolean(projectImportDir || marketID || input.kind === "git")
        const exists = ownedDirectory && await assertPhysicalSkillPath(source)
        const verifyOwner = async () => {
          if (input.kind === "git") return assertInstallationTarget(source, normalizeGit(input.source), "git_install", true)
          if (marketID) await assertMarketTargetOwnership(source, marketID)
          if (!(await assertPhysicalSkillPath(path.join(source, "SKILL.md"), true))) throw new SkillOwnershipError(source)
          const definitions = await validateSkillDirectory(source)
          const name = definitions[0]?.name
          if (!name || definitions.length !== 1 || (projectImportDir && path.basename(source) !== slug(name))) {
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

        if (exists) {
          await verifyOwner()
          await rm(source, { recursive: true, force: false })
        }
        if (!removedFromGlobal && !exists) return false
        await Config.state.resetAll()
        await resetInstalledDiscoveryState()
        return true
      }),
    )
  }

  export async function setPolicy(raw: z.input<typeof PolicyInput>) {
    const input = PolicyInput.parse(raw)
    await patchGlobal((next) => {
      applyPolicyToConfig(next, [input.name], input.action)
    })
    return true
  }

  export async function update(raw: z.input<typeof UpdateInput>) {
    const input = UpdateInput.parse(raw)
    return withSkillCatalogMutation(() => updateLocked(input))
  }

  export const SelectionError = NamedError.create(
    "SkillSelectionError",
    z.object({
      name: z.string(),
      reason: z.enum(["not_installed", "builtin_update_unavailable", "not_writable"]),
      message: z.string(),
    }),
  )

  async function updateLocked(input: z.output<typeof UpdateInput>) {
    const item = (await installed()).find((candidate) => candidate.name === input.name)
    if (!item) {
      throw new SelectionError({
        name: input.name,
        reason: "not_installed",
        message: `Skill is not installed: ${input.name}`,
      })
    }

    if (input.source === "builtin") {
      if (!item.builtin || !Skill.hasBuiltin(input.name)) {
        throw new SelectionError({
          name: input.name,
          reason: "builtin_update_unavailable",
          message: `Built-in Skill update not found: ${input.name}`,
        })
      }
      const location = await Skill.refreshBuiltin(input.name)
      await resetInstalledDiscoveryState()
      return UpdateResult.parse({ name: input.name, source: input.source, location })
    }

    if (item.builtin || !item.writable || !item.dir) {
      throw new SelectionError({
        name: input.name,
        reason: "not_writable",
        message: `Skill is not writable for server update: ${input.name}`,
      })
    }
    const itemDir = item.dir
    return withSkillSourceMutation(itemDir, async () => {
      const archive = await PackageUpdateClient.fetchArchive({ kind: "skill", identity: input.name })
      const roots = await Bundles.readImportSkillRoots({
        filename: `${input.name}.zip`,
        archiveBase64: Buffer.from(archive.bytes).toString("base64"),
      })
      if (roots.length !== 1 || roots[0]!.info.name !== input.name) {
        const identities = roots.map((root) => root.info.name).join(", ") || "none"
        throw new Error(`Skill update must contain exactly ${JSON.stringify(input.name)}; received ${identities}`)
      }
      await replaceSkillDirectory(itemDir, roots[0]!)
      await Config.state.reset()
      await resetInstalledDiscoveryState()
      return UpdateResult.parse({
        name: input.name,
        source: input.source,
        version: archive.version,
        location: path.join(itemDir, "SKILL.md"),
      })
    })
  }
}

async function installedMarketIDs() {
  const config = await Config.getGlobal()
  const result = new Set<string>()
  for (const configured of config.skills?.paths ?? []) {
    const dir = resolveGlobalConfiguredPath(configured)
    if (!dir || !Filesystem.contains(SkillManager.managedRoot(), dir) || !(await Filesystem.isDir(dir))) continue
    const manifest = await readManifest(dir, SkillManager.managedRoot())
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

export function managedGitRepository(value: string) {
  const source = normalizeGit(value)
  return { source, target: managedGitTarget(source) }
}
