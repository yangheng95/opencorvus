#!/usr/bin/env bun

import fs from "node:fs/promises"
import path from "node:path"
import {
  canonicalDesktopUpdateManifestVersion,
  canonicalDesktopUpdatePublicationDate,
  DESKTOP_UPDATE_PLATFORMS,
  desktopUpdateNotes,
  DesktopUpdateManifestValidationError,
  type DesktopUpdateManifest,
} from "./desktop-update-manifest"
import { overlayUpdaterContract, updaterSignatureName } from "./release-asset-contract"

export interface DesktopUpdateManifestInput {
  directory: string
  version: string
  repository: string
  publicationDate: string
  notes: string
}

export async function generateDesktopUpdateManifest(input: DesktopUpdateManifestInput): Promise<DesktopUpdateManifest> {
  const version = canonicalDesktopUpdateManifestVersion(input.version)
  const pubDate = canonicalDesktopUpdatePublicationDate(input.publicationDate)
  const files = await fs.readdir(input.directory)
  const platforms: DesktopUpdateManifest["platforms"] = {}

  for (const platform of DESKTOP_UPDATE_PLATFORMS) {
    const contract = overlayUpdaterContract(platform, version)
    const matches = files.filter((name) => contract.bundlePattern.test(name))
    if (matches.length !== 1) {
      throw new DesktopUpdateManifestValidationError(
        `${contract.label} for ${platform} must resolve to exactly one asset; found ${matches.length}`,
      )
    }
    const bundle = matches[0]!
    const signatureFile = updaterSignatureName(bundle)
    const signature = (await fs.readFile(path.join(input.directory, signatureFile), "utf8")).trim()
    if (!signature) throw new Error(`Desktop updater signature is empty: ${signatureFile}`)
    platforms[contract.target] = {
      url: `https://github.com/${input.repository}/releases/download/v${version}/${encodeURIComponent(bundle)}`,
      signature,
    }
  }

  return {
    version,
    notes: desktopUpdateNotes(input.notes),
    pub_date: pubDate,
    platforms,
  }
}

function requiredArg(name: string): string {
  const index = process.argv.indexOf(name)
  const value = index >= 0 ? process.argv[index + 1]?.trim() : ""
  if (!value) throw new Error(`Missing required ${name}`)
  return value
}

if (import.meta.main) {
  const directory = path.resolve(requiredArg("--dir"))
  const output = path.resolve(requiredArg("--out"))
  const notes = await fs.readFile(path.resolve(requiredArg("--notes-file")), "utf8")
  const manifest = await generateDesktopUpdateManifest({
    directory,
    version: requiredArg("--version"),
    repository: requiredArg("--repository"),
    publicationDate: requiredArg("--pub-date"),
    notes,
  })
  await fs.writeFile(output, `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(output)
}
