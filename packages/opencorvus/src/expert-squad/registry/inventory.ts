import { isDeepStrictEqual } from "node:util"
import { reconcilePendingGlobalPackageMutations, reconcilePendingPackageMutations } from "../package-journal"
import { Filesystem } from "@/util/filesystem"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import type { Dirent } from "fs"
import path from "path"
import {
  type GenomeExpertSquadProvider,
  type CatalogPackage,
  type InstalledPackageIdentity,
  MANIFEST,
  DiscoveryIssue,
  DISCOVERY_MESSAGE_MAX_LENGTH,
  type DiscoveryResult,
  type AvailableInstalledPackageIdentity as AvailableIdentity,
  ID,
  type CatalogDeclaration,
  type ResolvedPackageRevision,
  ResolvedPackageRevisionSchema,
  type EffectiveDiscoveryResult,
  DiscoveryWarning,
} from "./contract"
import { installedPackageRoot, loadCatalogPackage, loadCatalogDeclaration } from "./load"
import {
  lstatIfExists,
  materializeEmbeddedPackageSnapshot,
  readOptionalDirectoryEntries,
  fileExists,
  readJsoncFile,
  parseJsoncText,
  packageDigest,
} from "./tree"
import { readPackageDeclaration } from "./embedded"
import { parseInstalledIdentity, availableInventories, stableInventory, clearInventoryProjections } from "./inventory-cache"
export { catalogInventoryGeneration, stableInventory, invalidateAvailable, clearInventoryProjections } from "./inventory-cache"

type AvailableInstalledPackageIdentity = AvailableIdentity & { source: "disk" | "genome" }

async function readDiskIdentity(root: string, location: InstalledPackageIdentity["location"]): Promise<AvailableInstalledPackageIdentity> {
  const manifestPath = path.join(root, MANIFEST)
  const rawManifest = await readJsoncFile(manifestPath)
  return {
    ...parseInstalledIdentity(rawManifest, { root, source: "disk" }),
    source: "disk", location, root, manifestPath, rawManifest,
  }
}

let genomeProvider: GenomeExpertSquadProvider | undefined

export function registerGenomeProvider(provider: GenomeExpertSquadProvider | undefined): void {
  genomeProvider = provider
  void clearInventoryProjections()
}

export function genomeCacheIdentity(projectDirectory?: string): string {
  return genomeProvider?.cacheIdentity(projectDirectory) ?? "none"
}

export async function loadInstalledCatalogPackage(input: {
  projectDirectory: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  namespace: string
  id: string
}): Promise<CatalogPackage | undefined> {
  const root = installedPackageRoot(input)
  const state = await lstatIfExists(root)
  if (state) {
    if (!state.isDirectory()) throw new Error(`Expert squad target exists and is not a directory: ${root}`)
    return loadCatalogPackage(root)
  }
  const genomeEntry = genomeProvider
    ?.list({ projectDirectory: input.projectDirectory, scope: input.installationScope })
    .find(
      (entry) =>
        entry.id === input.id && entry.namespace === input.namespace && entry.scope === input.installationScope,
    )
  if (!genomeEntry) return undefined
  const snapshot = await materializeEmbeddedPackageSnapshot({
    namespace: genomeEntry.namespace,
    id: genomeEntry.id,
    files: genomeEntry.files,
  })
  return loadCatalogPackage(snapshot.root, { canonicalFolder: false })
}

async function discoverIdentityLocation(
  location: ExpertSquadPackageLocations.Location,
): Promise<InstalledPackageIdentity[]> {
  const base = location.packagesRoot
  const packages: InstalledPackageIdentity[] = []
  const context = `${location.kind} OpenCorvus config expert-squads`
  for (const namespaceEntry of await readOptionalDirectoryEntries(base, context)) {
    if (!namespaceEntry.isDirectory()) {
      throw new Error(`${context}.${namespaceEntry.name}: expected namespace directory`)
    }
    const namespaceRoot = path.join(base, namespaceEntry.name)
    if (await fileExists(path.join(namespaceRoot, MANIFEST))) {
      throw new Error(
        `${context}/${namespaceEntry.name}: direct package roots are not supported; expected <namespace>/<id>`,
      )
    }
    for (const entry of await readOptionalDirectoryEntries(namespaceRoot, `${context}/${namespaceEntry.name}`)) {
      if (!entry.isDirectory()) {
        throw new Error(`Expert squad target exists and is not a directory: ${path.join(namespaceRoot, entry.name)}`)
      }
      packages.push(await readDiskIdentity(path.join(namespaceRoot, entry.name), location.kind))
    }
  }
  return packages
}

