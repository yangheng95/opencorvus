import { decodePngEvidence } from "@opencorvus-ai/plugin"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

export interface PngEvidence {
  path: string
  valid: boolean
  width?: number
  height?: number
  bytes?: number
  sha256?: string
  error?: string
}

export const WEB_CLONE_REQUIRED_WEBPAGE_EVIDENCE_ARTIFACTS = [
  "reference.png",
  "capture.html",
  "extracted-page.json",
  "page.ir.json",
  "assets/manifest.json",
  "segments.json",
  "codegen-context.json",
  "source-skeleton/index.html",
  "source-skeleton/critical.css",
  "source-skeleton/full-source.css",
  "source-skeleton/used-selectors.json",
  "source-skeleton/skeleton-manifest.json",
  "source-skeleton/source-skeleton-audit.json",
  "source-ir/component-tree.json",
  "source-ir/content-model.json",
  "source-ir/layout-map.json",
  "source-ir/style-tokens.json",
  "source-ir/style-profile.json",
  "source-ir/interaction-hints.json",
  "source-ir/interaction-state-snapshots.json",
  "source-ir/source-quality-audit.json",
  "interaction-states/initial.png",
  "interaction-states/scroll-25.png",
  "interaction-states/scroll-50.png",
  "interaction-states/scroll-75.png",
] as const

export async function readPngEvidence(file: string): Promise<PngEvidence> {
  const resolved = path.resolve(file)
  let buffer: Buffer
  try {
    buffer = await fs.readFile(resolved)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    return { path: resolved, valid: false, error: `missing PNG file (${errorMessage(error)})` }
  }
  const identity = { path: resolved, bytes: buffer.length, sha256: sha256Buffer(buffer) }
  try {
    const info = decodePngEvidence(buffer)
    return { ...identity, valid: true, width: info.width, height: info.height }
  } catch (error) {
    return { ...identity, valid: false, error: `PNG raster decode failed: ${errorMessage(error)}` }
  }
}

export async function sha256File(file: string): Promise<string | undefined> {
  try {
    return sha256Buffer(await fs.readFile(file))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

export async function readPassedAudit(file: string): Promise<boolean | undefined> {
  const parsed = JSON.parse(await fs.readFile(file, "utf8"))
  return typeof parsed?.passed === "boolean" ? parsed.passed : undefined
}

function sha256Buffer(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex")
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
