import { assertCatalogOwner } from "./publication-owner"
import { lstat, readdir, readFile, rename, rm, stat } from "fs/promises"
import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import path from "path"
import z from "zod"
import { configEffects, sessionExecution } from "@/application/execution"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { assertGlobalConfigFile } from "@/config/global"
import { resolveGlobalCandidate } from "@/config/read"
import { loadSourceSnapshot, readSourceSnapshot } from "@/config/generation"
import { Config } from "@/config/config"
import { parseSkillDocument } from "./external"
import { ConfigPaths } from "@/config/paths"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { Glob } from "@/util/glob"
import { gitProcessArgs } from "@/util/git"
import { Process } from "@/util/process"
import { Skill } from "./skill"
import { which } from "@/util/which"
import { type SkillCatalogConfigurationEffect, SkillReplacementPublication } from "./replacement-publication"
import type { SkillManager } from "./manager"
import { Instance } from "@/project/instance"
import { registeredDirectories } from "@/project/project-registry"
import { SkillMarket } from "./market"
import { MANIFEST, SkillOwnershipError, assertPhysicalSkillPath, managedRoot, refreshDiscoveryState } from "./installed-inventory"

export type SkillReplacementCut =
  | "intent-published"
  | "target-backed-up"
  | "target-installed"
  | "catalog-published"
  | "configuration-published"

let replacementCutHook: ((cut: SkillReplacementCut, targetIndex?: number) => void | Promise<void>) | undefined

export function setReplacementCutHook(hook: typeof replacementCutHook) {
  replacementCutHook = hook
}

export async function replacementCut(cut: SkillReplacementCut, targetIndex?: number) {
  await replacementCutHook?.(cut, targetIndex)
}

export class SkillDirectoryError extends Error {
  constructor(
    readonly path: string,
    readonly reason: z.infer<typeof SkillManager.LocalSourceError.Schema>["data"]["reason"],
    message: string,
  ) {
    super(message)
  }
}

export function resolveGlobalConfiguredPath(configured: string) {
  const expanded = Filesystem.expandHomePrefix(configured, Global.Path.home)
  return path.isAbsolute(expanded) ? path.resolve(expanded) : undefined
}

export function sameConfiguredSkillPath(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false
  return Filesystem.normalizeForCompare(path.resolve(left)) === Filesystem.normalizeForCompare(path.resolve(right))
}

export function dedupe(list: string[]) {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of list) {
    if (!item) continue
    const expanded = Filesystem.expandHomePrefix(item, Global.Path.home)
    const key = path.isAbsolute(expanded) ? Filesystem.normalizeForCompare(path.resolve(expanded)) : item
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

export function normalizeGit(value: string) {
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

export function validateGitSource(
  value: string,
): { ok: true; source: string } | { ok: false; message: string } {
  const trimmed = value.trim()
  if (!trimmed) return { ok: false, message: "Git skill repository source must be non-empty" }
  try {
    return { ok: true, source: normalizeGit(trimmed) }
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error && error.message && error.message !== "Invalid URL"
          ? error.message
          : "Invalid Git skill repository source. Use a Git URL (https://, ssh://, git@, file://), owner/repo shorthand, or absolute local path.",
    }
  }
}

export function slug(value: string) {
  return value
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/\.git$/i, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
}

/**
 * Deterministic, collision-free, filesystem-safe directory name for an imported
 * project Skill. Preserves exact lowercase directory names for lossless ASCII
 * identities while hashing non-ASCII or altered names so distinct Unicode
 * Skills never collapse onto the same directory.
 */
export function importedSkillDirectoryName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return ""
  const ascii = slug(trimmed)
  if (ascii && ascii === trimmed && /^[a-z0-9][a-z0-9._-]*$/.test(ascii)) {
    return ascii
  }
  const digest = createHash("sha256").update(trimmed).digest("hex").slice(0, 12)
  const prefix = ascii.slice(0, 40)
  return prefix ? `${prefix}-u-${digest}` : `skill-u-${digest}`
}

export const IMPORT_DIRECTORY_VERSION = 2

