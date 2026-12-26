import { archiveBudget, normalizeArchiveEntry, validateArchiveInventory } from "@/util/bounded-zip"
import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import { mkdir, rename, rm } from "fs/promises"
import { NamedError } from "@opencorvus-ai/util/error"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import path from "path"
import z from "zod"
import { Config } from "@/config/config"
import { ConfigMarkdown } from "@/config/markdown"
import { Global } from "@/global"
import { CapabilityRules } from "@/capability/rules"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { gitProcessArgs } from "@/util/git"
import { Process } from "@/util/process"
import { Discovery } from "./discovery"
import { SkillNameSchema } from "./name"
import { Skill } from "./skill"
import { which } from "@/util/which"
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { PackageUpdateClient } from "@/package-update/client"
import { withSkillCatalogMutation, withSkillSourceMutation, withSkillSourceMutations } from "./reference-lock"
import { SkillMarket } from "./market"
import { SkillCatalogConfigurationEffect, SkillReplacementPublication } from "./replacement-publication"
import { SkillReadDiagnostics } from "./read-diagnostics"
import {
  MANIFEST,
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
  assertCatalogOwner,
  withCatalogCallback,
  recoverOpenSkillReplacement,
  withCatalogMutationOwner as withCatalogMutationOwnerImpl,
  hasCatalogOwner as hasCatalogOwnerImpl,
  withCatalogProjection as withCatalogProjectionImpl,
} from "./publication-owner"
import {
  type SkillReplacementCut,
  setReplacementCutHook,
  replacementCut,
  SkillDirectoryError,
  resolveGlobalConfiguredPath,
  dedupe,
  normalizeGit,
  slug,
  managedGitTarget,
  verifyGitRemote,
  validateSkillDirectory,
  patchGlobal,
  applyPolicyToConfig,
  skillTreeState,
  stateHasDigest,
  replacementStaging,
  replacementBackup,
  globalConfigRevision,
  readConfigurationEffect,
  convergeSkillReplacement,
} from "./publication-recovery"

export namespace SkillManager {
  /** Test-only process-death injection for exact catalog publication cuts. */
  export namespace ReplacementTestHooks {
    export function setCutHook(hook?: (cut: SkillReplacementCut, targetIndex?: number) => void | Promise<void>): void {
      setReplacementCutHook(hook)
    }
  }

  export const Policy = CapabilityRules.Action
  export const Trust = z.enum(["builtin", "official", "curated", "community", "local", "external", "unknown"])
  export const Risk = z.object({
    level: z.enum(["low", "medium", "high"]),
    has_scripts: z.boolean(),
    has_agents: z.boolean(),
    has_references: z.boolean(),
    has_templates: z.boolean(),
  })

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

  export const MarketProvider = SkillMarket.Provider
  export const MarketSearchInput = SkillMarket.SearchInput

  export const MarketEntry = z.discriminatedUnion("source_type", [
    SkillMarket.Candidate.options[0].extend({ installed: z.boolean() }),
    SkillMarket.Candidate.options[1].extend({ installed: z.boolean() }),
  ])

  export const MarketDetail = z
    .object({
      id: z.string(),
      skill_id: z.string(),
      name: SkillNameSchema,
      description: z.string(),
      source: z.string(),
      homepage: z.string().url(),
      repository: z.string().url(),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      upstream_hash: z.string().optional(),
      files: z.object({ path: z.string(), size: z.number().int().nonnegative() }).array(),
      trust: Trust,
      risk: Risk,
      recommended_policy: Policy,
      installed: z.boolean(),
    })
    .strict()

  export const MarketInstallInput = z
    .object({
      id: SkillMarket.CatalogIdentity,
      expected_hash: z.string().regex(/^[a-f0-9]{64}$/),
      policy: Policy.optional(),
    })
    .strict()

  export const MarketInspectInput = z.object({ id: SkillMarket.CatalogIdentity }).strict()

  export const MarketInstallResult = z
    .object({
      id: z.string(),
      name: SkillNameSchema,
      source: z.string(),
      path: z.string(),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      policy: Policy,
      available: z.literal("next_turn"),
    })
    .strict()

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

