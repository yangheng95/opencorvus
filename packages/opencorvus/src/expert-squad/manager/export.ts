import { readdir } from "fs/promises"
import { ExpertSquadArchive } from "../archive"
import { ExpertSquadRegistry } from "../registry"
import path from "path"
import type { ExportInput, ExportResult } from "./contracts"
import { ExpertSquadInstallLock } from "../install-lock"
import { reconcilePendingPackageMutationUnderLease, assertInsideLocation } from "./identity-and-recovery"
import { ExpertSquadPackageLocations } from "../locations"
import { Filesystem } from "@/util/filesystem"

async function collectPackageFiles(root: string) {
  const files: string[] = []
  async function walk(current: string) {
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) =>
      ExpertSquadArchive.compareUTF8(a.name, b.name),
    )
    for (const entry of entries) {
      if (entry.isSymbolicLink()) throw new Error(`Expert squad package export rejects symbolic link: ${entry.name}`)
      if (ExpertSquadRegistry.isRuntimeInternalEntry(entry.name, entry.isDirectory())) {
        continue
      }
      const child = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(child)
        continue
      }
      if (!entry.isFile()) continue
      const relativePath = path.relative(root, child)
      if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
        throw new Error(`Expert squad package export path escapes package root: ${child}`)
      }
      files.push(relativePath)
    }
  }
  await walk(root)
  return files
}

export async function exportArchive(input: ExportInput): Promise<ExportResult> {
  const id = ExpertSquadRegistry.parseID(input.id, "export id")
  return ExpertSquadInstallLock.run(id, async (lease) => {
    await reconcilePendingPackageMutationUnderLease({ projectDirectory: input.projectDirectory, id, lease })
    const entries = await ExpertSquadRegistry.discoverInstalledPackageIdentities(input.projectDirectory, {
      reconcileEvolutionMutations: false,
    })
    const entry = entries.find((candidate) => candidate.id === id && candidate.location === input.installationScope)
    if (!entry) throw new Error(`Expert squad package does not exist: ${id}`)
    const root = entry.root
    if (!ExpertSquadRegistry.isImmutableSnapshotRoot(root)) {
      assertInsideLocation({
        locations: ExpertSquadPackageLocations.discover(input.projectDirectory),
        child: root,
        context: "expert squad export root",
      })
    }
    const loaded = await ExpertSquadRegistry.loadPackage(root)
    const files = (await collectPackageFiles(root)).sort((left, right) =>
      ExpertSquadArchive.compareUTF8(left.replace(/\\/g, "/"), right.replace(/\\/g, "/")),
    )
    return ExpertSquadArchive.create({
      namespace: loaded.namespace,
      id: loaded.id,
      version: loaded.version,
      packageDigest: loaded.packageDigest,
      files: await Promise.all(
        files.map(async (file) => ({
          path: file.split(path.sep).join("/"),
          bytes: new Uint8Array(await Filesystem.readArrayBuffer(path.join(root, file))),
        })),
      ),
    })
  })
}