function discoveryIssue(issues: DiscoveryIssue[], input: Omit<DiscoveryIssue, "message">, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  // Discovery isolates invalid packages. Its diagnostic must satisfy the same
  // bounded contract even when a schema error describes many invalid fields.
  const suffix = `\n[truncated; original length: ${message.length} characters]`
  issues.push(
    DiscoveryIssue.parse({
      ...input,
      message:
        message.length <= DISCOVERY_MESSAGE_MAX_LENGTH
          ? message
          : message.slice(0, DISCOVERY_MESSAGE_MAX_LENGTH - suffix.length) + suffix,
    }),
  )
}

async function discoverIdentityLocationAvailable(
  location: ExpertSquadPackageLocations.Location,
): Promise<DiscoveryResult<AvailableInstalledPackageIdentity>> {
  const base = location.packagesRoot
  const items: AvailableInstalledPackageIdentity[] = []
  const issues: DiscoveryIssue[] = []
  const context = `${location.kind} OpenCorvus config expert-squads`
  let namespaces: Dirent[]
  try {
    namespaces = await readOptionalDirectoryEntries(base, context)
  } catch (error) {
    discoveryIssue(issues, { phase: "location.scan", location: base }, error)
    return { items, issues }
  }
  for (const namespaceEntry of namespaces) {
    const namespaceRoot = path.join(base, namespaceEntry.name)
    if (!namespaceEntry.isDirectory()) {
      discoveryIssue(
        issues,
        { phase: "namespace.scan", location: namespaceRoot, namespace: namespaceEntry.name },
        new Error(`${context}.${namespaceEntry.name}: expected namespace directory`),
      )
      continue
    }
    if (await fileExists(path.join(namespaceRoot, MANIFEST))) {
      discoveryIssue(
        issues,
        { phase: "namespace.scan", location: namespaceRoot, namespace: namespaceEntry.name },
        new Error(
          `${context}/${namespaceEntry.name}: direct package roots are not supported; expected <namespace>/<id>`,
        ),
      )
      continue
    }
    let entries: Dirent[]
    try {
      entries = await readOptionalDirectoryEntries(namespaceRoot, `${context}/${namespaceEntry.name}`)
    } catch (error) {
      discoveryIssue(
        issues,
        { phase: "namespace.scan", location: namespaceRoot, namespace: namespaceEntry.name },
        error,
      )
      continue
    }
    for (const entry of entries) {
      const packageRoot = path.join(namespaceRoot, entry.name)
      if (!entry.isDirectory()) {
        discoveryIssue(
          issues,
          {
            phase: "package.identity",
            location: packageRoot,
            namespace: namespaceEntry.name,
            id: entry.name,
          },
          new Error(`Expert squad target exists and is not a directory: ${packageRoot}`),
        )
        continue
      }
      const manifestPath = path.join(packageRoot, MANIFEST)
      try {
        items.push(await readDiskIdentity(packageRoot, location.kind))
      } catch (error) {
        discoveryIssue(
          issues,
          {
            phase: "package.identity",
            location: manifestPath,
            namespace: namespaceEntry.name,
            id: entry.name,
          },
          error,
        )
      }
    }
  }
  return { items, issues }
}

function uniqueAvailableIdentitiesInScope(
  discovered: DiscoveryResult<AvailableInstalledPackageIdentity>,
): DiscoveryResult<AvailableInstalledPackageIdentity> {
  const issues = [...discovered.issues]
  const byID = new Map<string, AvailableInstalledPackageIdentity>()
  const quarantined = new Set<string>()
  for (const identity of discovered.items) {
    if (quarantined.has(identity.id)) {
      discoveryIssue(
        issues,
        { phase: "identity.duplicate", location: identity.root, namespace: identity.namespace, id: identity.id },
        new Error(`duplicate expert squad id "${identity.id}" includes ${identity.root}`),
      )
      continue
    }
    const existing = byID.get(identity.id)
    if (!existing) {
      byID.set(identity.id, identity)
      continue
    }
    byID.delete(identity.id)
    quarantined.add(identity.id)
    const message = `duplicate expert squad id "${identity.id}" in ${identity.location} scope at ${existing.root} and ${identity.root}`
    for (const duplicate of [existing, identity]) {
      discoveryIssue(
        issues,
        {
          phase: "identity.duplicate",
          location: duplicate.root,
          namespace: duplicate.namespace,
          id: duplicate.id,
        },
        new Error(message),
      )
    }
  }
  return { items: [...byID.values()], issues }
}