// Version 1 project imports used slug(name) and recorded the absolute SKILL.md
// path in their source manifest. The directory rename preserves the entire
// installation. A v1 manifest at the new path resumes the final atomic write.
async function readV1Import(directory: string) {
  const file = path.join(directory, MANIFEST)
  if (!(await assertPhysicalSkillPath(file, true))) return
  const manifest = await Filesystem.readJson<Record<string, unknown>>(file).catch(() => undefined)
  if (
    manifest?.kind !== "path" ||
    typeof manifest.source !== "string" ||
    path.dirname(path.dirname(manifest.source)) !== path.dirname(directory) ||
    path.basename(manifest.source) !== "SKILL.md" ||
    !Number.isSafeInteger(manifest.installed_at) ||
    manifest.directory_version !== undefined
  ) return
  return manifest
}

export async function migrateProjectSkillDirectories() {
  assertCatalogOwner()
  const moved = new Map<string, string>()
  if (!Instance.current()) return moved
  const root = path.join(Config.projectConfigDirectory(), "skill")
  if (!(await assertPhysicalSkillPath(root))) return moved
  // The outer catalog owner recovers journals before admission. A nested
  // projection during convergence must leave all journal paths intact.
  if (await SkillReplacementPublication.open()) return moved
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    const directory = path.join(root, entry.name)
    const manifest = await readV1Import(directory)
    if (!manifest) continue
    const identity = await lstat(directory, { bigint: true })
    if (!(await assertPhysicalSkillPath(directory))) continue
    if (!(await assertPhysicalSkillPath(path.join(directory, "SKILL.md"), true))) continue
    const definitions = await validateSkillDirectory(directory)
    if (definitions.length !== 1) continue
    const name = definitions[0]!.name
    const previous = slug(name)
    if (!previous || previous === "." || previous === "..") continue
    const source = path.join(root, previous)
    const target = path.join(root, importedSkillDirectoryName(name))
    if (source === target || (directory !== source && directory !== target)) continue
    if (manifest.source !== path.join(source, "SKILL.md")) continue
    if (directory === source) {
      if (await assertPhysicalSkillPath(target)) throw new SkillOwnershipError(target)
      const current = await lstat(source, { bigint: true })
      if (current.dev !== identity.dev || current.ino !== identity.ino) throw new SkillOwnershipError(source)
      assertCatalogOwner()
      await Filesystem.renameNoReplace(source, target)
    }
    const relocated = await lstat(target, { bigint: true })
    if (relocated.dev !== identity.dev || relocated.ino !== identity.ino ||
        !isDeepStrictEqual(await readV1Import(target), manifest)) throw new SkillOwnershipError(target)
    assertCatalogOwner()
    await Filesystem.writeDurableAtomic(path.join(target, MANIFEST), JSON.stringify({
      ...manifest, source: path.join(target, "SKILL.md"), directory_version: IMPORT_DIRECTORY_VERSION,
    }, null, 2) + "\n")
    moved.set(directory, target)
  }
  if (moved.size) await refreshDiscoveryState()
  return moved
}

export function managedGitTarget(source: string) {
  const root = managedRoot()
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

export function managedMarketTarget(rawID: string) {
  const identity = SkillMarket.repositoryIdentity(rawID)
  const root = path.join(managedRoot(), SkillMarket.ID)
  const target = path.resolve(root, identity.owner, identity.repository, identity.skillID)
  if (target === path.resolve(root) || !Filesystem.contains(root, target)) {
    throw new Error(`Invalid Skill Market target identity: ${rawID}`)
  }
  return target
}

export async function assertMarketTargetOwnership(target: string, expectedID: string) {
  if (!(await assertPhysicalSkillPath(target))) return
  await assertPhysicalSkillPath(path.join(target, MANIFEST), true)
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
    throw new SkillOwnershipError(
      target,
      `Skill Market target ownership mismatch: expected ${expectedID}, received ${observedID ?? "unowned"}`,
    )
  }
}

