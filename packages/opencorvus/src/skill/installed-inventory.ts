import { managedRoot } from "./replacement-publication"
export { managedRoot } from "./replacement-publication"
import path from "path"
import { lstat } from "node:fs/promises"
import type z from "zod"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { Glob } from "@/util/glob"
import { Discovery } from "./discovery"
import { Skill } from "./skill"
import { isExternalSkillLocation } from "@/util/external-homes"
import { createInstanceState } from "@/project/instance-state"
import { Context } from "@/util/context"
import { SkillReadDiagnostics } from "./read-diagnostics"
import type { SkillManager } from "./manager"

export const MANIFEST = ".opencorvus-skill-source.json"

export class SkillOwnershipError extends Error {
  override readonly name = "SkillOwnershipError"
  constructor(readonly target: string, message = "Skill installation ownership mismatch: " + target) {
    super(message)
  }
}

/** Check the nearest existing ancestor even when the leaf has not been created yet. */
export async function assertPhysicalSkillPath(target: string, file = false): Promise<boolean> {
  const absolute = path.resolve(target)
  let current = absolute
  for (;;) {
    const info = await lstat(current).catch((error: unknown) => {
      if (Filesystem.isEnoent(error)) return undefined
      throw error
    })
    if (info) {
      if (info.isSymbolicLink() || (file && current === absolute ? !info.isFile() : !info.isDirectory()) ||
          Filesystem.normalizeForCompare(await Filesystem.realpath(current)) !== Filesystem.normalizeForCompare(current)) {
        throw new SkillOwnershipError(target)
      }
      return current === absolute
    }
    const parent = path.dirname(current)
    if (parent === current) throw new SkillOwnershipError(target)
    current = parent
  }
}

export function resolveSource(value: string) {
  const expanded = Filesystem.expandHomePrefix(value, Global.Path.home)
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(Instance.directory, expanded)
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
  if (manifest?.kind === "path" && source) return { source_type: "config_path", source }
  if (Filesystem.contains(managedRoot(), dir)) return { source_type: "managed_git", source }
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

export function trustForSource(source: string): z.infer<typeof SkillManager.Trust> {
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

export function recommendedPolicy(trust: z.infer<typeof SkillManager.Trust>, risk: z.infer<typeof SkillManager.Risk>) {
  if (trust === "builtin") return "allow" as const
  if (risk.level === "high") return "deny" as const
  if (trust === "community" || trust === "unknown" || trust === "external") return "deny" as const
  return "deny" as const
}

export async function readManifest(dir: string, root: string) {
  if (!Filesystem.contains(root, dir)) return undefined
  let current = dir
  while (current !== root) {
    const file = path.join(current, MANIFEST)
    if (await assertPhysicalSkillPath(file, true)) {
      const manifest = await Filesystem.readJson<{
        kind?: string
        source?: string
        market_id?: string
        hash?: string
        upstream_hash?: string
      }>(file).catch(() => undefined)
      if (manifest) return manifest
    }
    const parent = path.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

export type InventoryInput = { catalog: Awaited<ReturnType<typeof Skill.state>>; paths: string[] }

export const inventoryInput = Context.create<InventoryInput>("installed-skill-input")

export const installedInventoryState = createInstanceState(
  () =>
    SkillReadDiagnostics.initialize("inventory", async () => {
      const { catalog, paths } = inventoryInput.use()
      const configuredPaths = paths.map(resolveSource)
      const root = managedRoot()
      const projectSkillRoot = path.join(Config.projectConfigDirectory(), "skill")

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
              ? await SkillReadDiagnostics.aggregate("inventory.manifest", async () =>
                  (await readManifest(dir, root)) ?? (await readManifest(dir, projectSkillRoot)),
                )
              : undefined
            const trust =
              manifest?.kind === "path"
                ? ("local" as const)
                : trustFor(skill, remoteSource ?? manifest?.source)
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
              writable: skill.external_ecosystem === undefined && !remoteSource && !!dir &&
                !Filesystem.contains(root, dir) &&
                (path.dirname(dir) === path.join(Config.projectConfigDirectory(), "skill") || configuredPaths.includes(dir)) &&
                await assertPhysicalSkillPath(skill.location, true).catch(() => false),
            }
          }),
        ),
      )
      return { catalog, paths, entries }
    }),
  undefined,
  "installed-skill-inventory",
)

export async function resetInstalledDiscoveryState() {
  await Skill.state.resetAll()
  await installedInventoryState.resetAll()
  const { CapabilityCatalogCache } = await import("@/capability/catalog")
  await CapabilityCatalogCache.invalidate("skill-manager")
}

export async function refreshDiscoveryState() {
  Config.global.reset()
  await Config.state.resetAll()
  await resetInstalledDiscoveryState()
}