async function discoverAvailableIdentitiesFromLocation(
  location: ExpertSquadPackageLocations.Location,
): Promise<DiscoveryResult<AvailableInstalledPackageIdentity>> {
  return uniqueAvailableIdentitiesInScope(await discoverIdentityLocationAvailable(location))
}

function reservedIDs(discovered: DiscoveryResult<InstalledPackageIdentity>): Set<string> {
  const ids = new Set(discovered.items.map((identity) => identity.id))
  for (const issue of discovered.issues) {
    if (issue.id && ID.safeParse(issue.id).success) ids.add(issue.id)
  }
  return ids
}

async function materializeGenomeIdentities(input: {
  projectDirectory?: string
  scope: "global" | "project"
  targetID?: string
  excludeIDs?: ReadonlySet<string>
}): Promise<DiscoveryResult<AvailableInstalledPackageIdentity>> {
  const entries = genomeProvider?.list({ projectDirectory: input.projectDirectory, scope: input.scope }) ?? []
  if (!entries.length) return { items: [], issues: [] }
  const items: AvailableInstalledPackageIdentity[] = []
  const issues: DiscoveryIssue[] = []
  for (const entry of entries) {
    if (entry.scope !== input.scope || (input.targetID && entry.id !== input.targetID)) continue
    if (input.excludeIDs?.has(entry.id)) continue
    try {
      const snapshot = await materializeEmbeddedPackageSnapshot({
        namespace: entry.namespace,
        id: entry.id,
        files: entry.files,
      })
      const manifestPath = path.join(snapshot.root, MANIFEST)
      const rawManifest = parseJsoncText(entry.files[MANIFEST] ?? "", manifestPath)
      items.push({
        ...parseInstalledIdentity(rawManifest, { source: "genome", root: snapshot.root, namespace: entry.namespace, id: entry.id }),
        source: "genome",
        root: snapshot.root,
        manifestPath,
        location: entry.scope,
        rawManifest,
      })
    } catch (error) {
      discoveryIssue(
        issues,
        {
          phase: "package.identity",
          location: `genome:${entry.scope}:expert-squads/${entry.id}`,
          namespace: entry.namespace,
          id: entry.id,
        },
        error,
      )
    }
  }
  return { items, issues }
}

async function discoverEffectiveIdentities(projectDirectory: string): Promise<{
  effective: DiscoveryResult<AvailableInstalledPackageIdentity>
  installations: AvailableInstalledPackageIdentity[]
  projectByID: Map<string, AvailableInstalledPackageIdentity>
  globalByID: Map<string, AvailableInstalledPackageIdentity>
}> {
  const [diskGlobal, diskProject] = await Promise.all([
    discoverAvailableIdentitiesFromLocation(ExpertSquadPackageLocations.global()),
    discoverAvailableIdentitiesFromLocation(ExpertSquadPackageLocations.project(projectDirectory)),
  ])
  const [genomeGlobal, genomeProject] = await Promise.all([
    materializeGenomeIdentities({ projectDirectory, scope: "global", excludeIDs: reservedIDs(diskGlobal) }),
    materializeGenomeIdentities({ projectDirectory, scope: "project", excludeIDs: reservedIDs(diskProject) }),
  ])
  const global = uniqueAvailableIdentitiesInScope({
    items: [...diskGlobal.items, ...genomeGlobal.items],
    issues: [...diskGlobal.issues, ...genomeGlobal.issues],
  })
  const project = uniqueAvailableIdentitiesInScope({
    items: [...diskProject.items, ...genomeProject.items],
    issues: [...diskProject.issues, ...genomeProject.issues],
  })
  const projectReservations = reservedIDs(project)
  const projectByID = new Map(project.items.map((identity) => [identity.id, identity]))
  const globalByID = new Map(global.items.map((identity) => [identity.id, identity]))
  return {
    effective: {
      items: [...global.items.filter((identity) => !projectReservations.has(identity.id)), ...project.items],
      issues: [...global.issues, ...project.issues],
    },
    installations: [...global.items, ...project.items],
    projectByID,
    globalByID,
  }
}

