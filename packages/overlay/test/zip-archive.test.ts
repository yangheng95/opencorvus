import { describe, expect, test } from "bun:test"
import { BlobReader, BlobWriter, ZipWriter } from "@zip.js/zip.js"
import { assertZipPreviewSize, filterZipMembers, isZipArchive, readZipDirectory, ZIP_PREVIEW_LIMITS, ZipPreviewError } from "../src/services/zip-archive"

const signal = () => new AbortController().signal

async function archive(entries: Array<{ path: string; bytes: Uint8Array; directory?: boolean }>): Promise<Blob> {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false, level: 0 })
  for (const entry of entries) {
    await writer.add(entry.path, new BlobReader(new Blob([entry.bytes])), { directory: entry.directory, useWebWorkers: false })
  }
  return writer.close()
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try { await promise } catch (error) {
    expect(error).toBeInstanceOf(ZipPreviewError)
    return (error as ZipPreviewError).code
  }
  throw new Error("Expected a typed ZIP preview response")
}

describe("ZIP central-directory reader", () => {
  test("selects complete original members from a real directory using the shared literal Unicode search contract", async () => {
    const paths = ["研发 #1/最终 [核对]+%20.txt", "支持 组/最终 [核对]+%20.txt", "尾部/CAFÉ-Ω.txt", "尾部/CAFE\u0301-Ω.txt", ".隐藏/空 原件.txt", "literal/*?[]+.txt"]
    const directory = await readZipDirectory(await archive(paths.map((path, index) => ({ path, bytes: new Uint8Array(index) }))), signal())
    const original = structuredClone(directory)
    expect(filterZipMembers(directory.entries, "")).toBe(directory.entries)
    expect(filterZipMembers(directory.entries, "   ")).toBe(directory.entries)
    expect(filterZipMembers(directory.entries, "最终 [核对]+%20.txt")).toEqual([directory.entries[0], directory.entries[1]])
    expect(filterZipMembers(directory.entries, "支持 组")).toEqual([directory.entries[1]])
    expect(filterZipMembers(directory.entries, "  café-ω  ")).toEqual([directory.entries[2]])
    expect(filterZipMembers(directory.entries, "cafe\u0301-ω")).toEqual([directory.entries[3]])
    expect(filterZipMembers(directory.entries, ".隐藏")).toEqual([directory.entries[4]])
    expect(filterZipMembers(directory.entries, "*?[]+")).toEqual([directory.entries[5]])
    expect(filterZipMembers(directory.entries, "明确零匹配")).toEqual([])
    expect(filterZipMembers(directory.entries, "%20")[0]).toBe(directory.entries[0])
    expect(directory).toEqual(original)
  })

  test("returns original ordered member identities, directory flags and declared byte totals from a real ZIP", async () => {
    const entries = [
      { path: "data/研发 #1/说明[交付].md", bytes: new TextEncoder().encode("Café € 😀\r\n") },
      { path: "data/支持 组/说明[交付].md", bytes: new Uint8Array([255, 254, 0, 78, 0, 13, 0, 10]) },
      { path: "data/符号 %20+号/数据 #1.csv", bytes: new Uint8Array([239, 187, 191, 65, 13, 10]) },
      { path: "data/.隐藏/空 文件.txt", bytes: new Uint8Array() },
      { path: "data/二进制/样本[1].bin", bytes: new Uint8Array([0, 1, 2, 127, 128, 254, 255]) },
      { path: "data/研发 #1/末行无换行.txt", bytes: new TextEncoder().encode("末行\\+号#%20") },
      { path: "empty folder/", bytes: new Uint8Array(), directory: true },
    ]
    const blob = await archive(entries)
    const before = new Uint8Array(await blob.arrayBuffer())
    expect(await readZipDirectory(blob, signal())).toEqual({
      entries: entries.map(entry => ({ path: entry.path, directory: Boolean(entry.directory), encrypted: false, bytes: entry.bytes.length })),
      files: 6, directories: 1, bytes: entries.reduce((total, entry) => total + entry.bytes.length, 0),
    })
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(before)
  })

  test("reads a genuine empty ZIP as an exact zero directory", async () => {
    expect(await readZipDirectory(await archive([]), signal())).toEqual({ entries: [], files: 0, directories: 0, bytes: 0 })
  })

  test("reads the declared encrypted member metadata from a genuine password-protected ZIP", async () => {
    const writer = new ZipWriter(new BlobWriter(), { password: "synthetic-preview-test", useWebWorkers: false, level: 0 })
    await writer.add("加密 #1/原件.txt", new BlobReader(new Blob([new Uint8Array([65, 0, 255])])), { useWebWorkers: false })
    expect(await readZipDirectory(await writer.close(), signal())).toEqual({
      entries: [{ path: "加密 #1/原件.txt", directory: false, encrypted: true, bytes: 3 }],
      files: 1, directories: 0, bytes: 3,
    })
  })

  test("classifies explicit ZIP types and generic ZIP filenames while respecting other declared formats", () => {
    expect([
      isZipArchive("application/zip; charset=binary", "原件.bin"),
      isZipArchive("application/x-zip-compressed", "原件"),
      isZipArchive("application/octet-stream", "原件.ZIP"),
      isZipArchive(undefined, "原件.zip"),
      isZipArchive("image/png", "原件.zip"),
      isZipArchive("application/octet-stream", "原件.bin"),
    ]).toEqual([true, true, true, true, false, false])
  })

  test("returns the typed invalid-archive response with the actual parser cause", async () => {
    try { await readZipDirectory(new Blob([new Uint8Array([0, 1, 2, 255])]), signal()) } catch (error) {
      expect(error).toBeInstanceOf(ZipPreviewError)
      expect((error as ZipPreviewError).code).toBe("INVALID_ARCHIVE")
      expect((error as Error).cause).toBeInstanceOf(Error)
      return
    }
    throw new Error("Expected an invalid-archive response")
  })

  test("accepts the declared byte boundary and returns the typed size-limit response above it", async () => {
    assertZipPreviewSize(ZIP_PREVIEW_LIMITS.bytes)
    const oversized = new Blob(Array.from({ length: 65 }, () => new Uint8Array(1024 * 1024)))
    expect(await errorCode(readZipDirectory(oversized, signal()))).toBe("ARCHIVE_BYTES_LIMIT")
  })

  test("reads the full member boundary then returns the typed member-limit response for the next real entry", async () => {
    const entries = Array.from({ length: ZIP_PREVIEW_LIMITS.entries + 1 }, (_, index) => ({ path: `items/${index}.txt`, bytes: new Uint8Array() }))
    const boundary = await readZipDirectory(await archive(entries.slice(0, ZIP_PREVIEW_LIMITS.entries)), signal())
    expect([boundary.entries.length, boundary.files, boundary.directories, boundary.bytes]).toEqual([2000, 2000, 0, 0])
    expect(boundary.entries[1999]).toEqual({ path: "items/1999.txt", directory: false, encrypted: false, bytes: 0 })
    expect(await errorCode(readZipDirectory(await archive(entries), signal()))).toBe("ENTRY_COUNT_LIMIT")
  })

  test("preserves the exact cancellation reason for an already cancelled read", async () => {
    const controller = new AbortController()
    const reason = new Error("archive preview closed")
    controller.abort(reason)
    try { await readZipDirectory(await archive([]), controller.signal) } catch (error) {
      expect(error).toBe(reason)
      return
    }
    throw new Error("Expected the owning cancellation reason")
  })
})
