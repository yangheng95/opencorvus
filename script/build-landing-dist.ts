#!/usr/bin/env bun

import { $ } from "bun"
import archiver from "archiver"
import { open, readdir, rename, rm, stat } from "node:fs/promises"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import type { WebsiteDownloadManifest } from "./generate-website-download-manifest"

export type LandingDistArchiveResult = {
  archivePath: string
  bytes: number
  entries: string[]
}

async function inventoryFiles(root: string, relativeRoot = ""): Promise<string[]> {
  const directory = path.join(root, relativeRoot)
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const relativePath = path.join(relativeRoot, entry.name)
    if (entry.isDirectory()) files.push(...(await inventoryFiles(root, relativePath)))
    if (entry.isFile()) files.push(relativePath.replaceAll("\\", "/"))
  }
  return files
}

export async function createLandingDistArchive(repoRoot: string): Promise<LandingDistArchiveResult> {
  const distRoot = path.resolve(repoRoot, "packages/web/dist")
  const archivePath = path.resolve(repoRoot, "packages/web/dist.zip")
  const temporaryArchivePath = path.join(
    path.dirname(archivePath),
    `dist.${process.pid}.${crypto.randomUUID()}.zip.tmp`,
  )
  const distStat = await stat(distRoot)
  if (!distStat.isDirectory()) throw new Error(`Landing dist is not a directory: ${distRoot}`)
  const files = (await inventoryFiles(distRoot)).sort()
  const entries: string[] = []
  // Concurrent stat callbacks can otherwise reorder the sorted input queue.
  const archive = archiver("zip", { store: true, statConcurrency: 1 })
  archive.on("entry", (entry) => entries.push(entry.name))
  archive.on("warning", (error) => archive.destroy(error))
  const temporary = await open(temporaryArchivePath, "wx")
  try {
    const writing = pipeline(archive, temporary.createWriteStream())
    try {
      for (const file of files) archive.file(path.join(distRoot, file), { name: `dist/${file}` })
      await Promise.all([archive.finalize(), writing])
    } catch (error) {
      archive.abort()
      archive.destroy()
      await writing.catch(() => undefined)
      throw error
    }
    const { size } = await stat(temporaryArchivePath)
    if (!size || entries.length !== files.length) throw new Error(`Incomplete landing archive: ${temporaryArchivePath}`)
    await rename(temporaryArchivePath, archivePath)
    return { archivePath, bytes: size, entries }
  } finally {
    await temporary.close()
    await rm(temporaryArchivePath, { force: true })
  }
}

if (import.meta.main) {
  const repoRoot = path.resolve(import.meta.dir, "..")
  await $`bun run --cwd packages/web build`.cwd(repoRoot)
  // Archive exactly the built site. Only the release workflow supplies installers.
  const file = Bun.file(path.join(repoRoot, "packages/web/dist/client/downloads/latest.json"))
  const manifest: WebsiteDownloadManifest | null = (await file.exists()) ? await file.json() : null
  if (!manifest?.assets.length) console.log("No published downloads. Archiving the source-built site only.")
  const archive = await createLandingDistArchive(repoRoot)
  console.log(
    JSON.stringify(
      {
        version: manifest?.version ?? null,
        downloadCount: manifest?.assets.length ?? 0,
        archive: { archivePath: archive.archivePath, bytes: archive.bytes, fileCount: archive.entries.length },
      },
      null,
      2,
    ),
  )
}