export async function discoverAvailableIdentities(
  projectDirectory: string,
  options: { view?: "effective" | "installations"; reconcileEvolutionMutations?: boolean } = {},
): Promise<DiscoveryResult<AvailableInstalledPackageIdentity>> {
  if (options.reconcileEvolutionMutations !== false)
    await reconcilePendingPackageMutations(projectDirectory)
  const result = await discoverEffectiveIdentities(projectDirectory)
  return options.view === "installations"
    ? { items: result.installations, issues: result.effective.issues }
    : result.effective
}

export async function discoverGlobalAvailableIdentities(): Promise<DiscoveryResult<AvailableInstalledPackageIdentity>> {
  await reconcilePendingGlobalPackageMutations()
  const diskGlobal = await discoverAvailableIdentitiesFromLocation(ExpertSquadPackageLocations.global())
  const genomeGlobal = await materializeGenomeIdentities({ scope: "global", excludeIDs: reservedIDs(diskGlobal) })
  return uniqueAvailableIdentitiesInScope({
    items: [...diskGlobal.items, ...genomeGlobal.items],
    issues: [...diskGlobal.issues, ...genomeGlobal.issues],
  })
}

async function discoverAvailableFromIdentities(
  discovered: DiscoveryResult<AvailableInstalledPackageIdentity>,
): Promise<DiscoveryResult<CatalogDeclaration>> {
  const items: CatalogDeclaration[] = []
  const issues = [...discovered.issues]
  for (const identity of discovered.items) {
    const canonicalFolder = identity.source === "disk"
    try {
      items.push({
        ...(identity.rawManifest === undefined
          ? await loadCatalogDeclaration(identity.root, { canonicalFolder })
          : await readPackageDeclaration(identity.root, {
              canonicalFolder,
              rawManifest: identity.rawManifest,
            })),
        installationScope: identity.location,
      })
    } catch (error) {
      discoveryIssue(
        issues,
        {
          phase: "package.catalog",
          location: identity.root,
          namespace: identity.namespace,
          id: identity.id,
        },
        error,
      )
    }
  }
  return { items, issues }
}

async function revision(
  identity: InstalledPackageIdentity,
  loaded: CatalogDeclaration,
): Promise<ResolvedPackageRevision> {
  return ResolvedPackageRevisionSchema.parse({
    scope: identity.location,
    namespace: identity.namespace,
    id: identity.id,
    root: identity.root,
    version: loaded.version,
    package_digest: await packageDigest(identity.root),
  })
}

async function discoverAvailableUncached(
  projectDirectory: string,
): Promise<EffectiveDiscoveryResult<CatalogDeclaration>> {
  const identities = await discoverEffectiveIdentities(projectDirectory)
  const inventory = await discoverAvailableFromIdentities({ items: identities.installations, issues: [] })
  const inventoryByRoot = new Map(inventory.items.map((entry) => [Filesystem.normalizePath(entry.root), entry]))
  const effectiveItems = identities.effective.items.flatMap((identity) => {
    const entry = inventoryByRoot.get(Filesystem.normalizePath(identity.root))
    return entry ? [entry] : []
  })
  const warnings: DiscoveryWarning[] = []
  for (const [id, projectIdentity] of identities.projectByID) {
    const globalIdentity = identities.globalByID.get(id)
    if (!globalIdentity) continue
    const projectEntry = inventoryByRoot.get(Filesystem.normalizePath(projectIdentity.root))
    const globalEntry = inventoryByRoot.get(Filesystem.normalizePath(globalIdentity.root))
    if (!projectEntry || !globalEntry) continue
    const [effectiveRevision, shadowedRevision] = await Promise.all([
      revision(projectIdentity, projectEntry),
      revision(globalIdentity, globalEntry),
    ])
    warnings.push(
      DiscoveryWarning.parse({
        code: "project_overrides_global",
        severity: "warning",
        logical_id: id,
        effective: effectiveRevision,
        shadowed: shadowedRevision,
      }),
    )
  }
  return {
    items: effectiveItems,
    issues: [...identities.effective.issues, ...inventory.issues],
    installations: inventory.items,
    warnings,
  }
}

