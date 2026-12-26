import z from "zod"
import { Filesystem } from "@/util/filesystem"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import path from "path"
import { ExpertSquadVersionSchema } from "../version"
import {
  InstalledIdentity,
  MANIFEST,
  isImmutableSnapshotRoot,
  type DiscoveryResult,
  type CatalogDeclaration,
  type EffectiveDiscoveryResult,
} from "./contract"

// Shared leaf: tree inspection and discovery must enforce the same identity
// without introducing a tree -> inventory -> tree dependency.
export function parseInstalledIdentity(
  rawManifest: unknown,
  physical: { source: "disk"; root: string } | { source: "genome"; root: string; namespace: string; id: string },
) {
  const { root, source } = physical
  const manifestPath = path.join(root, MANIFEST)
  const identity = InstalledIdentity.parse(rawManifest)
  const namespace = source === "disk" ? path.basename(path.dirname(root)) : physical.namespace
  const id = source === "disk" ? path.basename(root) : physical.id
  if (
    (source === "genome") !== isImmutableSnapshotRoot(root) ||
    identity.id !== id ||
    identity.namespace !== namespace
  ) {
    throw new Error(`expert squad manifest ${manifestPath} must match canonical namespace/id ${namespace}/${id}`)
  }
  const version = ExpertSquadVersionSchema.safeParse(identity.version)
  return {
    namespace,
    id,
    version: version.success ? version.data : null,
    schemaVersion: typeof identity.schema_version === "number" ? identity.schema_version : null,
  }
}

export const availableInventories = new Map<
  string,
  Promise<EffectiveDiscoveryResult<CatalogDeclaration> | DiscoveryResult<CatalogDeclaration>>
>()

let availableInventoryGeneration = 0

function installationRevisionPath() {
  return path.join(ExpertSquadPackageLocations.global().configRoot, "expert-squad-installation-revision.json")
}

export async function catalogInventoryGeneration(): Promise<string> {
  const file = installationRevisionPath()
  try {
    const marker = z
      .strictObject({ version: z.literal(1), revision: z.string().uuid() })
      .parse(await Filesystem.readJson(file))
    return `${file}:${marker.revision}:${availableInventoryGeneration}`
  } catch (error) {
    if (!Filesystem.isEnoent(error)) throw error
    return `${file}:initial:${availableInventoryGeneration}`
  }
}

export async function stableInventory<T>(
  read: (generation: string) => Promise<T>,
  contextIdentity?: () => string,
): Promise<T> {
  const generationForRead = async () => {
    const generation = await catalogInventoryGeneration()
    return contextIdentity ? JSON.stringify([generation, contextIdentity()]) : generation
  }
  for (;;) {
    const generation = await generationForRead()
    const result = await read(generation)
    if (generation === (await generationForRead())) return result
  }
}

export async function invalidateAvailable() {
  await Filesystem.writeAtomic(
    installationRevisionPath(),
    JSON.stringify({ version: 1, revision: crypto.randomUUID() }),
    0o600,
  )
  await clearInventoryProjections()
}

export async function clearInventoryProjections() {
  availableInventoryGeneration++
  availableInventories.clear()
  const { CapabilityCatalogCache } = await import("@/capability/catalog")
  await CapabilityCatalogCache.invalidate("expert-squad-registry")
}
