import type { ImportArchiveInput, PackageMutationReceipt, ReleasePayloadResult } from "./contracts"
import { Global } from "@/global"
import { ExpertSquadCleanup } from "../cleanup"
import { writeArchiveFiles, readArchiveFiles, normalizePayloadPath, assertInside } from "../package-archive-input"
import { ExpertSquadRegistry } from "../registry"
import { installSourceDirectory } from "./publication"
import { rm } from "fs/promises"
import { payloadPackageSources } from "../../../generated/expert-squad-payload"
import path from "path"
import { Filesystem } from "@/util/filesystem"
import { ExpertSquadPackageLocations } from "../locations"

export async function importArchive(input: ImportArchiveInput): Promise<PackageMutationReceipt> {
  const sourceRoot = await Global.createTemporaryDirectory("expert-squad-archive-")
  return ExpertSquadCleanup.run(
    async () => {
      await writeArchiveFiles(sourceRoot, await readArchiveFiles(input))
      if (input.expectedNamespace || input.expectedID || input.expectedVersion || input.expectedPackageDigest) {
        const loaded = await ExpertSquadRegistry.loadSourcePackage(sourceRoot)
        if (input.expectedNamespace && loaded.namespace !== input.expectedNamespace) {
          throw new Error(
            `Expert squad update namespace mismatch: expected ${input.expectedNamespace}, received ${loaded.namespace}`,
          )
        }
        if (input.expectedID && loaded.id !== input.expectedID) {
          throw new Error(`Expert squad update identity mismatch: expected ${input.expectedID}, received ${loaded.id}`)
        }
        if (input.expectedVersion && loaded.version !== input.expectedVersion) {
          throw new Error(
            `Expert squad update version mismatch: expected ${input.expectedVersion}, received ${loaded.version}`,
          )
        }
        if (input.expectedPackageDigest && loaded.packageDigest !== input.expectedPackageDigest) {
          throw new Error(
            `Expert squad package digest mismatch: expected ${input.expectedPackageDigest}, received ${loaded.packageDigest}`,
          )
        }
      }
      return await installSourceDirectory({
        projectDirectory: input.projectDirectory,
        sourceDirectory: sourceRoot,
        installationScope: input.installationScope,
        expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
        beforeReplace: input.beforeReplace,
      })
    },
    () => rm(sourceRoot, { recursive: true, force: true }),
    ExpertSquadCleanup.archiveImportFailureMessage,
  )
}

export function validatePayloadPackageSource(source: ExpertSquadRegistry.EmbeddedPackageSource) {
  const loaded = ExpertSquadRegistry.loadEmbeddedPackage(source)
  for (const relativePath of Object.keys(source.files)) normalizePayloadPath(relativePath)
  return loaded
}

async function writePayloadPackageSource(sourceRoot: string, source: (typeof payloadPackageSources)[number]) {
  validatePayloadPackageSource(source)
  for (const [relativePath, content] of Object.entries(source.files)) {
    const normalizedPath = normalizePayloadPath(relativePath)
    const target = path.join(sourceRoot, ...normalizedPath.split("/"))
    assertInside(sourceRoot, target, "expert squad payload file")
    await Filesystem.write(target, ExpertSquadRegistry.embeddedPackageFileBytes(content))
  }
}

export async function installPayloadPackageSource(input: {
  projectDirectory: string
  source: (typeof payloadPackageSources)[number]
  loaded: ExpertSquadRegistry.EmbeddedPackage
  installationScope: ExpertSquadPackageLocations.InstallationScope
  expectedCurrentPackageDigest?: string
  beforeReplace?: (loaded: ExpertSquadRegistry.LoadedPackage) => Promise<void>
}): Promise<PackageMutationReceipt> {
  const sourceRoot = await Global.createTemporaryDirectory("expert-squad-payload-")
  try {
    await writePayloadPackageSource(sourceRoot, input.source)
    return await installSourceDirectory({
      projectDirectory: input.projectDirectory,
      sourceDirectory: sourceRoot,
      installationScope: input.installationScope,
      expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
      allowUnchangedSameBytes: true,
      beforeReplace: input.beforeReplace,
    })
  } finally {
    await rm(sourceRoot, { recursive: true, force: true })
  }
}

export async function releasePayloadPackages(input: { projectDirectory: string }): Promise<ReleasePayloadResult> {
  const installed: PackageMutationReceipt[] = []
  const skipped: PackageMutationReceipt[] = []

  for (const source of payloadPackageSources) {
    const loaded = validatePayloadPackageSource(source)
    const receipt = await installPayloadPackageSource({
      projectDirectory: input.projectDirectory,
      source,
      loaded,
      installationScope: "project",
    })
    if (receipt.operation === "installed") installed.push(receipt)
    else skipped.push(receipt)
  }

  return { installed, skipped }
}
