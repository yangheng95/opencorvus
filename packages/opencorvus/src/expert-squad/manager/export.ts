import { resolveInstalledIdentity } from "../registry/inventory"
import { mkdtemp, mkdir, open, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS as limits } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import { EXPERT_SQUAD_INSTALLATION_METADATA_FILE } from "../installation-metadata"
import { readRequiredDirectoryEntries } from "../registry/tree"
import { writeArchiveFiles } from "../package-archive-input"
import { ExpertSquadArchive } from "../archive"
import { ExpertSquadRegistry } from "../registry"
import path from "path"
import type { ExportInput, ExportResult } from "./contracts"
import { ExpertSquadInstallLock } from "../install-lock"
import { reconcilePendingPackageMutationUnderLease, assertInsideLocation } from "./identity-and-recovery"
import { ExpertSquadPackageLocations } from "../locations"

async function capturePackageFiles(root: string) {
  const files: ExpertSquadArchive.Entry[] = []
  const seen = new Set<string>()
  let total = 0
  async function walk(current: string) {
    const allowed = current === root ? new Set([EXPERT_SQUAD_INSTALLATION_METADATA_FILE]) : new Set<string>()
    for (const entry of await readRequiredDirectoryEntries(current, "expert squad export", allowed)) {
      if (allowed.has(entry.name)) continue
      const child = path.join(current, entry.name)
      const relative = path.relative(root, child).split(path.sep).join("/")
      const name = ExpertSquadArchive.canonicalEntryPath(relative, seen, entry.isDirectory())
      if (entry.isDirectory()) {
        await walk(child)
        continue
      }
      if (!entry.isFile()) throw new Error(`Expert squad export requires a regular file: ${name}`)
      if (files.length >= limits.entries) throw new Error("Expert squad archive entry count exceeds limit")
      const handle = await open(child, "r")
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > limits.fileBytes || total + stat.size > limits.totalUnpackedBytes)
          throw new Error(`Expert squad export file exceeds archive budget: ${name}`)
        // Bound the physical read as well. A growing source cannot consume the
        // remaining budget or silently yield a truncated member.
        const bytes = Buffer.alloc(stat.size + 1)
        let offset = 0
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        if (offset !== stat.size) throw new Error(`Expert squad export file changed during capture: ${name}`)
        total += offset
        files.push({ path: name, bytes: bytes.subarray(0, offset) })
      } finally {
        await handle.close()
      }
    }
  }
  await walk(root)
  return files
}

export async function exportArchive(input: ExportInput): Promise<ExportResult> {
  const id = ExpertSquadRegistry.parseID(input.id, "export id")
  return ExpertSquadInstallLock.run(id, async (lease) => {
    await reconcilePendingPackageMutationUnderLease({ projectDirectory: input.projectDirectory, id, lease })
    const entry = await resolveInstalledIdentity({ ...input, id })
    if (!entry) throw new Error(`Expert squad package does not exist: ${id}`)
    const root = entry.root
    if (entry.source === "disk") {
      assertInsideLocation({
        locations: ExpertSquadPackageLocations.discover(input.projectDirectory),
        child: root,
        context: "expert squad export root",
      })
    }
    const files = await capturePackageFiles(root)
    // Keep folder identity checks and full registry validation, including the
    // package digest, on a private materialization of these exact bytes.
    const staging = await mkdtemp(path.join(tmpdir(), "expert-squad-export-"))
    try {
      const snapshot = path.join(staging, path.basename(path.dirname(root)), path.basename(root))
      await mkdir(snapshot, { recursive: true })
      await writeArchiveFiles(snapshot, files)
      const loaded = await ExpertSquadRegistry.loadPackage(snapshot)
      return await ExpertSquadArchive.create({
        namespace: loaded.namespace,
        id: loaded.id,
        version: loaded.version,
        packageDigest: loaded.packageDigest,
        files,
      })
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  })
}
