import { createSkillSources } from "./manager-sources"
import * as Bundles from "./manager-bundles"
import { type ParsedSkillRoot, replaceSkillDirectories, replaceSkillDirectory } from "./manager-replacement"
import { NamedError } from "@opencorvus-ai/util/error"
import { HTTPException } from "hono/http-exception"
import { badRequestBody } from "@/server/error"
import { isDeepStrictEqual } from "node:util"
import path from "path"
import z from "zod"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { CapabilityRules } from "@/capability/rules"
import { Instance } from "@/project/instance"
import { registeredDirectories } from "@/project/project-registry"
import { Filesystem } from "@/util/filesystem"
import { Discovery } from "./discovery"
import { SkillNameSchema } from "./name"
import { Skill } from "./skill"
import { PackageUpdateClient } from "@/package-update/client"
import { withSkillCatalogMutation, withSkillSourceMutation, withSkillSourceMutations } from "./reference-lock"
import { SkillMarket } from "./market"
import { SkillReadDiagnostics } from "./read-diagnostics"
import { recommendedPolicy, skillAdmission } from "./eligibility"
import {
  MANIFEST,
  SkillOwnershipError,
  assertPhysicalSkillPath,
  resolveSource,
  trustForSource,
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
  IMPORT_DIRECTORY_VERSION,
  migrateProjectSkillDirectories,
  importedSkillDirectoryName,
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

  export const InstallInput = z
    .object({
      kind: z.enum(["path", "url", "git"]),
      value: z.string().min(1),
      policy: Policy.optional(),
    })
    .strict()

  export const LocalSourceError = NamedError.create(
    "SkillLocalSourceError",
    z.object({
      path: z.string(),
      reason: z.enum(["missing_directory", "not_directory", "empty_directory"]),
      message: z.string(),
    }),
  )

  export const RemoveInput = z
    .object({
      source: z.string().min(1),
      kind: z.enum(["path", "url", "git", "market"]).optional(),
    })
    .strict()

  const sources = createSkillSources<Config.Info, z.input<typeof RemoveInput>>({
    Config, Instance, Skill, Discovery, SkillDirectoryError, SkillOwnershipError, LocalSourceError, RemoveInput,
    validateGitSource, validateSkillDirectory, registeredDirectories, resolveSource, resolveGlobalConfiguredPath,
    sameConfiguredSkillPath, assertInstallationTarget, assertMarketTargetOwnership, assertPhysicalSkillPath,
    normalizeGit, managedGitTarget, managedMarketTarget, managedRoot: managedRootImpl, importedSkillDirectoryName,
    migrateProjectSkillDirectories, readManifest, patchGlobal,
    withSkillSourceMutation, withSkillCatalogMutation, resetInstalledDiscoveryState,
  })
  export const { refineInstallSource, remove } = sources
  const { installedMarketIDs, configuredGlobalSkillDefinition, installDefinitions, configuredUrl } = sources

  export const PolicyInput = z
    .object({
      name: SkillNameSchema,
      action: Policy,
    })
    .strict()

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
          const message = `Skill Market bundle changed after inspection: expected ${input.expected_hash}, received ${inspected.detail.hash}`
          const body = badRequestBody(message, [{ code: "skill_market_hash_mismatch", path: ["expected_hash"], message }])
          throw new HTTPException(400, { message, res: Response.json(body, { status: 400 }) })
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
        policy: skillAdmission(skill, rules),
      })),
    )
  }

  export async function installedCatalogSnapshot(): Promise<{
    revision: string
    skills: readonly Installed[]
  }> {
    return withCatalogMutationOwnerImpl(async () => {
      await migrateProjectSkillDirectories()
      return Skill.withCatalogState(async (catalog) =>
        Object.freeze({
          revision: catalog.publicationRevision,
          skills: Object.freeze(await installedForCatalog(catalog)),
        }),
      )
    })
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
        const seenIncomingNames = new Set<string>()
        for (const definition of definitions) {
          if (seenIncomingNames.has(definition.name)) {
            throw new Skill.InvalidError({
              path: target,
              message: `Skill name ${JSON.stringify(definition.name)} is defined more than once in ${source}.`,
            })
          }
          seenIncomingNames.add(definition.name)
        }
        // Always reject unresolved duplicate explicit skill identities across
        // the calling project, all registered projects, and global config before
        // publishing globally, independent of whether a policy was passed.
        const catalog = Instance.current() ? await Skill.all() : undefined
        const currentIssues = Instance.current() ? await Skill.warnings() : []
        const currentDir = Instance.current()?.directory
        const registeredCatalogs: Skill.Info[][] = []
        const registeredIssues: Awaited<ReturnType<typeof Skill.warnings>>[] = []
        for (const directory of registeredDirectories()) {
          if (currentDir && Filesystem.normalizeForCompare(directory) === Filesystem.normalizeForCompare(currentDir)) {
            continue
          }
          try {
            const [skills, issues] = await Instance.provideProjectIdentity({
              directory,
              fn: async () => [await Skill.all(), await Skill.warnings()] as const,
            })
            registeredCatalogs.push(skills)
            registeredIssues.push(issues)
          } catch {
            // Skip inaccessible or unmounted historical project directories during preflight.
          }
        }
        const allIssues = [...currentIssues, ...registeredIssues.flat()]
        for (const { name } of definitions) {
          const owner =
            catalog?.find((skill) => skill.name === name) ??
            registeredCatalogs.flatMap((items) => items).find((skill) => skill.name === name)
          const duplicateIssue = allIssues.find(
            (issue) => issue.kind === "duplicate_explicit_skill" && issue.skillName === name,
          )
          const existing =
            owner?.location ?? duplicateIssue?.path ?? (await configuredGlobalSkillDefinition(name, target))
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

  export async function importFile(raw: z.input<typeof ImportFileInput>) {
    Config.assertProjectConfigWritable()
    const input = ImportFileInput.parse(raw)
    const projectConfigDir = Config.projectConfigDirectory()
    const skillRoots = await Bundles.readImportSkillRoots(input)
    const targets = skillRoots.map((root) => {
      const dirName = importedSkillDirectoryName(root.info.name)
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
        directory_version: IMPORT_DIRECTORY_VERSION,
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
      // A definition alone conveys no replacement authority over supporting files.
      const createOnly = root.files.every(file => file.relativePath === "SKILL.md" || file.relativePath === MANIFEST)
      return { targetDir, root: rootWithManifest, createOnly }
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
          await migrateProjectSkillDirectories()
          await Config.state.reset()
          await resetInstalledDiscoveryState()
          const discovered = await Skill.all()
          for (const { targetDir, root } of targets) {
            const existing = discovered.find((definition) => definition.name === root.info.name)
            const targetSkillFile = path.join(path.resolve(targetDir), "SKILL.md")
            if (existing && !sameConfiguredSkillPath(existing.location, targetSkillFile)) {
              throw new ImportError({
                reason: "duplicate_identity",
                name: root.info.name,
                existingSource: existing.location,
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

export function managedGitRepository(value: string) {
  const source = normalizeGit(value)
  return { source, target: managedGitTarget(source) }
}
