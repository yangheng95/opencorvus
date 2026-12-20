import { archiveBudget, normalizeArchiveEntry, validateArchiveInventory } from "@/util/bounded-zip"
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { parse as parseJsonc, printParseErrorCode, type ParseError } from "jsonc-parser"
import path from "path"
import { Filesystem } from "@/util/filesystem"
import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import type { ExpertSquadPackageManager } from "./manager"
import { MANIFEST } from "./registry/contract"

type NormalizedArchiveFile = {
  path: string
  bytes: Uint8Array
}

export function assertInside(parent: string, child: string, context: string) {
  if (!Filesystem.contains(parent, child)) throw new Error(`${context}: path escapes expert squad package directory`)
}

function normalizeArchivePath(value: string) {
  return normalizeArchiveEntry(value, "expert squad archive")
}

export function normalizePayloadPath(value: string) {
  return normalizeArchiveEntry(value, "expert squad payload")
}

function stripSingleRoot(files: NormalizedArchiveFile[]): NormalizedArchiveFile[] {
  if (files.some((file) => file.path === MANIFEST)) return files
  const root = singleArchiveRoot(files)
  const stripped = stripArchiveRoot(files, root)
  if (stripped.some((file) => file.path === MANIFEST)) {
    throw new Error(
      `Expert squad archive wrapper "${root}" is not supported; expected root manifest or <namespace>/<id>`,
    )
  }

  const id = singleArchiveRoot(stripped)
  const canonical = stripArchiveRoot(stripped, id)
  if (!canonical.some((file) => file.path === MANIFEST)) {
    throw new Error(`Expert squad archive wrapper "${root}/${id}" does not contain ${MANIFEST}`)
  }
  assertCanonicalArchiveWrapper(canonical, root, id)
  return canonical
}

function singleArchiveRoot(files: NormalizedArchiveFile[]) {
  const roots = new Set(files.map((file) => file.path.split("/")[0]!))
  if (roots.size !== 1) {
    throw new Error(
      `Expert squad archive must contain ${MANIFEST} at root or inside <namespace>/<id>`,
    )
  }
  return Array.from(roots)[0]!
}

function stripArchiveRoot(files: NormalizedArchiveFile[], root: string): NormalizedArchiveFile[] {
  return files.map((file) => ({
    ...file,
    path: file.path.slice(root.length + 1),
  }))
}

function assertCanonicalArchiveWrapper(files: NormalizedArchiveFile[], namespace: string, id: string) {
  const manifestFile = files.find((file) => file.path === MANIFEST)
  if (!manifestFile)
    throw new Error(
      `Expert squad archive wrapper "${namespace}/${id}" does not contain ${MANIFEST}`,
    )

  const errors: ParseError[] = []
  const manifest = parseJsonc(new TextDecoder().decode(manifestFile.bytes), errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    const error = errors[0]!
    throw new Error(
      `Expert squad archive manifest parse error at offset ${error.offset}: ${printParseErrorCode(error.error)}`,
    )
  }
  if (manifest?.namespace !== namespace || manifest?.id !== id) {
    throw new Error(
      `Expert squad archive wrapper "${namespace}/${id}" must match manifest namespace/id "${manifest?.namespace}/${manifest?.id}"`,
    )
  }
}

function assertArchiveByteLimit(label: string, value: number, limit: number) {
  if (value > limit) throw new Error(`${label} exceeds expert squad archive limit: ${value} bytes > ${limit} bytes`)
}

export async function readArchiveFiles(input: ExpertSquadPackageManager.ImportArchiveInput): Promise<NormalizedArchiveFile[]> {
  if (input.archiveBase64.length > EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.base64Characters) {
    throw new Error(
      `Expert squad archive base64 payload exceeds limit: ${input.archiveBase64.length} characters > ${EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.base64Characters} characters`,
    )
  }
  const archive = Uint8Array.from(Buffer.from(input.archiveBase64, "base64"))
  assertArchiveByteLimit("Expert squad archive", archive.byteLength, EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.archiveBytes)
  const reader = new ZipReader(new Uint8ArrayReader(archive))
  try {
    const entries = await reader.getEntries()
    if (entries.length > EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.entries) {
      throw new Error(
        `Expert squad archive entry count exceeds limit: ${entries.length} > ${EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.entries}`,
      )
    }
    const files: NormalizedArchiveFile[] = []
    const readEntry = archiveBudget("Expert squad archive", EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS)
    for (const entry of entries) {
      if (entry.directory) continue
      const relativePath = normalizeArchivePath(entry.filename)
      const data = await readEntry(entry, relativePath)
      files.push({
        path: relativePath,
        bytes: data,
      })
    }
    if (files.length === 0) throw new Error(`No files found in ${input.filename ?? "expert squad archive"}`)
    return validateArchiveInventory(stripSingleRoot(files), "expert squad archive")
  } finally {
    await reader.close()
  }
}

export async function writeArchiveFiles(sourceRoot: string, files: NormalizedArchiveFile[]) {
  for (const file of files) {
    const target = path.join(sourceRoot, ...file.path.split("/"))
    assertInside(sourceRoot, target, file.path)
    await Filesystem.write(target, file.bytes)
  }
}
