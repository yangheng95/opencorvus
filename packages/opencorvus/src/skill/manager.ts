import { archiveBudget, normalizeArchiveEntry, validateArchiveInventory } from "@/util/bounded-zip"
import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import { lstat, mkdir, readFile, rename, rm, stat } from "fs/promises"
import { NamedError } from "@opencorvus-ai/util/error"
import { createHash, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import path from "path"
import z from "zod"
import { Config } from "@/config/config"
import { ConfigMarkdown } from "@/config/markdown"
import { ConfigPaths } from "@/config/paths"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Global } from "@/global"
import { CapabilityRules } from "@/capability/rules"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { Glob } from "@/util/glob"
import { gitProcessArgs } from "@/util/git"
import { Process } from "@/util/process"
import { Discovery } from "./discovery"
import { SkillNameSchema } from "./name"
import { Skill } from "./skill"
import { isExternalSkillLocation } from "@/util/external-homes"
import { which } from "@/util/which"
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { PackageUpdateClient } from "@/package-update/client"
import { withSkillCatalogMutation, withSkillSourceMutation, withSkillSourceMutations } from "./reference-lock"
import { createInstanceState } from "@/project/instance-state"
import { Context } from "@/util/context"
import { SkillMarket } from "./market"
import { SkillCatalogConfigurationEffect, SkillReplacementPublication } from "./replacement-publication"
import { SkillReadDiagnostics } from "./read-diagnostics"
import type { DurablePublicationSubjectOwner } from "@opencorvus-ai/util/durable-publication"

const MANIFEST = ".opencorvus-skill-source.json"
const replacementContext = Context.create<DurablePublicationSubjectOwner>("skill-catalog-replacement")

async function withCatalogCallback<T>(run: (reentrant: boolean) => Promise<T>): Promise<T> {
  const inherited = replacementContext.tryUse()
  return SkillReplacementPublication.withCatalogOwner((owner) =>
    replacementContext.provide(owner, () => run(inherited?.isCurrent() === true)),
  )
}
type SkillReplacementCut =
  | "intent-published"
  | "target-backed-up"
  | "target-installed"
  | "catalog-published"
  | "configuration-published"
let replacementCutHook: ((cut: SkillReplacementCut, targetIndex?: number) => void | Promise<void>) | undefined

async function replacementCut(cut: SkillReplacementCut, targetIndex?: number) {
  await replacementCutHook?.(cut, targetIndex)
}

class SkillDirectoryError extends Error {
  constructor(
    readonly path: string,
    readonly reason: z.infer<typeof SkillManager.LocalSourceError.Schema>["data"]["reason"],
    message: string,
  ) {
    super(message)
  }
}

