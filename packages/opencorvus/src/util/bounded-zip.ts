import type { Entry } from "@zip.js/zip.js"

type ReadableZipEntry = Pick<Entry, "getData">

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
  await input.entry.getData({ writable }, { preventClose: true, useWebWorkers: false })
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
