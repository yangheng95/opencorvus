import { BlobWriter, Uint8ArrayReader, ZipWriter } from "@zip.js/zip.js"
import { createHash } from "node:crypto"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import type { EmbeddedPackageSource } from "./registry/contract"
import { loadEmbeddedPackageDeclaration } from "./registry/embedded"
import { embeddedPackageFileBytes } from "./registry/tree"

export namespace ExpertSquadArchive {
  class UtcCanonicalDate extends Date {
    override getFullYear() {
      return this.getUTCFullYear()
    }
    override getMonth() {
      return this.getUTCMonth()
    }
    override getDate() {
      return this.getUTCDate()
    }
    override getHours() {
      return this.getUTCHours()
    }
    override getMinutes() {
      return this.getUTCMinutes()
    }
    override getSeconds() {
      return this.getUTCSeconds()
    }
  }

  export const CANONICAL_DATE: Date = new UtcCanonicalDate("1980-01-01T00:00:00.000Z")

  export interface Entry {
    path: string
    bytes: Uint8Array
  }

  export interface Result {
    namespace: string
    id: string
    version: string
    packageDigest: string
    filename: string
    bytes: Uint8Array
    archiveSha256: string
    fileCount: number
  }

  export function compareUTF8(left: string, right: string) {
    return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"))
  }

  export function normalizeEntryPath(value: string) {
    if (
      !value ||
      !value.isWellFormed() ||
      value.includes("\\") ||
      value.startsWith("/") ||
      value.includes(":") ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      throw new Error(`Expert Squad archive entry must be a canonical relative path: ${value}`)
    }
    const segments = value.split("/")
    if (
      segments.some(
        (segment) =>
          !segment ||
          segment === "." ||
          segment === ".." ||
          classifyEntryBasename(segment, true) !== "valid",
      )
    ) {
      throw new Error(`Expert Squad archive entry contains an unsafe path segment: ${value}`)
    }
    return value.normalize("NFC")
  }

  /** Producer and importer must admit the same physical archive members. */
  export function canonicalEntryPath(value: string, seen: Set<string>, directory = false): string {
    const path = normalizeEntryPath(directory && value.endsWith("/") ? value.slice(0, -1) : value)
    const key = path.toLowerCase()
    if (seen.has(key)) throw new Error(`Duplicate Expert Squad archive entry after normalization: ${path}`)
    const parts = key.split("/")
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/")
      const isDirectory = directory || i < parts.length
      if (seen.has((isDirectory ? "file:" : "dir:") + prefix))
        throw new Error(`Expert Squad archive file/directory collision: ${path}`)
      seen.add((isDirectory ? "dir:" : "file:") + prefix)
    }
    seen.add(key)
    return path
  }

  export async function createDeterministicZip(entries: readonly Entry[]) {
    const seen = new Set<string>()
    const normalized = entries
      .map((entry) => ({ path: canonicalEntryPath(entry.path, seen), bytes: Uint8Array.from(entry.bytes) }))
      .sort((left, right) => compareUTF8(left.path, right.path))
    const zip = new ZipWriter(new BlobWriter("application/zip"))
    for (const entry of normalized) {
      await zip.add(entry.path, new Uint8ArrayReader(entry.bytes), { lastModDate: CANONICAL_DATE })
    }
    const blob = await zip.close()
    return new Uint8Array(await blob.arrayBuffer())
  }

  export async function create(input: {
    namespace: string
    id: string
    version: string
    packageDigest: string
    files: readonly Entry[]
  }): Promise<Result> {
    if (input.files.length === 0) throw new Error(`Expert Squad ${input.namespace}/${input.id} has no archive files`)
    if (input.files.length > EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.entries) {
      throw new Error(
        `Expert squad archive entry count exceeds limit: ${input.files.length} > ${EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.entries}`,
      )
    }
    let totalUnpackedBytes = 0
    for (const file of input.files) {
      if (file.bytes.byteLength > EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.fileBytes) {
        throw new Error(
          `Expert squad archive file ${input.namespace}/${input.id}/${file.path} exceeds ${EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.fileBytes} declared bytes`,
        )
      }
      totalUnpackedBytes += file.bytes.byteLength
      if (totalUnpackedBytes > EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.totalUnpackedBytes) {
        throw new Error(
          `Expert squad archive unpacked payload exceeds limit: ${totalUnpackedBytes} bytes > ${EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.totalUnpackedBytes} bytes`,
        )
      }
    }
    const wrapper = `${normalizeEntryPath(input.namespace)}/${normalizeEntryPath(input.id)}`
    const bytes = await createDeterministicZip(
      input.files.map((file) => ({ path: `${wrapper}/${normalizeEntryPath(file.path)}`, bytes: file.bytes })),
    )
    if (bytes.byteLength > EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.archiveBytes) {
      throw new Error(
        `Expert squad archive exceeds limit: ${bytes.byteLength} bytes > ${EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.archiveBytes} bytes`,
      )
    }
    const base64Characters = Math.ceil(bytes.byteLength / 3) * 4
    if (base64Characters > EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.base64Characters) {
      throw new Error(
        `Expert squad archive base64 payload exceeds limit: ${base64Characters} characters > ${EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.base64Characters} characters`,
      )
    }
    return {
      namespace: input.namespace,
      id: input.id,
      version: input.version,
      packageDigest: input.packageDigest,
      filename: `${input.id}-expert-squad.zip`,
      bytes,
      archiveSha256: createHash("sha256").update(bytes).digest("hex"),
      fileCount: input.files.length,
    }
  }

  export async function createFromEmbeddedSource(source: EmbeddedPackageSource): Promise<Result> {
    const declaration = loadEmbeddedPackageDeclaration(source)
    return create({
      namespace: declaration.namespace,
      id: declaration.id,
      version: declaration.version,
      packageDigest: declaration.packageDigest,
      files: Object.entries(source.files).map(([path, file]) => ({
        path,
        bytes: embeddedPackageFileBytes(file),
      })),
    })
  }

  export function sha256(bytes: Uint8Array) {
    return createHash("sha256").update(bytes).digest("hex")
  }
}
