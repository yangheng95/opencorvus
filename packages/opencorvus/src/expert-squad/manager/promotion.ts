import { ExpertSquadPackageLocations } from "../locations"
import type { DurableMutationReceipt, PackageMutationReceipt } from "./contracts"
import { ExpertSquadRegistry } from "../registry"
import { assertNoBuiltInCollision } from "./identity-and-recovery"
import { publishLoadedSourceDirectory } from "./publication"

export async function promotePackageRevision(input: {
  projectDirectory: string
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  expectedCurrentPackageDigest: string
  promotePackageDigest: string
  durableReceipt: DurableMutationReceipt
}): Promise<PackageMutationReceipt> {
  const id = ExpertSquadRegistry.parseID(input.id, "expert squad promotion id")
  const candidate = await ExpertSquadRegistry.loadPackageRevisionSnapshot(input.promotePackageDigest)
  if (candidate.id !== id) {
    throw new Error(`Expert squad promotion identity mismatch: expected ${id}, snapshot contains ${candidate.id}`)
  }
  assertNoBuiltInCollision(candidate.id)
  return publishLoadedSourceDirectory({
    projectDirectory: input.projectDirectory,
    sourceDirectory: candidate.root,
    loaded: candidate,
    expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
    replacementOperation: "replaced",
    durableReceipt: input.durableReceipt,
    targetLocation: ExpertSquadPackageLocations.resolve(input.installationScope, input.projectDirectory),
  })
}
