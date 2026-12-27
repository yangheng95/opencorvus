import { assertCatalogOwner } from "./publication-owner"
import { lstat, readdir, readFile, rename, rm, stat } from "fs/promises"
import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import path from "path"
import type z from "zod"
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
  if (matches.length === 0) {
    throw new SkillDirectoryError(dir, "empty_directory", `No SKILL.md files found in ${dir}`)
  }
  const definitions: Skill.Definition[] = []
  for (const file of matches.sort()) {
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
