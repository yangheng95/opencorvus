import z from "zod"
import { Filesystem } from "@/util/filesystem"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import path from "path"
import { type DiscoveryResult, type CatalogDeclaration, type EffectiveDiscoveryResult } from "./contract"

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

export async function stableInventory<T>(read: (generation: string) => Promise<T>): Promise<T> {
  for (;;) {
    const generation = await catalogInventoryGeneration()
    const result = await read(generation)
    if (generation === (await catalogInventoryGeneration())) return result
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