/** Bind the directory to an installation identity, including during journal recovery. */
export async function assertInstallationTarget(
  target: string,
  name: string,
  kind: SkillCatalogConfigurationEffect["kind"],
  requireExisting: boolean,
  recoveringJournal = false,
) {
  const exists = await assertPhysicalSkillPath(target)
  if (kind === "git_install") {
    if (managedGitTarget(name) !== target) throw new SkillOwnershipError(target)
    if (exists) {
      const manifestPath = path.join(target, MANIFEST)
      if (!(await assertPhysicalSkillPath(manifestPath, true))) throw new SkillOwnershipError(target)
      const manifest = await Filesystem.readJson<{ kind: string; source: string }>(manifestPath)
      if (manifest.kind !== "git" || manifest.source !== name) throw new SkillOwnershipError(target)
      await verifyGitRemote(target, name)
    }
    return
  }
  if (kind === "market_install") {
    const id = path.relative(path.join(managedRoot(), SkillMarket.ID), target).split(path.sep).join("/")
    if (!SkillMarket.Identity.safeParse(id).success || managedMarketTarget(id) !== target) throw new SkillOwnershipError(target)
    await assertMarketTargetOwnership(target, id)
  } else {
    const project = path.dirname(path.dirname(path.dirname(target)))
    const root = path.join(project, ".opencorvus", "skill")
    // Only a recorded replacement can still own an old physical target.
    // Its immutable before/after tree receipts are checked during convergence.
    const legacy = recoveringJournal && path.dirname(target) === root && path.basename(target) === slug(name)
    const imported = (path.join(root, importedSkillDirectoryName(name)) === target || legacy) &&
      (Instance.current()?.directory === project || registeredDirectories().includes(project))
    if (!imported && (!requireExisting || Filesystem.contains(managedRoot(), target) ||
        !(await Config.getGlobal()).skills?.paths?.some((source) => resolveGlobalConfiguredPath(source) === target))) {
      throw new SkillOwnershipError(target)
    }
  }
  if (exists) {
    const file = path.join(target, "SKILL.md")
    if (!(await assertPhysicalSkillPath(file, true))) throw new SkillOwnershipError(target)
    const definitions = await validateSkillDirectory(target)
    if (definitions.length !== 1 || definitions[0]?.name !== name) throw new SkillOwnershipError(target)
  }
}

