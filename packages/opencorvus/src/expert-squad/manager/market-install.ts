import { ExpertSquadPackageLocations } from "../locations"
import type { InstallPayloadResult, UpdateResult, PackageMutationReceipt } from "./contracts"
import { ExpertSquadRegistry } from "../registry"
import { payloadPackageSources } from "../../../generated/expert-squad-payload"
import { installPayloadPackageSource, validatePayloadPackageSource, importArchive } from "./import"
import { PackageUpdateClient } from "@/package-update/client"
import { Filesystem } from "@/util/filesystem"

export async function installPayloadPackage(input: {
  projectDirectory: string
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
}): Promise<InstallPayloadResult> {
  const id = ExpertSquadRegistry.parseID(input.id, "expert squad market package id")
  const source = payloadPackageSources.find((candidate) => candidate.id === id)
  if (!source) throw new Error(`Expert squad market package not found: ${id}`)
  return installPayloadPackageSource({
    projectDirectory: input.projectDirectory,
    source,
    loaded: validatePayloadPackageSource(source),
    installationScope: input.installationScope,
  })
}

export async function updatePackage(input: {
  projectDirectory: string
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  source: PackageUpdateClient.Source
  expectedCurrentPackageDigest: string
  beforeReplace?: (loaded: ExpertSquadRegistry.LoadedPackage) => Promise<void>
}): Promise<UpdateResult> {
  const id = ExpertSquadRegistry.parseID(input.id, "expert squad update id")
  if (input.source === "builtin") {
    const source = payloadPackageSources.find((candidate) => candidate.id === id)
    if (!source) throw new Error(`Built-in expert squad update not found: ${id}`)
    const loaded = validatePayloadPackageSource(source)
    const receipt = await installPayloadPackageSource({
      projectDirectory: input.projectDirectory,
      source,
      loaded,
      installationScope: input.installationScope,
      expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
      beforeReplace: input.beforeReplace,
    })
    return { receipt, source: input.source }
  }

  const archive = await PackageUpdateClient.fetchArchive({ kind: "expert_squad", identity: id })
  const result = await importArchive({
    projectDirectory: input.projectDirectory,
    archiveBase64: Buffer.from(archive.bytes).toString("base64"),
    filename: `${id}.zip`,
    installationScope: input.installationScope,
    expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
    expectedID: id,
    expectedVersion: archive.version,
    beforeReplace: input.beforeReplace,
  })
  return { receipt: result, source: input.source }
}

const obsoleteRepairsInFlight = new Map<string, Promise<PackageMutationReceipt | undefined>>()

export async function repairObsoleteBundledPackages(input: {
  projectDirectory: string
  beforeReplace?: (
    loaded: ExpertSquadRegistry.LoadedPackage,
    target: { id: string; installationScope: ExpertSquadPackageLocations.InstallationScope },
  ) => Promise<void>
}) {
  const repaired: PackageMutationReceipt[] = []
  const failures: Array<{ id: string; installationScope: "project" | "global"; message: string }> = []
  const inventory = await ExpertSquadRegistry.discoverAvailableIdentities(input.projectDirectory, {
    view: "installations",
  })
  for (const identity of inventory.items) {
    const source = payloadPackageSources.find(
      (source) => source.namespace === identity.namespace && source.id === identity.id,
    )
    if (!source) continue
    const current = ExpertSquadRegistry.SCHEMA_VERSION
    if (
      identity.schemaVersion === null ||
      !Number.isInteger(identity.schemaVersion) ||
      identity.schemaVersion < 1 ||
      identity.schemaVersion >= current
    )
      continue
    try {
      const key = Filesystem.normalizePath(identity.root)
      let pending = obsoleteRepairsInFlight.get(key)
      if (!pending) {
        pending = (async () => {
          const before = await ExpertSquadRegistry.readInstalledPackageRevision(identity.root)
          // Recheck the captured manifest, not just the earlier inventory observation.
          if (
            before.schemaVersion === null ||
            !Number.isInteger(before.schemaVersion) ||
            before.schemaVersion < 1 ||
            before.schemaVersion >= current
          )
            return
          const result = await updatePackage({
            projectDirectory: input.projectDirectory,
            id: identity.id,
            installationScope: identity.location,
            source: "builtin",
            expectedCurrentPackageDigest: before.packageDigest,
            beforeReplace: input.beforeReplace
              ? (loaded) =>
                  input.beforeReplace!(loaded, {
                    id: identity.id,
                    installationScope: identity.location,
                  })
              : undefined,
          })
          return result.receipt
        })()
        obsoleteRepairsInFlight.set(key, pending)
      }
      try {
        const receipt = await pending
        if (receipt) repaired.push(receipt)
      } finally {
        if (obsoleteRepairsInFlight.get(key) === pending) obsoleteRepairsInFlight.delete(key)
      }
    } catch (error) {
      failures.push({
        id: identity.id,
        installationScope: identity.location,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { repaired, failures }
}
