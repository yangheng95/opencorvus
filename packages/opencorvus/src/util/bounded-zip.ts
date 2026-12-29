import type { Entry } from "@zip.js/zip.js"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"

type ReadableZipEntry = Pick<Entry, "getData">

export function assertSafeZipEntryMode(entry: Pick<Entry, "externalFileAttribute" | "filename">, label: string): void {
  const unixFileType = (entry.externalFileAttribute >>> 16) & 0o170000
  if (unixFileType === 0o120000) {
    throw new Error(`${label} entry must not be a symbolic link: ${entry.filename}`)
  }
  if (unixFileType !== 0 && unixFileType !== 0o100000 && unixFileType !== 0o040000) {
    throw new Error(`${label} entry has unsupported Unix file mode: ${entry.filename}`)
  }
}

export async function readZipEntryBounded(input: {
  entry: ReadableZipEntry
  name: string
  entryLimit: number
  addExpandedBytes: (bytes: number) => void
}): Promise<Buffer> {
  if (!input.entry.getData) throw new Error(`ZIP entry cannot be read: ${input.name}`)
  const chunks: Buffer[] = []
  let entryBytes = 0
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      entryBytes += chunk.byteLength
      if (entryBytes > input.entryLimit) throw new Error(`part ${input.name} exceeds ${input.entryLimit} actual bytes`)
      input.addExpandedBytes(chunk.byteLength)
      chunks.push(Buffer.from(chunk))
    },
  })
  // zip.js closes its writer even after a rejected write unless preventClose is set.
  // Keep the original budget error and close only a successfully drained stream.
  // Enable checkSignature so corrupted ZIP entries fail CRC-32 verification before installation.
  await input.entry.getData({ writable }, { preventClose: true, useWebWorkers: false, checkSignature: true })
  await writable.close()
  return Buffer.concat(chunks, entryBytes)
}

export function archiveBudget(label: string, limits: { fileBytes: number; totalUnpackedBytes: number }) {
  let declared = 0
  let actual = 0
  return (entry: Entry, name: string) => {
    if (entry.uncompressedSize > limits.fileBytes)
      throw new Error(`${label} file ${name} exceeds ${limits.fileBytes} declared bytes`)
    declared += entry.uncompressedSize
    if (declared > limits.totalUnpackedBytes)
      throw new Error(`${label} exceeds ${limits.totalUnpackedBytes} declared unpacked bytes`)
    return readZipEntryBounded({
      entry,
      name: `${label}/${name}`,
      entryLimit: limits.fileBytes,
      addExpandedBytes(bytes) {
        actual += bytes
        if (actual > limits.totalUnpackedBytes)
          throw new Error(`${label} exceeds ${limits.totalUnpackedBytes} actual unpacked bytes`)
      },
    })
  }
}

export function normalizeArchiveEntry(value: string, source: string) {
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`Refusing control characters in ${source} path: ${JSON.stringify(value)}`)
  }
  const slashNormalized = value.replace(/\\/g, "/")
  if (slashNormalized.startsWith("/") || /^[a-zA-Z]:/.test(slashNormalized)) {
    throw new Error(`Refusing absolute ${source} path: ${value}`)
  }
  if (slashNormalized.includes(":")) throw new Error(`Refusing unsafe ${source} path: ${value}`)
  const normalized = slashNormalized.replace(/^\.\//, "")
  const segments = normalized.split("/").filter(Boolean)
  if (segments.length === 0) throw new Error(`Invalid empty ${source} path: ${value}`)
  for (const segment of segments) {
    if (segment === "." || segment === "..") {
      throw new Error(`Refusing unsafe ${source} path: ${value}`)
    }
    const basenameStatus = classifyEntryBasename(segment, true)
    if (basenameStatus !== "valid") {
      throw new Error(`Refusing ${basenameStatus} ${source} path segment ${JSON.stringify(segment)}`)
    }
  }
  return segments.join("/")
}

export function validateArchiveInventory<T extends { path: string }>(files: T[], source: string) {
  const fileKeys = new Set<string>()
  const dirKeys = new Set<string>()
  for (const file of files) {
    if (!file.path) throw new Error(`${source} wrapper contains a file at the package root name`)
    const segments = file.path.split("/")
    const fileKey = file.path.toLowerCase()
    if (fileKeys.has(fileKey)) throw new Error(`Duplicate ${source} path after normalization: ${file.path}`)
    if (dirKeys.has(fileKey)) throw new Error(`${source} file/directory collision: ${file.path}`)
    for (let index = 1; index < segments.length; index++) {
      const dirKey = segments.slice(0, index).join("/").toLowerCase()
      if (fileKeys.has(dirKey)) throw new Error(`${source} file/directory collision: ${file.path}`)
      dirKeys.add(dirKey)
    }
    fileKeys.add(fileKey)
  }
  return files
}