export async function discoverAvailable(
  projectDirectory: string,
  options: { reconcileEvolutionMutations?: boolean } = {},
): Promise<EffectiveDiscoveryResult<CatalogDeclaration>> {
  if (options.reconcileEvolutionMutations !== false) {
    await reconcilePendingPackageMutations(projectDirectory)
  }
  return stableInventory(async (generation) => {
    const key = JSON.stringify([Filesystem.normalizePath(projectDirectory), generation])
    const active = availableInventories.get(key) as Promise<EffectiveDiscoveryResult<CatalogDeclaration>> | undefined
    if (active) {
      const existing = await active
      if (existing.issues.length === 0) return existing
      const rechecked = await discoverAvailableUncached(projectDirectory)
      if (!isDeepStrictEqual(rechecked.issues, existing.issues) || rechecked.items.length !== existing.items.length) {
        await clearInventoryProjections()
      }
      return rechecked
    }
    const inventory = discoverAvailableUncached(projectDirectory)
    availableInventories.delete(key)
    availableInventories.set(key, inventory)
    if (availableInventories.size > 64) availableInventories.delete(availableInventories.keys().next().value!)
    try {
      return await inventory
    } catch (error) {
      if (availableInventories.get(key) === inventory) availableInventories.delete(key)
      throw error
    }
  }, () => genomeCacheIdentity(projectDirectory))
}

export async function discoverGlobalAvailable(): Promise<DiscoveryResult<CatalogDeclaration>> {
  const load = async () => discoverAvailableFromIdentities(await discoverGlobalAvailableIdentities())
  return stableInventory(async (generation) => {
    const key = JSON.stringify([null, generation])
    const active = availableInventories.get(key) as Promise<DiscoveryResult<CatalogDeclaration>> | undefined
    if (active) return active
    const inventory = load()
    availableInventories.delete(key)
    availableInventories.set(key, inventory)
    if (availableInventories.size > 64) availableInventories.delete(availableInventories.keys().next().value!)
    try {
      return await inventory
    } catch (error) {
      if (availableInventories.get(key) === inventory) availableInventories.delete(key)
      throw error
    }
  }, () => genomeCacheIdentity())
}

/** Resolve a single installation under its mutation lease. Other IDs do not own this target. */
export async function resolveInstalledIdentity(input: {
  projectDirectory: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  id: string
}) {
  const id = ID.parse(input.id)
  const location = ExpertSquadPackageLocations.resolve(input.installationScope, input.projectDirectory)
  const matches: AvailableInstalledPackageIdentity[] = []
  for (const namespace of await readOptionalDirectoryEntries(location.packagesRoot, "expert-squads")) {
    if (!namespace.isDirectory()) continue
    const namespaceRoot = path.join(location.packagesRoot, namespace.name)
    const root = path.join(namespaceRoot, id)
    const target = await lstatIfExists(root)
    if (!target) continue
    if (!target.isDirectory() || await fileExists(path.join(namespaceRoot, MANIFEST))) {
      throw new Error(`Invalid installed package root: ${root}`)
    }
    matches.push(await readDiskIdentity(root, location.kind))
  }
  if (matches.length === 0) {
    const genome = await materializeGenomeIdentities({
      projectDirectory: input.projectDirectory, scope: location.kind, targetID: id,
    })
    if (genome.issues.length) throw new Error(genome.issues[0].message)
    matches.push(...genome.items)
  }
  if (matches.length > 1) throw new Error(`duplicate expert squad id "${id}" in ${location.kind} scope`)
  return matches[0]
}

export async function discoverInstalledPackageIdentities(
  projectDirectory: string,
  options: { reconcileEvolutionMutations?: boolean } = {},
): Promise<InstalledPackageIdentity[]> {
  if (options.reconcileEvolutionMutations !== false) {
    await reconcilePendingPackageMutations(projectDirectory)
  }
  const packages: InstalledPackageIdentity[] = []
  for (const location of ExpertSquadPackageLocations.discover(projectDirectory)) {
    const seen = new Map<string, string>()
    for (const identity of await discoverIdentityLocation(location)) {
      const existingRoot = seen.get(identity.id)
      if (existingRoot) {
        throw new Error(
          `duplicate expert squad id "${identity.id}" in ${location.kind} scope at ${existingRoot} and ${identity.root}`,
        )
      }
      seen.set(identity.id, identity.root)
      packages.push(identity)
    }
    const genomeResult = await materializeGenomeIdentities({
      projectDirectory,
      scope: location.kind,
      excludeIDs: new Set(seen.keys()),
    })
    for (const identity of genomeResult.items) {
      seen.set(identity.id, identity.root)
      packages.push(identity)
    }
  }
  return packages
}
