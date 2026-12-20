#!/usr/bin/env bun

import fs from "node:fs/promises"
import path from "node:path"
import { DESKTOP_UPDATE_PLATFORMS } from "./desktop-update-manifest"
import {
  cliArchiveNames,
  overlayBundlePatterns,
  overlayReleaseAssetName,
  selectOverlayReleaseAssets,
} from "./release-asset-contract"

function arg(name: string): string {
  const index = process.argv.indexOf(name)
  const value = index >= 0 ? process.argv[index + 1]?.trim() : ""
  if (!value) throw new Error(`missing required ${name}`)
  return value
}

async function* walk(dir: string): AsyncGenerator<string> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      yield* walk(fullPath)
    } else if (entry.isFile()) {
      yield fullPath
    }
  }
}

function downloadedArtifactName(sourceRoot: string, file: string): string {
  const relative = path.relative(sourceRoot, file).replace(/\\/g, "/")
  return relative.split("/", 1)[0] ?? ""
}

function stagedName(artifact: string, file: string, releaseVersion: string): string | undefined {
  const basename = path.basename(file)
  if (artifact.startsWith("overlay-")) {
    const platform = artifact.slice("overlay-".length)
    return overlayReleaseAssetName(platform, releaseVersion, basename)
  }
  if (artifact.startsWith("cli-")) {
    const platform = artifact.slice("cli-".length)
    return cliArchiveNames(platform).includes(basename) ? basename : undefined
  }
  throw new Error(`unexpected downloaded artifact directory for release upload: ${artifact}`)
}

/** Drafts keep every recognized asset. Only publication requires complete rows. */
export async function stageReleaseUploadAssets(sourceRoot: string, outRoot: string, version: string) {
  const staged = new Map<string, string>()
  for await (const file of walk(sourceRoot)) {
    const asset = stagedName(downloadedArtifactName(sourceRoot, file), file, version)
    if (!asset) continue
    if (staged.has(asset)) throw new Error(`Duplicate release asset name after staging: ${asset}`)
    staged.set(asset, file)
  }
  if (!staged.size) throw new Error(`No release upload assets staged from ${sourceRoot}`)

  await fs.mkdir(outRoot, { recursive: true })
  for (const [asset, file] of staged) {
    const target = path.join(outRoot, asset)
    // A retry may replace an earlier copy, but never follow a link outside staging.
    const existing = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (existing && !existing.isFile()) throw new Error(`Invalid release asset target: ${asset}`)
    await fs.copyFile(file, target)
  }
  return [...staged.keys()].sort()
}

export async function verifyCompleteReleaseAssets(directory: string, version: string) {
  const files = (await fs.readdir(directory, { withFileTypes: true })).filter((entry) => entry.isFile())
  const names = files.map((entry) => entry.name)
  for (const platform of DESKTOP_UPDATE_PLATFORMS) {
    const missing = cliArchiveNames(platform).filter((name) => !names.includes(name))
    if (missing.length) throw new Error(`Missing CLI release archives for ${platform}: ${missing.join(", ")}`)
    const patterns = overlayBundlePatterns(platform, version)
    const assets = names.filter((name) => patterns.some(({ pattern }) => pattern.test(name.replace(/\.sig$/, ""))))
    selectOverlayReleaseAssets(platform, version, assets, directory)
  }
}

if (import.meta.main) {
  const version = arg("--version").replace(/^v(?=\d)/, "")
  if (process.argv.includes("--verify-complete")) {
    await verifyCompleteReleaseAssets(path.resolve(arg("--verify-complete")), version)
  } else {
    const staged = await stageReleaseUploadAssets(path.resolve(arg("--source")), path.resolve(arg("--out")), version)
    for (const asset of staged) console.log(asset)
  }
}