export async function verifyGitRemote(directory: string, source: string) {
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

export async function validateSkillDirectory(dir: string): Promise<Skill.Definition[]> {
  if (dir.includes("\0")) {
    throw new Skill.InvalidError({
      path: dir,
      message: "Skill source path contains an invalid NUL byte.",
    })
  }
  const info = await stat(dir).catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "ENOENT") {
        throw new SkillDirectoryError(dir, "missing_directory", `Skill directory not found: ${dir}`)
      }
      if (error.code === "ENOTDIR") {
        throw new SkillDirectoryError(dir, "not_directory", `Skill source is not a directory: ${dir}`)
      }
      if (error.code === "ERR_INVALID_ARG_VALUE") {
        throw new Skill.InvalidError({
          path: dir,
          message: `Invalid skill source path: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }
    if (error instanceof TypeError) {
      throw new Skill.InvalidError({
        path: dir,
        message: `Invalid skill source path: ${error.message}`,
      })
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
  const ordinaryMatches = matches.filter((file) => !Skill.isMissionSkillLocation(file))
  if (ordinaryMatches.length === 0) {
    throw new SkillDirectoryError(dir, "empty_directory", `No ordinary SKILL.md files found in ${dir}`)
  }
  const definitions: Skill.Definition[] = []
  for (const file of ordinaryMatches.sort()) {
    const parsed = parseSkillDocument(await readFile(file), file)
    definitions.push(Skill.parseDefinition(parsed.data, file))
  }
  return definitions
}

export async function patchGlobal(mutator: (next: Pick<Config.Source, "skills" | "skill_policy">) => void) {
  await updateGlobalConfigPatchAtomic((_effective, currentWritable) => {
    const next = structuredClone(currentWritable)
    mutator(next)
    return {
      skills: next.skills,
      skill_policy: next.skill_policy,
    }
  })
}

export function applyPolicyToConfig(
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

type SkillTreeState = { kind: "absent" } | { kind: "directory"; digest: string }

export async function skillTreeState(target: string): Promise<SkillTreeState> {
  if (!(await assertPhysicalSkillPath(target))) return { kind: "absent" }
  return { kind: "directory", digest: await SkillReplacementPublication.digest(target) }
}

export function stateHasDigest(state: SkillTreeState, digest: string | null): boolean {
  return digest === null ? state.kind === "absent" : state.kind === "directory" && state.digest === digest
}

export function replacementStaging(target: string, operationID: string, index: number) {
  return path.join(path.dirname(target), `.skill-update-${operationID}-${index}`)
}

export function replacementBackup(target: string, operationID: string, index: number) {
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

export async function globalConfigRevision() {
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

async function projectConfigRevision() {
  const file = path.join(Config.projectConfigDirectory(), ConfigPaths.CANONICAL_FILE_NAME)
  try {
    return createHash("sha256")
      .update(await readFile(file))
      .digest("hex")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent"
    throw error
  }
}

function configurationEffectSatisfied(effect: SkillCatalogConfigurationEffect, config: Pick<Config.Source, "skills" | "skill_policy">) {
  if (effect.kind === "none") return true
  if (effect.kind === "market_install" || effect.kind === "git_install") {
    const configured = (config.skills?.paths ?? []).some(
      (candidate) => sameConfiguredSkillPath(resolveGlobalConfiguredPath(candidate), effect.target),
    )
    if (!configured) return false
  }
  return effect.policy === undefined || effect.names.every((name) => config.skill_policy?.[name] === effect.policy)
}

function configurationEffectScope(effect: SkillCatalogConfigurationEffect, config: Pick<Config.Source, "skills" | "skill_policy">) {
  if (effect.kind === "none") return null
  return {
    policies: effect.policy
      ? Object.fromEntries(effect.names.map((name) => [name, config.skill_policy?.[name] ?? null]))
      : {},
    ...(effect.kind === "market_install" || effect.kind === "git_install"
      ? {
          targetConfigured: (config.skills?.paths ?? []).some(
            (candidate) => sameConfiguredSkillPath(resolveGlobalConfiguredPath(candidate), effect.target),
          ),
        }
      : {}),
  }
}

export async function readConfigurationEffect(effect: SkillCatalogConfigurationEffect) {
  if (effect.kind === "policy" && effect.projectDirectory) {
    const directory = effect.projectDirectory
    const run = async () => {
      await Config.state.reset()
      const config = await Config.getProject()
      return {
        revision: await projectConfigRevision(),
        satisfied: configurationEffectSatisfied(effect, config),
        scope: configurationEffectScope(effect, config),
      }
    }
    return Instance.current()?.directory === directory ? run() : Instance.provide({ directory, fn: run })
  }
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
  if (effect.kind === "policy" && effect.projectDirectory) {
    const directory = effect.projectDirectory
    const run = async () => {
      await Config.updateProjectPatchAtomic((currentProject) => {
        const nextPolicy: Record<string, Config.PermissionAction> = { ...(currentProject.skill_policy ?? {}) }
        for (const name of new Set(effect.names)) {
          nextPolicy[name] = effect.policy
        }
        return { skill_policy: nextPolicy }
      })
      await refreshDiscoveryState()
    }
    await (Instance.current()?.directory === directory ? run() : Instance.provide({ directory, fn: run }))
    return
  }
  await patchGlobal((next) => {
    next.skills = next.skills || {}
    if (effect.kind === "market_install" || effect.kind === "git_install") {
      next.skills.paths = dedupe([...(next.skills.paths ?? []), effect.target])
    }
    if (effect.policy) applyPolicyToConfig(next, effect.names, effect.policy)
  })
  await refreshDiscoveryState()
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

export async function convergeSkillReplacement(entry: SkillReplacementPublication.Entry): Promise<"forward" | "backward"> {
  const intent = entry.configurationBefore
  if (intent && typeof intent === "object" && !Array.isArray(intent) && intent.kind === "skill_removal") {
    return settleRemoval(entry, removalIntent.parse(entry.configurationBefore))
  }
  assertReplacementEntryPaths(entry)
  const verifyTarget = (item: SkillReplacementPublication.Target) =>
    assertInstallationTarget(item.target, item.name, entry.configuration.kind, entry.requireExisting, true)
  for (const item of entry.targets) {
    const effect = entry.configuration
    if (("target" in effect && effect.target !== item.target) ||
        (effect.kind === "git_install" && effect.source !== item.name)) throw new SkillOwnershipError(item.target)
    await verifyTarget(item)
  }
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
      assertCatalogOwner()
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
          assertCatalogOwner()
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
        assertCatalogOwner()
        await SkillReplacementPublication.markConfigured(entry.operationID, configuration.revision)
        await replacementCut("configuration-published")
      }
    }
    for (const [index, target] of entry.targets.entries()) {
      await verifyTarget(target)
      const staging = await skillTreeState(target.staging)
      if (!stateHasDigest(staging, null) && !stateHasDigest(staging, target.afterDigest)) {
        throw new Error(`Skill replacement ${entry.operationID} staging content changed`)
      }
      assertCatalogOwner()
      if (staging.kind === "directory") await rm(target.staging, { recursive: true, force: false })
      const backup = await skillTreeState(target.backup)
      if (!stateHasDigest(backup, null) && !stateHasDigest(backup, target.beforeDigest)) {
        throw new Error(`Skill replacement ${entry.operationID} backup content changed at target ${index}`)
      }
      assertCatalogOwner()
      if (backup.kind === "directory") await rm(target.backup, { recursive: true, force: false })
    }
    assertCatalogOwner()
    await SkillReplacementPublication.settle(entry.operationID, "committed", disposition)
    await refreshDiscoveryState()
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
        assertCatalogOwner()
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
      assertCatalogOwner()
      if (currentTarget.kind === "directory") await rm(target.target, { recursive: true, force: false })
      assertCatalogOwner()
      await rename(target.backup, target.target)
    } else {
      throw new Error(`Skill replacement ${entry.operationID} cannot prove rollback ownership for ${target.target}`)
    }
    const staging = await skillTreeState(target.staging)
    if (stateHasDigest(staging, target.afterDigest)) {
      assertCatalogOwner()
      await rm(target.staging, { recursive: true, force: false })
    } else if (!stateHasDigest(staging, null)) {
      throw new Error(`Skill replacement ${entry.operationID} staging content changed`)
    }
  }
  assertCatalogOwner()
  await SkillReplacementPublication.settle(entry.operationID, "rolled_back")
  await refreshDiscoveryState()
  return "backward"
}

// Removal shares the catalog owner, journal and recovery entry point with
// replacements. Only the affected configuration leaves enter the journal.
const removalPatch = z.record(z.string(), z.json())
const removalSessionEffect = z.strictObject({
  directory: z.string(),
  projectID: z.string(),
  sessionID: z.string(),
  before: removalPatch,
  after: removalPatch,
})
const removalIntent = z.strictObject({
  kind: z.literal("skill_removal"),
  effects: z.array(z.strictObject({
    directory: z.string().optional(),
    before: removalPatch,
    after: removalPatch,
  })),
  sessionEffects: z.array(removalSessionEffect).optional(),
  installation: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("market"), id: z.string() }),
    z.strictObject({ kind: z.literal("project"), directory: z.string() }),
    z.strictObject({ kind: z.literal("git") }),
  ]).optional(),
})
type RemovalIntent = z.infer<typeof removalIntent>
type RemovalPatch = z.infer<typeof removalPatch>
type RemovalSessionEffect = z.infer<typeof removalSessionEffect>

function selectLeaves(source: unknown, patch: RemovalPatch): RemovalPatch {
  const fields = source && typeof source === "object" ? source as Record<string, unknown> : {}
  return removalPatch.parse(Object.fromEntries(Object.entries(patch).map(([key, value]) => [
    key, value && typeof value === "object" && !Array.isArray(value)
      ? selectLeaves(fields[key], value) : fields[key] ?? null,
  ])))
}

function removalTarget(target: string, operationID: string, index: number, beforeDigest: string, afterDigest: string) {
  return {
    name: "skill_removal", target, beforeDigest, afterDigest,
    staging: replacementStaging(target, operationID, index), backup: replacementBackup(target, operationID, index),
  }
}

export async function prepareSkillRemoval(input: {
  source: string
  global: boolean
  installation?: RemovalIntent["installation"]
  directories: string[]
  plans: Map<string, Set<string>>
  matchesPath(path: string): boolean
  matchesUrl(url: string): boolean
  grantPatch(config: Config.Source, names: ReadonlySet<string>): Record<string, unknown>
}) {
  assertCatalogOwner()
  const operationID = crypto.randomUUID()
  const effects: RemovalIntent["effects"] = []
  const sessionEffects: RemovalSessionEffect[] = []
  const targets: SkillReplacementPublication.Target[] = []
  const append = (target: string, source: Config.Source, patch: unknown, directory?: string) => {
    const after = removalPatch.parse(patch)
    const before = selectLeaves(source, after)
    if (isDeepStrictEqual(before, after)) return
    targets.push(removalTarget(target, operationID, effects.length,
      canonicalWireSha256("skill-removal", before), canonicalWireSha256("skill-removal", after)))
    effects.push({ ...(directory && { directory }), before, after })
  }
  const appendSession = (
    directory: string,
    projectID: string,
    sessionID: string,
    skillMounts: NonNullable<Config.Overlay["skill_mounts"]>,
    patch: Record<string, unknown>,
  ) => {
    if (!patch.skill_mounts) return
    const after = removalPatch.parse({ skill_mounts: patch.skill_mounts })
    const before = selectLeaves({ skill_mounts: skillMounts }, after)
    if (isDeepStrictEqual(before, after)) return
    sessionEffects.push({ directory, projectID, sessionID, before, after })
  }
  const file = await assertGlobalConfigFile()
  const writable: Config.Source = (await loadSourceSnapshot(await readSourceSnapshot(file), { persistMigrations: false })).config
  const skills = writable.skills
  const next = {
    ...skills,
    ...(skills?.paths && { paths: skills.paths.filter(value => !input.matchesPath(value)) }),
    ...(skills?.urls && { urls: skills.urls.filter(value => !input.matchesUrl(value)) }),
  }
  const candidate = input.global ? { ...writable, skills: next } : writable
  const { validate } = configEffects.get()
  if (input.global) {
    const effective = await resolveGlobalCandidate(candidate)
    if (isDeepStrictEqual(skills ?? {}, next) || effective.skills?.paths?.some(input.matchesPath) ||
        effective.skills?.urls?.some(input.matchesUrl)) {
      throw new Error(`Skill source is owned by a lower-priority global config file: ${input.source}`)
    }
    await validate({ config: effective, root: "global config", providerScope: "global" })
  }
  for (const directory of input.directories) {
    if (!(await Filesystem.isDir(directory))) continue
    await Instance.provideProjectIdentity({ directory, fn: async () => {
      const source = await Config.getProject()
      const names = input.plans.get(directory)
      const patch = names ? input.grantPatch(source, names) : {}
      const prospective = await Config.snapshotForProject(directory, candidate)
      const config = Config.Info.parse(Config.mergePatch(prospective, patch as Config.ProjectMergePatch))
      await validate({ config, projectDirectory: directory, projectOwnedCapabilities: true, root: "config" })
      if (names) {
        append(Config.projectConfigFile(), source, patch, directory)
        for (const liveSession of await sessionExecution.get().listLiveRootSessionSkillMounts(Instance.project.id)) {
          const sessionPatch = input.grantPatch({ skill_mounts: liveSession.skillMounts } as Config.Source, names)
          appendSession(directory, liveSession.projectID, liveSession.sessionID, liveSession.skillMounts, sessionPatch)
        }
      }
    } })
  }
  if (input.global) append(file, writable, { skills: next })
  if (input.installation) {
    const digest = await SkillReplacementPublication.digest(input.source)
    // The intact tree moves to this occurrence's backup before disposal.
    targets.push(removalTarget(input.source, operationID, targets.length, digest, digest))
  }
  const intent = removalIntent.parse({
    kind: "skill_removal",
    effects,
    ...(sessionEffects.length > 0 ? { sessionEffects } : {}),
    ...(input.installation && { installation: input.installation }),
  })
  return { operationID, targets, intent }
}

async function applySessionRemovalEffect(effect: RemovalSessionEffect, forward: boolean) {
  const { projectID, sessionID, before, after } = effect
  if (Object.keys(after).some((key) => key !== "skill_mounts")) {
    throw new SkillOwnershipError(`session:${projectID}:${sessionID}`)
  }
  await sessionExecution.get().reconcileSessionSkillMountsInProject({
    projectID,
    sessionID,
    computePatch(currentOverlay) {
      const current = selectLeaves({ skill_mounts: currentOverlay.skill_mounts }, after)
      const desired = forward ? after : before
      if (isDeepStrictEqual(current, desired)) return undefined
      if (!isDeepStrictEqual(current, forward ? before : after)) {
        // On rollback, respect newer operator edits rather than clobbering them;
        // on forward removal, only clear leaves that still match the planned stale refs.
        if (!forward) return undefined
      }
      return desired as Config.Overlay
    },
  })
}

async function applyRemovalEffect(entry: SkillReplacementPublication.Entry, effect: RemovalIntent["effects"][number],
  index: number, forward: boolean) {
  const item = entry.targets[index]!
  const { directory, before, after } = effect
  if (item.target !== (directory ? ConfigPaths.projectFile(directory) : await assertGlobalConfigFile()) ||
      item.beforeDigest !== canonicalWireSha256("skill-removal", before) ||
      item.afterDigest !== canonicalWireSha256("skill-removal", after) ||
      Object.keys(after).some(key => directory
        ? !["skill_mounts", "skill_policy", "primary_assistant_capabilities"].includes(key)
        : key !== "skills")) throw new SkillOwnershipError(item.target)
  const change = (source: Config.Source) => {
    const current = selectLeaves(source, after)
    const desired = forward ? after : before
    if (isDeepStrictEqual(current, desired)) return {}
    if (!isDeepStrictEqual(current, forward ? before : after)) throw new SkillOwnershipError(item.target)
    return desired as Config.ProjectMergePatch
  }
  if (directory) {
    await Instance.provideProjectIdentity({ directory, fn: async () => {
      if (Object.keys(change(await Config.getProject())).length) await Config.updateProjectPatchAtomic(change)
    } })
  } else {
    const source = await loadSourceSnapshot(await readSourceSnapshot(item.target), { persistMigrations: false })
    if (Object.keys(change(source.config)).length) await updateGlobalConfigPatchAtomic((_effective, current) => change(current))
  }
}

async function settleRemoval(entry: SkillReplacementPublication.Entry, intent: RemovalIntent) {
  assertCatalogOwner()
  assertReplacementEntryPaths(entry)
  if (entry.targets.length !== intent.effects.length + Number(Boolean(intent.installation))) {
    throw new Error("Incomplete skill removal publication")
  }
  if (!entry.published) {
    // A crash or write failure before publication restores only touched leaves.
    const sessionEffects = intent.sessionEffects ?? []
    for (let i = sessionEffects.length - 1; i >= 0; i--) await applySessionRemovalEffect(sessionEffects[i]!, false)
    for (let i = intent.effects.length - 1; i >= 0; i--) await applyRemovalEffect(entry, intent.effects[i]!, i, false)
    await SkillReplacementPublication.settle(entry.operationID, "rolled_back")
    return "backward" as const
  }
  if (intent.installation) {
    const item = entry.targets.at(-1)!
    const installation = intent.installation
    const owned = installation.kind === "market"
      ? item.target === managedMarketTarget(installation.id)
      : path.dirname(item.target) === (installation.kind === "project"
        ? path.join(installation.directory, ".opencorvus", "skill") : managedRoot())
    if (!owned) throw new SkillOwnershipError(item.target)
    const target = await skillTreeState(item.target)
    if (target.kind === "directory") {
      if (installation.kind === "market") await assertMarketTargetOwnership(item.target, installation.id)
      if (target.digest !== item.beforeDigest || await assertPhysicalSkillPath(item.backup))
        throw new SkillOwnershipError(item.target)
      await rename(item.target, item.backup)
    }
    const backup = await skillTreeState(item.backup)
    if (backup.kind === "directory" && !entry.configuredRevision && backup.digest !== item.afterDigest)
      throw new SkillOwnershipError(item.backup)
  }
  // Record the verified move before recursive cleanup. A process can die
  // halfway through unlinking a large installation.
  if (!entry.configuredRevision) await SkillReplacementPublication.markConfigured(entry.operationID, await globalConfigRevision())
  if (intent.installation) {
    const backup = entry.targets.at(-1)!.backup
    if (await assertPhysicalSkillPath(backup)) await rm(backup, { recursive: true })
  }
  await refreshDiscoveryState()
  await SkillReplacementPublication.settle(entry.operationID, "committed", "applied")
  return "forward" as const
}

export async function publishSkillRemoval(plan: Awaited<ReturnType<typeof prepareSkillRemoval>>) {
  const { operationID, targets, intent } = plan
  await SkillReplacementPublication.record({
    operationID, targets, timeCreated: Date.now(), requireExisting: true,
    configuration: { kind: "none" }, configurationBefore: intent, globalConfigBeforeRevision: await globalConfigRevision(),
  })
  const current = async () => {
    const entry = await SkillReplacementPublication.open()
    if (entry?.operationID !== operationID) throw new Error("Skill removal lost its catalog occurrence")
    return entry
  }
  try {
    const entry = await current()
    await replacementCut("intent-published")
    for (const [index, effect] of intent.effects.entries()) {
      await applyRemovalEffect(entry, effect, index, true)
      await replacementCut("configuration-published", index)
    }
    for (const sessionEffect of intent.sessionEffects ?? []) {
      await applySessionRemovalEffect(sessionEffect, true)
    }
    await SkillReplacementPublication.markPublished(operationID, targets.length)
    await replacementCut("catalog-published")
  } catch (error) {
    const outcome = await settleRemoval(await current(), intent)
    if (outcome === "backward") throw error
    return
  }
  await settleRemoval(await current(), intent)
}