export namespace SkillManager {
  /** Test-only process-death injection for exact catalog publication cuts. */
  export namespace ReplacementTestHooks {
    export function setCutHook(hook?: (cut: SkillReplacementCut, targetIndex?: number) => void | Promise<void>): void {
      replacementCutHook = hook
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

  export function managedRoot() {
    return path.join(Global.Path.config, "skills-market")
  }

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

  type InventoryInput = { catalog: Awaited<ReturnType<typeof Skill.state>>; paths: string[] }
  const inventoryInput = Context.create<InventoryInput>("installed-skill-input")
  const installedInventoryState = createInstanceState(
    () =>
      SkillReadDiagnostics.initialize("inventory", async () => {
        const { catalog, paths } = inventoryInput.use()
        const configuredPaths = paths.map(resolveSource)
        const root = managedRoot()

        const entries = await SkillReadDiagnostics.phase("inventory.projection", () =>
          Promise.all(
            Object.values(catalog.skills).map(async (skill) => {
              const dir = skill.builtin || skill.bundle ? undefined : path.dirname(skill.location)
              const remoteSource = dir
                ? await SkillReadDiagnostics.aggregate("inventory.provenance", () =>
                    Discovery.publishedSnapshotSource(dir),
                  )
                : undefined
              const manifest = dir && !remoteSource
                ? await SkillReadDiagnostics.aggregate("inventory.manifest", () => readManifest(dir, root))
                : undefined
              const trust = trustFor(skill, remoteSource ?? manifest?.source)
              const risk = dir
                ? await riskFor(dir, trust)
                : skill.bundle
                  ? Skill.bundleRisk(skill.bundle)
                  : Skill.builtinRisk(skill.name)
              return {
                ...skill,
                dir,
                ...installationSource(skill, dir, configuredPaths, manifest, remoteSource),
                market_id: manifest?.kind === "market" ? manifest.market_id : undefined,
                market_hash: manifest?.kind === "market" ? manifest.hash : undefined,
                trust,
                risk,
                recommended_policy: recommendedPolicy(trust, risk),
                managed: !!dir && Filesystem.contains(root, dir),
                writable: skill.external_ecosystem === undefined && !remoteSource && !!dir && (await Filesystem.isDir(dir)),
              }
            }),
          ),
        )
        return { catalog, paths, entries }
      }),
    undefined,
    "installed-skill-inventory",
  )

  async function resetInstalledDiscoveryState() {
    await Skill.state.resetAll()
    await installedInventoryState.resetAll()
    const { CapabilityCatalogCache } = await import("@/capability/catalog")
    await CapabilityCatalogCache.invalidate("skill-manager")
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

  export async function refreshDiscoveryState() {
    Config.global.reset()
    await Config.state.resetAll()
    await resetInstalledDiscoveryState()
  }

  /** The global-config writer and Skill replacement share this exact lock
   * order: catalog owner, then config-file owner. Open replacement recovery
   * runs before a later global config mutation can inspect or change Skills. */
  export async function withCatalogMutationOwner<T>(mutate: () => Promise<T>): Promise<T> {
    return withCatalogCallback(async (reentrant) => {
      if (reentrant) return SkillReadDiagnostics.phase("catalog.reentrant", mutate)
      await SkillReadDiagnostics.phase("catalog.recovery", recoverOpenSkillReplacement)
      return mutate()
    })
  }

  /** Observe the inherited subject lease directly, including a still-active ancestor. */
  export function hasCatalogOwner(): boolean {
    return replacementContext.tryUse()?.isCurrent() === true
  }

  /** Converge the one cross-process Skill catalog publication and keep its
   * owner through the reader's complete filesystem/config projection. */
  export async function withCatalogProjection<T>(project: (revision: string) => Promise<T>): Promise<T> {
    return withCatalogCallback(async (reentrant) => {
      const read = async () => {
        if (!reentrant) await SkillReadDiagnostics.phase("catalog.recovery", recoverOpenSkillReplacement)
        const revision = await SkillReadDiagnostics.phase("catalog.revision", () => SkillReplacementPublication.revision())
        return project(revision)
      }
      return reentrant ? SkillReadDiagnostics.phase("catalog.reentrant", read) : read()
    })
  }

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

  export async function remove(raw: z.input<typeof RemoveInput>) {
    const input = RemoveInput.parse(raw)
    const marketID = input.kind === "market" ? SkillMarket.identity(input.source).id : undefined
    const url = input.kind === "url" || !input.kind ? configuredUrl(input.source) : undefined
    const remote = input.kind === "url" || url !== undefined
    const source = marketID
      ? managedMarketTarget(marketID)
      : input.kind === "git"
        ? managedGitTarget(normalizeGit(input.source))
        : remote
          ? url ?? input.source
          : resolveSource(input.source)

    return withSkillCatalogMutation(() =>
      withSkillSourceMutation(source, async () => {
        if (marketID) await assertMarketTargetOwnership(source, marketID)
        if (input.kind === "git" && await Filesystem.isDir(source)) await verifyGitRemote(source, normalizeGit(input.source))
        const resolvePath = input.kind === "market" || input.kind === "git" ? resolveGlobalConfiguredPath : resolveSource
        const matchesPath = (value: string) => !remote && resolvePath(value) === source
        const matchesUrl = (value: string) =>
          (remote || !input.kind) && (value === input.source || (url !== undefined && configuredUrl(value) === url))
        await patchGlobal((next) => {
          next.skills = next.skills || {}
          next.skills.paths = (next.skills.paths ?? []).filter((item) => !matchesPath(item))
          next.skills.urls = (next.skills.urls ?? []).filter((item) => !matchesUrl(item))
        })
        const effective = await Config.getGlobal()
        const stillConfigured =
          effective.skills?.paths?.some(matchesPath) || effective.skills?.urls?.some(matchesUrl)
        if (stillConfigured) {
          throw new Error(`Skill source is owned by a lower-priority global config file: ${input.source}`)
        }

        if (!remote && Filesystem.contains(managedRoot(), source)) {
          await rm(source, { recursive: true, force: true })
        }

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

function resolveGlobalConfiguredPath(configured: string) {
  const expanded = Filesystem.expandHomePrefix(configured, Global.Path.home)
  return path.isAbsolute(expanded) ? path.normalize(expanded) : undefined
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

function resolveSource(value: string) {
  const expanded = Filesystem.expandHomePrefix(value, Global.Path.home)
  return path.isAbsolute(expanded) ? expanded : path.resolve(Instance.directory, expanded)
}

function dedupe(list: string[]) {
  return [...new Set(list.filter(Boolean))]
}

function configuredUrl(value: string) {
  try {
    return Discovery.normalizeSource(value)
  } catch {
    // Discovery reports invalid entries. They can still be removed by their exact text.
    return undefined
  }
}

function normalizeGit(value: string) {
  const trimmed = value.trim()
  const scp = /^git@([^:/]+):(.+)$/.exec(trimmed)
  const source = scp
    ? "ssh://git@" + scp[1] + "/" + scp[2]
    : /^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?$/.test(trimmed)
      ? "https://github.com/" + trimmed
      : trimmed
  if (path.isAbsolute(source)) return path.resolve(source)
  const url = new URL(source)
  if (
    !["https:", "http:", "ssh:", "git:", "file:"].includes(url.protocol) ||
    url.password ||
    (url.username && url.protocol !== "ssh:") ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid Git skill repository URL")
  }
  url.pathname = url.pathname.replace(/\/+$/, "")
  if (url.hostname === "github.com") url.pathname = url.pathname.replace(/\.git$/i, "").toLowerCase() + ".git"
  return url.href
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

function slug(value: string) {
  return value
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/\.git$/i, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
}

function managedGitTarget(source: string) {
  const root = SkillManager.managedRoot()
  const digest = createHash("sha256").update(source).digest("hex")
  const name = slug(source).slice(0, 60) + "-" + digest
  if (
    !name ||
    name === "." ||
    name === ".." ||
    path.basename(name) !== name ||
    path.isAbsolute(name) ||
    path.win32.isAbsolute(name)
  ) {
    throw new Error(`Invalid git skill source slug: ${source}`)
  }
  const target = path.resolve(root, name)
  if (target === path.resolve(root) || !Filesystem.contains(root, target)) {
    throw new Error(`Invalid git skill source slug: ${source}`)
  }
  return target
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

async function verifyGitRemote(directory: string, source: string) {
  const git = which("git")
  if (!git) throw new Error("git is required to install skills from repositories")
  const metadata = await lstat(path.join(directory, ".git"))
  if (!metadata.isDirectory() || metadata.isSymbolicLink())
    throw new Error("Managed Skill checkout metadata is invalid")
  const result = await Process.runHost(
    gitProcessArgs(["-C", directory, "config", "--local", "--get-all", "remote.origin.url"], git),
  )
  const remote = result.stdout.toString().trim()
  if (remote.includes("\n") || normalizeGit(remote) !== source)
    throw new Error("Managed Skill repository origin differs from the requested repository")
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

async function validateSkillDirectory(dir: string): Promise<Skill.Definition[]> {
  const info = await stat(dir).catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "ENOENT") {
        throw new SkillDirectoryError(dir, "missing_directory", `Skill directory not found: ${dir}`)
      }
      if (error.code === "ENOTDIR") {
        throw new SkillDirectoryError(dir, "not_directory", `Skill source is not a directory: ${dir}`)
      }
    }
    throw error
  })
  if (!info.isDirectory()) {
    throw new SkillDirectoryError(dir, "not_directory", `Skill source is not a directory: ${dir}`)
  }
  const matches = await Glob.scan("**/SKILL.md", {
    cwd: dir,
    absolute: true,
    include: "file",
    dot: true,
    symlink: true,
  })
  if (matches.length === 0) {
    throw new SkillDirectoryError(dir, "empty_directory", `No SKILL.md files found in ${dir}`)
  }
  const definitions: Skill.Definition[] = []
  for (const file of matches.sort()) {
    const parsed = ConfigMarkdown.parseText(await Filesystem.readText(file), file)
    definitions.push(Skill.parseDefinition(parsed.data, file))
  }
  return definitions
}

async function patchGlobal(mutator: (next: Pick<Config.Source, "skills" | "skill_policy">) => void) {
  await updateGlobalConfigPatchAtomic((_effective, currentWritable) => {
    const next = structuredClone(currentWritable)
    mutator(next)
    return {
      skills: next.skills,
      skill_policy: next.skill_policy,
    }
  })
}

function applyPolicyToConfig(
  next: Pick<Config.Source, "skill_policy">,
  names: string[],
  policy: z.infer<typeof SkillManager.Policy>,
) {
  const table: Record<string, Config.PermissionAction> = { ...(next.skill_policy ?? {}) }
  for (const name of new Set(names)) {
    table[name] = policy
  }
  next.skill_policy = table
}

function installationSource(
  skill: Skill.Info,
  dir: string | undefined,
  configuredPaths: string[],
  manifest: Awaited<ReturnType<typeof readManifest>>,
  remoteSource?: string,
): Pick<SkillManager.Installed, "source_type" | "source"> {
  if (skill.location.startsWith("genome:")) return { source_type: "genome", source: skill.location }
  if (skill.bundle) return { source_type: "managed_git", source: skill.location }
  if (!dir) return { source_type: "builtin" }
  if (remoteSource) return { source_type: "config_url", source: remoteSource }
  const source = manifest?.source
  if (manifest?.kind === "market") return { source_type: "managed_market", source: manifest.market_id ?? source }
  if (manifest?.kind === "git") return { source_type: "managed_git", source }
  if (manifest?.kind === "url" && source) return { source_type: "config_url", source }
  if (Filesystem.contains(SkillManager.managedRoot(), dir)) return { source_type: "managed_git", source }
  const configured = configuredPaths.find((item) => Filesystem.contains(item, dir))
  if (configured) return { source_type: "config_path", source: configured }
  if (skill.external_ecosystem !== undefined || isExternalSkillLocation(dir)) {
    return { source_type: "external", source }
  }
  return { source_type: "unknown", source }
}

function trustFor(skill: Skill.Info, source?: string) {
  if (skill.builtin) return "builtin" as const
  if (skill.bundle) return "local" as const
  if (source !== undefined) return trustForSource(source)
  if (skill.external_ecosystem !== undefined || isExternalSkillLocation(skill.location)) {
    return "external" as const
  }
  if (skill.location !== "builtin") return "local" as const
  return "unknown" as const
}

const TRUSTED_GITHUB_REPOSITORIES: ReadonlyMap<string, "official"> = new Map([
  ["openai/skills", "official"],
  ["anthropics/skills", "official"],
] as const)

const TRUSTED_HTTPS_HOSTS: ReadonlyMap<string, "curated" | "community"> = new Map([
  ["skills.sh", "curated"],
  ["skillstore.io", "curated"],
  ["skills.pub", "community"],
] as const)

function trustForSource(source: string): z.infer<typeof SkillManager.Trust> {
  if (source !== source.trim()) return "unknown"

  const scp = /^git@github\.com:([a-z0-9_.-]+)\/([a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(source)
  if (scp) return trustForGitHubRepository(scp[1]!, scp[2]!)

  const authorityStart = source.indexOf("://") + 3
  const authorityEnd = [
    source.indexOf("/", authorityStart),
    source.indexOf("?", authorityStart),
    source.indexOf("#", authorityStart),
  ]
    .filter((index) => index !== -1)
    .sort((left, right) => left - right)[0]
  const authority = source.slice(authorityStart, authorityEnd)
  const exactGitHubSshAuthority = /^git@github\.com(?::22)?$/i.test(authority)
  if (source.includes("?") || source.includes("#") || (authority.includes("@") && !exactGitHubSshAuthority)) {
    return "unknown"
  }
  const rawPath = authorityEnd === undefined ? "" : source.slice(authorityEnd).split(/[?#]/, 1)[0]!
  try {
    if (rawPath.split("/").some((segment) => [".", ".."].includes(decodeURIComponent(segment)))) return "unknown"
  } catch {
    return "unknown"
  }

  let url: URL
  try {
    url = new URL(source)
  } catch {
    return "unknown"
  }
  if (url.password || url.search || url.hash) return "unknown"

  if (url.protocol === "ssh:") {
    if (url.username !== "git" || url.hostname.toLowerCase() !== "github.com" || (url.port && url.port !== "22")) {
      return "unknown"
    }
    const repository = githubRepositoryFromPath(url.pathname)
    return repository ? trustForGitHubRepository(repository.owner, repository.repo) : "unknown"
  }

  if (url.protocol !== "https:" || url.username || url.port) return "unknown"
  const hostname = url.hostname.toLowerCase()
  if (hostname === "github.com") {
    const repository = githubRepositoryFromPath(url.pathname)
    return repository ? trustForGitHubRepository(repository.owner, repository.repo) : "unknown"
  }
  return TRUSTED_HTTPS_HOSTS.get(hostname) ?? "unknown"
}

function githubRepositoryFromPath(pathname: string) {
  const match = /^\/([a-z0-9_.-]+)\/([a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(pathname)
  if (!match) return undefined
  return { owner: match[1]!, repo: match[2]! }
}

function trustForGitHubRepository(owner: string, repo: string): z.infer<typeof SkillManager.Trust> {
  return TRUSTED_GITHUB_REPOSITORIES.get(`${owner.toLowerCase()}/${repo.toLowerCase()}`) ?? "unknown"
}

async function riskFor(dir: string, trust: z.infer<typeof SkillManager.Trust>) {
  const [scripts, agents, references, templates] = await Promise.all([
    SkillReadDiagnostics.aggregate("risk.scripts", () =>
      Glob.scan("{script,scripts}/**/*", { cwd: dir, absolute: true, include: "file", dot: true, symlink: true }),
    ).catch(() => []),
    SkillReadDiagnostics.aggregate("risk.agents", () =>
      Glob.scan("{agent,agents}/**/*", { cwd: dir, absolute: true, include: "file", dot: true, symlink: true }),
    ).catch(() => []),
    SkillReadDiagnostics.aggregate("risk.references", () =>
      Glob.scan("{reference,references}/**/*", {
        cwd: dir,
        absolute: true,
        include: "file",
        dot: true,
        symlink: true,
      }),
    ).catch(() => []),
    SkillReadDiagnostics.aggregate("risk.templates", () =>
      Glob.scan("{template,templates,asset,assets}/**/*", {
        cwd: dir,
        absolute: true,
        include: "file",
        dot: true,
        symlink: true,
      }),
    ).catch(() => []),
  ])
  const hasScripts = scripts.length > 0
  const hasAgents = agents.length > 0
  const hasReferences = references.length > 0
  const hasTemplates = templates.length > 0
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

function recommendedPolicy(trust: z.infer<typeof SkillManager.Trust>, risk: z.infer<typeof SkillManager.Risk>) {
  if (trust === "builtin") return "allow" as const
  if (risk.level === "high") return "deny" as const
  if (trust === "community" || trust === "unknown" || trust === "external") return "deny" as const
  return "deny" as const
}

async function readManifest(dir: string, root: string) {
  let current = dir
  while (true) {
    const file = path.join(current, MANIFEST)
    const manifest = await Filesystem.readJson<{
      kind?: string
      source?: string
      market_id?: string
      hash?: string
      upstream_hash?: string
    }>(file).catch(() => undefined)
    if (manifest) return manifest
    const parent = path.dirname(current)
    if (parent === current || current === root) return undefined
    current = parent
  }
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

type SkillTreeState = { kind: "absent" } | { kind: "directory"; digest: string }

async function skillTreeState(target: string): Promise<SkillTreeState> {
  let stat
  try {
    stat = await lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" }
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Skill replacement path is not a regular directory: ${target}`)
  }
  return { kind: "directory", digest: await SkillReplacementPublication.digest(target) }
}

function stateHasDigest(state: SkillTreeState, digest: string | null): boolean {
  return digest === null ? state.kind === "absent" : state.kind === "directory" && state.digest === digest
}

function replacementStaging(target: string, operationID: string, index: number) {
  return path.join(path.dirname(target), `.skill-update-${operationID}-${index}`)
}

function replacementBackup(target: string, operationID: string, index: number) {
  return path.join(path.dirname(target), `.skill-replace-${operationID}-${index}`)
}

function assertReplacementEntryPaths(entry: SkillReplacementPublication.Entry) {
  const targets = new Set<string>()
  entry.targets.forEach((item, index) => {
    const target = path.resolve(item.target)
    if (target !== item.target || targets.has(Filesystem.normalizePath(target))) {
      throw new Error(`Skill replacement ${entry.operationID} has a non-canonical or duplicate target`)
    }
    targets.add(Filesystem.normalizePath(target))
    if (
      item.staging !== replacementStaging(target, entry.operationID, index) ||
      item.backup !== replacementBackup(target, entry.operationID, index)
    ) {
      throw new Error(`Skill replacement ${entry.operationID} scratch paths do not match their occurrence identity`)
    }
    for (const owned of [item.staging, item.backup]) {
      if (!Filesystem.contains(path.dirname(target), owned) || Filesystem.overlaps(target, owned)) {
        throw new Error(`Skill replacement ${entry.operationID} contains an unsafe scratch path`)
      }
    }
  })
  for (let left = 0; left < entry.targets.length; left++) {
    for (let right = left + 1; right < entry.targets.length; right++) {
      if (Filesystem.overlaps(entry.targets[left]!.target, entry.targets[right]!.target)) {
        throw new Error(`Skill replacement ${entry.operationID} contains overlapping catalog targets`)
      }
    }
  }
}

async function globalConfigRevision() {
  const file = path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)
  try {
    return createHash("sha256")
      .update(await readFile(file))
      .digest("hex")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent"
    throw error
  }
}

function configurationEffectSatisfied(effect: SkillCatalogConfigurationEffect, config: z.infer<typeof Config.Info>) {
  if (effect.kind === "none") return true
  if (effect.kind === "market_install" || effect.kind === "git_install") {
    const configured = (config.skills?.paths ?? []).some(
      (candidate) => resolveGlobalConfiguredPath(candidate) === path.normalize(effect.target),
    )
    if (!configured) return false
  }
  return effect.policy === undefined || effect.names.every((name) => config.skill_policy?.[name] === effect.policy)
}

function configurationEffectScope(effect: SkillCatalogConfigurationEffect, config: z.infer<typeof Config.Info>) {
  if (effect.kind === "none") return null
  return {
    policies: effect.policy
      ? Object.fromEntries(effect.names.map((name) => [name, config.skill_policy?.[name] ?? null]))
      : {},
    ...(effect.kind === "market_install" || effect.kind === "git_install"
      ? {
          targetConfigured: (config.skills?.paths ?? []).some(
            (candidate) => resolveGlobalConfiguredPath(candidate) === path.normalize(effect.target),
          ),
        }
      : {}),
  }
}

async function readConfigurationEffect(effect: SkillCatalogConfigurationEffect) {
  Config.global.reset()
  await Config.state.resetAll()
  const config = await Config.getGlobal()
  return {
    revision: await globalConfigRevision(),
    satisfied: configurationEffectSatisfied(effect, config),
    scope: configurationEffectScope(effect, config),
  }
}

async function applyConfigurationEffect(effect: SkillCatalogConfigurationEffect) {
  if (effect.kind === "none") return
  await patchGlobal((next) => {
    next.skills = next.skills || {}
    if (effect.kind === "market_install" || effect.kind === "git_install") {
      next.skills.paths = dedupe([...(next.skills.paths ?? []), effect.target])
    }
    if (effect.policy) applyPolicyToConfig(next, effect.names, effect.policy)
  })
  await SkillManager.refreshDiscoveryState()
}

async function validatePublishedReplacement(entry: SkillReplacementPublication.Entry) {
  for (const target of entry.targets) {
    const definitions = await validateSkillDirectory(target.target)
    if (entry.configuration.kind === "git_install") {
      const { source, names } = entry.configuration
      if (
        managedGitTarget(source) !== target.target ||
        entry.configuration.target !== target.target ||
        !isDeepStrictEqual(
          definitions.map((definition) => definition.name),
          names,
        )
      ) {
        throw new Error("Published Git Skill identities differ from the prepared repository")
      }
      await verifyGitRemote(target.target, source)
      continue
    }
    if (definitions.length !== 1 || definitions[0]!.name !== target.name) {
      throw new Error(`Skill replacement target identity changed: ${target.name}`)
    }
  }
}

async function convergeSkillReplacement(entry: SkillReplacementPublication.Entry): Promise<"forward" | "backward"> {
  assertReplacementEntryPaths(entry)
  const states = await Promise.all(
    entry.targets.map(async (target) => ({
      target: await skillTreeState(target.target),
      staging: await skillTreeState(target.staging),
      backup: await skillTreeState(target.backup),
    })),
  )
  const allAfter = states.every((state, index) => stateHasDigest(state.target, entry.targets[index]!.afterDigest))
  if (entry.published && !allAfter) {
    throw new Error(`Published Skill replacement ${entry.operationID} no longer has its complete target set`)
  }
  if (allAfter) {
    await validatePublishedReplacement(entry)
    if (!entry.published) {
      await SkillReplacementPublication.markPublished(entry.operationID, entry.targets.length)
      await replacementCut("catalog-published")
    }
    let configuration = await readConfigurationEffect(entry.configuration)
    let disposition: "applied" | "superseded" | "unknown_preserved" = "applied"
    if (entry.configuredRevision) {
      // The original phase proves its past effect. A later operator edit is
      // current configuration, never permission to reapply the old request.
      if (!configuration.satisfied) disposition = "superseded"
    } else {
      if (!configuration.satisfied) {
        const originalScopeKnown = entry.configurationBefore !== undefined
        const unchanged = originalScopeKnown
          ? isDeepStrictEqual(configuration.scope, entry.configurationBefore)
          : configuration.revision === entry.globalConfigBeforeRevision
        if (unchanged) {
          await applyConfigurationEffect(entry.configuration)
          configuration = await readConfigurationEffect(entry.configuration)
        } else {
          disposition = originalScopeKnown ? "superseded" : "unknown_preserved"
        }
      }
      if (disposition === "applied" && !configuration.satisfied) {
        throw new Error(`Skill replacement ${entry.operationID} configuration effect did not commit`)
      }
      if (disposition === "applied") {
        await SkillReplacementPublication.markConfigured(entry.operationID, configuration.revision)
        await replacementCut("configuration-published")
      }
    }
    for (const [index, target] of entry.targets.entries()) {
      const staging = await skillTreeState(target.staging)
      if (!stateHasDigest(staging, null) && !stateHasDigest(staging, target.afterDigest)) {
        throw new Error(`Skill replacement ${entry.operationID} staging content changed`)
      }
      if (staging.kind === "directory") await rm(target.staging, { recursive: true, force: false })
      const backup = await skillTreeState(target.backup)
      if (!stateHasDigest(backup, null) && !stateHasDigest(backup, target.beforeDigest)) {
        throw new Error(`Skill replacement ${entry.operationID} backup content changed at target ${index}`)
      }
      if (backup.kind === "directory") await rm(target.backup, { recursive: true, force: false })
    }
    await SkillReplacementPublication.settle(entry.operationID, "committed", disposition)
    await SkillManager.refreshDiscoveryState()
    return "forward"
  }

  for (let index = entry.targets.length - 1; index >= 0; index--) {
    const target = entry.targets[index]!
    const currentTarget = await skillTreeState(target.target)
    const currentBackup = await skillTreeState(target.backup)
    if (target.beforeDigest === null) {
      if (!stateHasDigest(currentBackup, null)) {
        throw new Error(`New Skill replacement ${entry.operationID} unexpectedly owns a backup`)
      }
      if (stateHasDigest(currentTarget, target.afterDigest)) {
        await rm(target.target, { recursive: true, force: false })
      } else if (!stateHasDigest(currentTarget, null)) {
        throw new Error(`New Skill replacement ${entry.operationID} target content changed`)
      }
    } else if (stateHasDigest(currentTarget, target.beforeDigest) && stateHasDigest(currentBackup, null)) {
      // This target had not moved yet, or was already restored by an earlier recovery.
    } else if (
      (stateHasDigest(currentTarget, null) || stateHasDigest(currentTarget, target.afterDigest)) &&
      stateHasDigest(currentBackup, target.beforeDigest)
    ) {
      if (currentTarget.kind === "directory") await rm(target.target, { recursive: true, force: false })
      await rename(target.backup, target.target)
    } else {
      throw new Error(`Skill replacement ${entry.operationID} cannot prove rollback ownership for ${target.target}`)
    }
    const staging = await skillTreeState(target.staging)
    if (stateHasDigest(staging, target.afterDigest)) {
      await rm(target.staging, { recursive: true, force: false })
    } else if (!stateHasDigest(staging, null)) {
      throw new Error(`Skill replacement ${entry.operationID} staging content changed`)
    }
  }
  await SkillReplacementPublication.settle(entry.operationID, "rolled_back")
  await SkillManager.refreshDiscoveryState()
  return "backward"
}

async function recoverOpenSkillReplacement() {
  const entry = await SkillReplacementPublication.open()
  return entry ? convergeSkillReplacement(entry) : "absent"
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
          await rename(replacement.target, replacement.backup)
          await replacementCut("target-backed-up", index)
        }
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
