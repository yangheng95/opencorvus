#!/usr/bin/env bun

import { $ } from "bun"
import archiver from "archiver"
import { createWriteStream } from "node:fs"
import { readdir, rename, rm, stat } from "node:fs/promises"
import path from "node:path"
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
  return files.sort((left, right) => left.localeCompare(right))
}

export async function createLandingDistArchive(repoRoot: string): Promise<LandingDistArchiveResult> {
  const distRoot = path.resolve(repoRoot, "packages/web/dist")
  const archivePath = path.resolve(repoRoot, "packages/web/dist.zip")
  const temporaryArchivePath = `${archivePath}.tmp`
  const distStat = await stat(distRoot)
  if (!distStat.isDirectory()) throw new Error(`Landing dist is not a directory: ${distRoot}`)
  const entries = (await inventoryFiles(distRoot)).map((entry) => `dist/${entry}`)

  await rm(temporaryArchivePath, { force: true })
  const output = createWriteStream(temporaryArchivePath)
  const archive = archiver("zip", { store: true })
  await new Promise<void>((resolve, reject) => {
    output.once("close", resolve)
    output.once("error", reject)
    archive.once("error", reject)
    archive.once("warning", reject)
    archive.pipe(output)
    archive.directory(distRoot, "dist")
    void archive.finalize()
  })

  const temporaryArchiveStat = await stat(temporaryArchivePath)
  if (!temporaryArchiveStat.isFile() || temporaryArchiveStat.size === 0) {
    throw new Error(`Landing dist archive is empty: ${temporaryArchivePath}`)
  }
  await rename(temporaryArchivePath, archivePath)
  return { archivePath, bytes: temporaryArchiveStat.size, entries }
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