  export const ImportBundleFile = z
    .object({
      path: z.string().min(1),
      content: z.string().optional(),
      contentBase64: z.string().optional(),
    })
    .refine((item) => item.content !== undefined || item.contentBase64 !== undefined, {
      message: "Import file requires content or contentBase64",
    })

  export const ImportFileInput = z
    .object({
      filename: z.string().min(1).optional(),
      content: z.string().optional(),
      sourceName: z.string().min(1).optional(),
      files: ImportBundleFile.array().optional(),
      archiveBase64: z.string().optional(),
      policy: Policy.optional(),
    })
    .refine((input) => input.content !== undefined || input.files?.length || input.archiveBase64, {
      message: "Import requires a SKILL.md file, a directory file list, or a zip archive",
    })

  export const RemoveInput = z.object({
    source: z.string().min(1),
    kind: z.enum(["path", "url", "git", "market"]).optional(),
  })

  export const PolicyInput = z.object({
    name: z.string().min(1),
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
    const inspected = await inspectMarketBundle(input.id)
    const installedIDs = await installedMarketIDs()
    return MarketDetail.parse({ ...inspected.detail, installed: installedIDs.has(inspected.detail.id) })
  }

  export async function installMarket(raw: z.input<typeof MarketInstallInput>) {
    const input = MarketInstallInput.parse(raw)
    const identity = SkillMarket.repositoryIdentity(input.id)
    const target = managedMarketTarget(identity.id)
    return withSkillCatalogMutation(() =>
      withSkillSourceMutation(`market:${identity.id}`, async () => {
        const inspected = await inspectMarketBundle(identity.id)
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
    const global = await SkillReadDiagnostics.phase("inventory.config", () => Config.getGlobal())
    const paths = global.skills?.paths ?? []
    const current = await installedInventoryState.peek(Instance.directory)
    if (current && (current.catalog !== catalog || !isDeepStrictEqual(current.paths, paths))) {
      await SkillReadDiagnostics.phase("catalog.inventory-reset", () => installedInventoryState.reset())
    }
    const rules = CapabilityRules.fromConfig({ skill: global.skill_policy ?? {} })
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

  export async function install(raw: z.input<typeof InstallInput>) {
    const { kind, value, policy } = InstallInput.parse(raw)
    const repository = kind === "git" ? managedGitRepository(value) : undefined
    const source = repository?.source ?? (kind === "url" ? Discovery.normalizeSource(value) : resolveSource(value))
    const target = repository?.target ?? source
    return withSkillCatalogMutation(() =>
      withSkillSourceMutation(target, async () => {
        if (kind === "git") {
          await replaceSkillDirectories([{ targetDir: target, repository: source, policy }])
          return { source, path: target, kind }
        }
        const definitions = await installDefinitions(kind, source, target)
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
      const pulled = await Discovery.pull(source)
      if (pulled.length === 0) throw new Error(`No skills discovered from ${source}`)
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
    const skillRoots = await readImportSkillRoots(input)
    const targets = skillRoots.map((root) => {
      const dirName = slug(root.info.name)
      if (!dirName) throw new Error(`Invalid skill name: ${root.info.name}`)
      const targetDir = path.join(projectConfigDir, "skill", dirName)
      if (!Filesystem.contains(projectConfigDir, targetDir)) {
        throw new Error(`Refusing to write skill outside project config directory: ${root.info.name}`)
      }
      return { targetDir, root }
    })
    if (new Set(targets.map((item) => item.targetDir)).size !== targets.length) {
      throw new Error("Skill import contains duplicate identities")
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
            if (existing && path.resolve(existing.location) !== targetSkillFile) {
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
    const relative = path.relative(projectSkillRoot, normalized)
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined
    const topSegment = relative.split(/[\\/]/)[0]
    if (!topSegment) return undefined
    return path.join(projectSkillRoot, topSegment)
  }

  async function pruneRemovedSkillMounts(removedNames: ReadonlySet<string>): Promise<void> {
    if (removedNames.size === 0 || !Instance.current()) return
    const refsToRemove = new Set([...removedNames].map((name) => `default/skill/${name}`))
    const current = await Config.get()
    const mounts = current.skill_mounts
    if (!mounts) return
    let hasMatch = false
    for (const squadMounts of Object.values(mounts)) {
      for (const agentMounts of Object.values(squadMounts ?? {})) {
        for (const ref of Object.keys(agentMounts ?? {})) {
          if (refsToRemove.has(ref)) {
            hasMatch = true
            break
          }
        }
      }
    }
    if (!hasMatch) return
    await Config.updateProjectPatchAtomic((currentProject) => {
      const existing = currentProject.skill_mounts
      if (!existing) return {}
      const patch: Record<string, Record<string, Record<string, null>>> = {}
      for (const [squadID, squadMounts] of Object.entries(existing)) {
        for (const [agentID, agentMounts] of Object.entries(squadMounts ?? {})) {
          for (const ref of Object.keys(agentMounts ?? {})) {
            if (!refsToRemove.has(ref)) continue
            patch[squadID] ??= {}
            patch[squadID][agentID] ??= {}
            patch[squadID][agentID][ref] = null
          }
        }
      }
      return Object.keys(patch).length > 0 ? { skill_mounts: patch } : {}
    })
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

    return withSkillCatalogMutation(() =>
      withSkillSourceMutation(source, async () => {
        if (marketID) await assertMarketTargetOwnership(source, marketID)
        if (input.kind === "git" && (await Filesystem.isDir(source))) await verifyGitRemote(source, normalizeGit(input.source))
        const resolvePath = input.kind === "market" || input.kind === "git" ? resolveGlobalConfiguredPath : resolveSource
        const matchesPath = (value: string) =>
          !remote && (resolvePath(value) === rawSource || resolvePath(value) === source)
        const matchesUrl = (value: string) =>
          (remote || !input.kind) && (value === input.source || (url !== undefined && configuredUrl(value) === url))

        const beforeSkills = await Skill.all().catch(() => [] as Skill.Info[])
        const removedSkillNames = new Set(
          beforeSkills
            .filter((item) => {
              if (remote) return false
              const loc = path.resolve(item.location)
              return Filesystem.contains(source, loc) || loc === path.resolve(rawSource)
            })
            .map((item) => item.name),
        )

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

        let removedFromDisk = false
        if (!remote && Filesystem.contains(managedRoot(), source)) {
          if (await Filesystem.exists(source)) {
            await rm(source, { recursive: true, force: true })
            removedFromDisk = true
          }
        } else if (projectImportDir && (await Filesystem.exists(projectImportDir))) {
          await rm(projectImportDir, { recursive: true, force: true })
          removedFromDisk = true
        }

        if (!removedFromGlobal && !removedFromDisk) {
          return false
        }

        await Config.state.resetAll()
        await resetInstalledDiscoveryState()
        const afterSkills = await Skill.all().catch(() => [] as Skill.Info[])
        const remainingNames = new Set(afterSkills.map((item) => item.name))
        const genuinelyRemoved = new Set([...removedSkillNames].filter((name) => !remainingNames.has(name)))
        await pruneRemovedSkillMounts(genuinelyRemoved)
        if (genuinelyRemoved.size > 0) {
          await Config.state.resetAll()
          await resetInstalledDiscoveryState()
        }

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

  async function updateLocked(input: z.output<typeof UpdateInput>) {
    const item = (await installed()).find((candidate) => candidate.name === input.name)
    if (!item) throw new Error(`Skill is not installed: ${input.name}`)

    if (input.source === "builtin") {
      if (!item.builtin || !Skill.hasBuiltin(input.name)) {
        throw new Error(`Built-in Skill update not found: ${input.name}`)
      }
      const location = await Skill.refreshBuiltin(input.name)
      await resetInstalledDiscoveryState()
      return UpdateResult.parse({ name: input.name, source: input.source, location })
    }

    if (item.builtin || !item.writable || !item.dir) {
      throw new Error(`Skill is not writable for server update: ${input.name}`)
    }
    const itemDir = item.dir
    return withSkillSourceMutation(itemDir, async () => {
      const archive = await PackageUpdateClient.fetchArchive({ kind: "skill", identity: input.name })
      const roots = await readImportSkillRoots({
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
    if (!dir || path.resolve(dir) === path.resolve(target) || !(await Filesystem.isDir(dir))) continue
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

async function inspectMarketBundle(rawID: string) {
  const identity = SkillMarket.repositoryIdentity(rawID)
  const bundle = await SkillMarket.download(identity.id)
  try {
    const roots = await readImportSkillRoots({
      sourceName: identity.id,
      files: bundle.files.map((file) => ({ path: file.path, content: file.content })),
    })
    if (roots.length !== 1) throw new Error(`Skill Market bundle must define exactly one Skill: ${identity.id}`)
    const root = roots[0]!
    const repository = `https://github.com/${identity.source}`
    const trust = trustForSource(repository)
    const risk = riskForMarketFiles(root.files, trust)
    return {
      root,
      detail: {
        id: identity.id,
        skill_id: identity.skillID,
        name: root.info.name,
        description: root.info.description,
        source: identity.source,
        homepage: `${SkillMarket.ORIGIN}/${identity.id}`,
        repository,
        hash: bundle.hash,
        upstream_hash: bundle.upstream_hash,
        files: bundle.files.map((file) => ({ path: file.path, size: Buffer.byteLength(file.content, "utf8") })),
        trust,
        risk,
        recommended_policy: recommendedPolicy(trust, risk),
      },
    }
  } catch (error) {
    throw SkillMarket.invalidBundleError(identity.id, error)
  }
}

function riskForMarketFiles(
  files: readonly ParsedSkillRoot["files"][number][],
  trust: z.infer<typeof SkillManager.Trust>,
) {
  const paths = files.map((file) => file.relativePath.toLowerCase())
  const inDirectory = (names: readonly string[]) =>
    paths.some((file) => names.some((name) => file === name || file.startsWith(`${name}/`)))
  const hasScripts = inDirectory(["script", "scripts"])
  const hasAgents = inDirectory(["agent", "agents"])
  const hasReferences = inDirectory(["reference", "references"])
  const hasTemplates = inDirectory(["template", "templates", "asset", "assets"])
  const level = hasScripts
    ? "high"
    : trust === "community" || trust === "unknown" || trust === "external"
      ? "medium"
      : hasAgents || hasReferences
        ? "medium"
        : "low"
  return {
    level,
    has_scripts: hasScripts,
    has_agents: hasAgents,
    has_references: hasReferences,
    has_templates: hasTemplates,
  } as const
}

function managedMarketTarget(rawID: string) {
  const identity = SkillMarket.repositoryIdentity(rawID)
  const root = path.join(SkillManager.managedRoot(), SkillMarket.ID)
  const target = path.resolve(root, identity.owner, identity.repository, identity.skillID)
  if (target === path.resolve(root) || !Filesystem.contains(root, target)) {
    throw new Error(`Invalid Skill Market target identity: ${rawID}`)
  }
  return target
}

async function assertMarketTargetOwnership(target: string, expectedID: string) {
  if (!(await Filesystem.isDir(target))) return
  const manifest = await Filesystem.readJson<{
    kind?: string
    market_id?: string
  }>(path.join(target, MANIFEST)).catch(() => undefined)
  let observedID: string | undefined
  if (manifest?.kind === "market" && manifest.market_id) {
    try {
      observedID = SkillMarket.Identity.parse(manifest.market_id).toLowerCase()
    } catch {
      observedID = undefined
    }
  }
  if (observedID !== expectedID) {
    throw new Error(
      `Skill Market target ownership mismatch: expected ${expectedID}, received ${observedID ?? "unowned"}`,
    )
  }
}

export function managedGitRepository(value: string) {
  const source = normalizeGit(value)
  return { source, target: managedGitTarget(source) }
}

async function stageGitRepository(source: string, staging: string) {
  const git = which("git")
  if (!git) throw new Error("git is required to install skills from repositories")
  await Process.runHost(gitProcessArgs(["clone", "--no-local", "--depth", "1", "--", source, staging], git))
  await verifyGitRemote(staging, source)
  const definitions = await validateSkillDirectory(staging)
  await Filesystem.writeJson(path.join(staging, MANIFEST), { kind: "git", source, installed_at: Date.now() })
  return definitions.map((definition) => definition.name)
}

type SkillImportFileInput = z.infer<typeof SkillManager.ImportBundleFile>
type NormalizedSkillFile = {
  path: string
  bytes: Uint8Array
}
type ParsedSkillRoot = {
  info: Pick<z.infer<typeof Skill.Info>, "name" | "description" | "platforms" | "required_tools">
  files: Array<{
    sourcePath: string
    relativePath: string
    bytes: Uint8Array
  }>
}

async function replaceSkillDirectory(targetDir: string, root: ParsedSkillRoot) {
  await replaceSkillDirectories([{ targetDir, root }], true)
}

async function replaceSkillDirectories(
  entries: readonly (
    | { targetDir: string; root: ParsedSkillRoot }
    | { targetDir: string; repository: string; policy?: z.infer<typeof SkillManager.Policy> }
  )[],
  requireExisting = false,
  configuration: SkillCatalogConfigurationEffect = { kind: "none" },
) {
  return withCatalogCallback(async () => {
    await recoverOpenSkillReplacement()
    const operationID = randomUUID()
    const replacements: SkillReplacementPublication.Target[] = []
    const preparedScratch: string[] = []
    try {
      for (const [index, entry] of entries.entries()) {
        const target = path.resolve(entry.targetDir)
        const parent = path.dirname(target)
        await mkdir(parent, { recursive: true })
        const staging = replacementStaging(target, operationID, index)
        const backup = replacementBackup(target, operationID, index)
        const before = await skillTreeState(target)
        if (requireExisting && before.kind === "absent") {
          throw new Error(`Skill update target is not a regular directory: ${target}`)
        }
        await mkdir(staging, { recursive: false })
        preparedScratch.push(staging)
        let name: string
        if ("repository" in entry) {
          const source = entry.repository
          if (before.kind === "directory") await verifyGitRemote(target, source)
          const names = await stageGitRepository(source, staging)
          configuration = {
            kind: "git_install",
            source,
            target,
            names,
            ...(entry.policy ? { policy: entry.policy } : {}),
          }
          name = source
        } else {
          const { root } = entry
          name = root.info.name
          if (before.kind === "directory") {
            const definitions = await validateSkillDirectory(target)
            if (definitions.length !== 1 || definitions[0]!.name !== root.info.name) {
              throw new Error(`Skill import target identity differs from ${JSON.stringify(root.info.name)}`)
            }
          }
          for (const file of root.files) {
            const destination = path.join(staging, ...file.relativePath.split("/"))
            if (!Filesystem.contains(staging, destination)) {
              throw new Error(`Skill update file escapes staging directory: ${file.relativePath}`)
            }
            await Filesystem.write(destination, file.bytes)
          }
          const definitions = await validateSkillDirectory(staging)
          if (definitions.length !== 1 || definitions[0]!.name !== root.info.name) {
            throw new Error(`Skill update staging identity changed: ${root.info.name}`)
          }
        }
        replacements.push({
          target,
          staging,
          backup,
          name,
          beforeDigest: before.kind === "directory" ? before.digest : null,
          afterDigest: await SkillReplacementPublication.digest(staging),
        })
      }
      await SkillReplacementPublication.record({
        operationID,
        timeCreated: Date.now(),
        targets: replacements,
        requireExisting,
        configuration: SkillCatalogConfigurationEffect.parse(configuration),
        globalConfigBeforeRevision: await globalConfigRevision(),
        configurationBefore: (await readConfigurationEffect(configuration)).scope,
      })
      await replacementCut("intent-published")
    } catch (error) {
      await Promise.all(preparedScratch.map((staging) => rm(staging, { recursive: true, force: true })))
      throw error
    }

    try {
      for (const [index, replacement] of replacements.entries()) {
        if (!stateHasDigest(await skillTreeState(replacement.target), replacement.beforeDigest)) {
          throw new Error("Skill target changed while preparing its replacement")
        }
        if (replacement.beforeDigest !== null) {
          assertCatalogOwner()
          await rename(replacement.target, replacement.backup)
          await replacementCut("target-backed-up", index)
        }
        assertCatalogOwner()
        await rename(replacement.staging, replacement.target)
        await replacementCut("target-installed", index)
      }
      const entry = await SkillReplacementPublication.open()
      if (!entry || entry.operationID !== operationID) {
        throw new Error(`Skill replacement lost its exact durable occurrence ${operationID}`)
      }
      await convergeSkillReplacement(entry)
    } catch (error) {
      const entry = await SkillReplacementPublication.open()
      if (!entry || entry.operationID !== operationID) throw error
      const outcome = await convergeSkillReplacement(entry).catch((recoveryError) => {
        throw new AggregateError([error, recoveryError], "Skill replacement and recovery both failed", {
          cause: error,
        })
      })
      if (outcome === "backward" || error instanceof Config.GlobalConfigCommittedReconcileError) throw error
    }
  })
}

async function readImportSkillRoots(input: z.infer<typeof SkillManager.ImportFileInput>): Promise<ParsedSkillRoot[]> {
  const files = input.archiveBase64
    ? await readZipSkillFiles(input.filename ?? input.sourceName ?? "skill.zip", input.archiveBase64)
    : input.files?.length
      ? input.files
      : [
          {
            path: input.filename ?? "SKILL.md",
            content: input.content ?? "",
          },
        ]
  return parseSkillRoots(normalizeBundleFiles(files))
}

async function readZipSkillFiles(filename: string, archiveBase64: string): Promise<SkillImportFileInput[]> {
  const limits = EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS
  if (archiveBase64.length > limits.base64Characters) throw new Error("Skill archive base64 payload exceeds limit")
  const archive = Uint8Array.from(Buffer.from(archiveBase64, "base64"))
  if (archive.byteLength > limits.archiveBytes) throw new Error("Skill archive exceeds compressed byte limit")
  const readEntry = archiveBudget("Skill archive", limits)
  const reader = new ZipReader(new Uint8ArrayReader(archive))
  try {
    const entries = await reader.getEntries()
    if (entries.length > limits.entries) throw new Error("Skill archive entry count exceeds limit")
    const files: SkillImportFileInput[] = []
    for (const entry of entries) {
      if (entry.directory) continue
      const data = await readEntry(entry, entry.filename)
      files.push({
        path: entry.filename,
        contentBase64: data.toString("base64"),
      })
    }
    if (files.length === 0) throw new Error(`No files found in ${filename}`)
    return files
  } finally {
    await reader.close()
  }
}

function normalizeBundleFiles(files: SkillImportFileInput[]): NormalizedSkillFile[] {
  return validateArchiveInventory(
    files.map((file) => {
      const relativePath = normalizeArchiveEntry(file.path, "skill import")
      return {
        path: relativePath,
        bytes:
          file.contentBase64 !== undefined
            ? Uint8Array.from(Buffer.from(file.contentBase64, "base64"))
            : new TextEncoder().encode(file.content ?? ""),
      }
    }),
    "skill import",
  )
}

function parseSkillRoots(files: NormalizedSkillFile[]): ParsedSkillRoot[] {
  const skillFiles = files.filter((file) => path.posix.basename(file.path).toLowerCase() === "skill.md")
  if (skillFiles.length === 0) {
    throw new Error("No SKILL.md files found in dropped skill source")
  }

  return skillFiles.map((skillFile) => {
    const rootPath = path.posix.dirname(skillFile.path)
    const root = rootPath === "." ? "" : rootPath
    const siblingSkillRoots = skillFiles
      .filter((file) => file.path !== skillFile.path)
      .map((file) => {
        const dir = path.posix.dirname(file.path)
        return dir === "." ? "" : dir
      })
      .filter(Boolean)
    const parsed = ConfigMarkdown.parseText(new TextDecoder().decode(skillFile.bytes), skillFile.path)
    const definition = Skill.parseDefinition(parsed.data, skillFile.path)
    const info = {
      name: definition.name,
      description: definition.description,
      platforms: definition.platforms,
      required_tools: definition.required_tools,
    }
    const rootFiles = files
      .filter((file) => {
        if (root) return file.path === root || file.path.startsWith(`${root}/`)
        if (skillFiles.length === 1) return true
        return !siblingSkillRoots.some((siblingRoot) => file.path.startsWith(`${siblingRoot}/`))
      })
      .map((file) => ({
        sourcePath: file.path,
        relativePath: root ? file.path.slice(root.length + 1) : file.path,
        bytes: file.bytes,
      }))
      .filter((file) => file.relativePath)
    return { info, files: rootFiles }
  })
}
