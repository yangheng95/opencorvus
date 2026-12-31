import { describe, expect, test } from "bun:test"
import { BlobReader, BlobWriter, ZipWriter } from "@zip.js/zip.js"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { filterZipMembers } from "../src/services/zip-archive"
import { assertZipPreviewSize, isZipArchive, readZipDirectory, readZipMember, zipMemberPreviewMime, ZIP_PREVIEW_LIMITS, ZipPreviewError } from "@opencorvus-ai/util/zip-archive"

const signal = () => new AbortController().signal

async function archive(entries: Array<{ path: string; bytes: Uint8Array; directory?: boolean }>): Promise<Blob> {
  const writer = new ZipWriter(new BlobWriter(), { level: 0 })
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
    const paths = ["研发 #1/最终 [核对]+%20.txt", "支持 组/最终 [核对]+%20.txt", "尾部/CAFÉ-Ω.txt", "尾部/CAFE\u0301-Ω.txt", ".隐藏/空 原件.txt", "literal/*?[]+.txt", "交付报告/档案 清单.csv", "交付报告/统计 汇总.json"]
    const directory = await readZipDirectory(await archive(paths.map((path, index) => ({ path, bytes: new Uint8Array(index) }))), signal())
    const original = structuredClone(directory)
    expect(filterZipMembers(directory.entries, "")).toBe(directory.entries)
    expect(filterZipMembers(directory.entries, "   ")).toBe(directory.entries)
    expect(filterZipMembers(directory.entries, "最终 [核对]+%20.txt")).toEqual([directory.entries[0], directory.entries[1]])
    expect(filterZipMembers(directory.entries, "支持 组")).toEqual([directory.entries[1]])
    expect(filterZipMembers(directory.entries, "  café-ω  ")).toEqual([directory.entries[2], directory.entries[3]])
    expect(filterZipMembers(directory.entries, "cafe\u0301-ω")).toEqual([directory.entries[2], directory.entries[3]])
    expect(filterZipMembers(directory.entries, ".隐藏")).toEqual([directory.entries[4]])
    expect(filterZipMembers(directory.entries, "*?[]+")).toEqual([directory.entries[5]])
    expect(filterZipMembers(directory.entries, "交付报告 清单")).toEqual([directory.entries[6]])
    expect(filterZipMembers(directory.entries, "清单 交付报告")).toEqual([directory.entries[6]])
    expect(filterZipMembers(directory.entries, " 交付报告\t\n汇总 ")).toEqual([directory.entries[7]])
    expect(filterZipMembers(directory.entries, "最终 [核对]+%20.txt 研发")).toEqual([directory.entries[0]])
    expect(filterZipMembers(directory.entries, "Ω CAFÉ")).toEqual([directory.entries[2], directory.entries[3]])
    expect(filterZipMembers(directory.entries, "清单 清单")[0]).toBe(directory.entries[6])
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
      entries: entries.map((entry, index) => ({ index, path: entry.path, directory: Boolean(entry.directory), encrypted: false, bytes: entry.bytes.length })),
      files: 6, directories: 1, logicalDirectories: 7, bytes: entries.reduce((total, entry) => total + entry.bytes.length, 0),
    })
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(before)
  })

  test("reads a genuine empty ZIP as an exact zero directory", async () => {
    expect(await readZipDirectory(await archive([]), signal())).toEqual({ entries: [], files: 0, directories: 0, logicalDirectories: 0, bytes: 0 })
  })

  test("reads the declared encrypted member metadata from a genuine password-protected ZIP", async () => {
    const writer = new ZipWriter(new BlobWriter(), { password: "synthetic-preview-test", level: 0 })
    await writer.add("加密 #1/原件.txt", new BlobReader(new Blob([new Uint8Array([65, 0, 255])])), { useWebWorkers: false })
    expect(await readZipDirectory(await writer.close(), signal())).toEqual({
      entries: [{ index: 0, path: "加密 #1/原件.txt", directory: false, encrypted: true, bytes: 3 }],
      files: 1, directories: 0, logicalDirectories: 1, bytes: 3,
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
    expect([boundary.entries.length, boundary.files, boundary.directories, boundary.logicalDirectories, boundary.bytes]).toEqual([2000, 2000, 0, 1, 0])
    expect(boundary.entries[1999]).toEqual({ index: 1999, path: "items/1999.txt", directory: false, encrypted: false, bytes: 0 })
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


describe("ZIP original member reading", () => {
  test("reads JSON Lines and NDJSON members as complete original UTF-8 text with their own line endings", async () => {
    const inputs = [
      { path: "日志/原件 #14 [核对]+%20.jsonl", bytes: new TextEncoder().encode('{"id":"9007199254746001","note":"CAFÉ-Ω 中文"}\n{"phase":"READY"}\n') },
      { path: "对照/原件 #15 [核对]+%20.NDJSON", bytes: new TextEncoder().encode('{"id":"9007199254746002"}\r\n{"phase":"DONE"}\r\n') },
    ]
    const blob = await archive(inputs)
    const directory = await readZipDirectory(blob, signal())
    expect(directory.entries.map((member) => [member.index, member.path])).toEqual(inputs.map((entry, index) => [index, entry.path]))
    for (const member of directory.entries) {
      expect(zipMemberPreviewMime(member)).toBe("text/plain")
      const original = inputs[member.index]!.bytes
      const read = await readZipMember(blob, member, signal())
      expect(baseMediaType(read.type)).toBe("text/plain")
      expect(new Uint8Array(await read.arrayBuffer())).toEqual(Uint8Array.from(original))
      expect(await read.text()).toBe(new TextDecoder("utf-8", { fatal: true }).decode(original))
    }
  })

  test("reads complete original UTF-8, UTF-16 BOMs, CSV and empty bytes by central-directory occurrence", async () => {
    const inputs = [
      { path: "reports/逐行 #1 [账本]+%20.csv", bytes: new TextEncoder().encode('\ufeffid,note\r\n9007199254740999,"CAFÉ-Ω\r\n# [] + %20"\r\n') },
      { path: "notes/LE.txt", bytes: new Uint8Array([255, 254, 45, 78, 13, 0, 10, 0]) },
      { path: "notes/BE.txt", bytes: new Uint8Array([254, 255, 78, 45, 0, 13, 0, 10]) },
      { path: "空 原件.txt", bytes: new Uint8Array() },
    ]
    const blob = await archive(inputs)
    const original = new Uint8Array(await blob.arrayBuffer())
    const directory = await readZipDirectory(blob, signal())
    for (const member of directory.entries) {
      const result = await readZipMember(blob, member, signal())
      expect(new Uint8Array(await result.arrayBuffer())).toEqual(Uint8Array.from(inputs[member.index]!.bytes))
      expect(result.type.split(";", 1)[0]).toBe(member.index === 0 ? "text/csv" : "text/plain")
    }
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(original)
  })

  test("reads each genuine duplicate name at its own central-directory index", async () => {
    // Python standard zipfile authored these two distinct legal occurrences.
    const blob = new Blob([Buffer.from("UEsDBBQAAAAIAPI2gV02kQEYFgAAABMAAAANAAAAZHVwbGljYXRlLnR4dHu+Zs2THQ1Pdu9VcHZ0O9ype24lFwBQSwMEFAAAAAgA8jaBXZ3vTRQYAAAAFQAAAA0AAABkdXBsaWNhdGUudHh0e75mzZNdPU9271VQVoiOVdBWUDUy4AIAUEsBAhQAFAAAAAgA8jaBXTaRARgWAAAAEwAAAA0AAAAAAAAAAAAAAIABAAAAAGR1cGxpY2F0ZS50eHRQSwECFAAUAAAACADyNoFdne9NFBgAAAAVAAAADQAAAAAAAAAAAAAAgAFBAAAAZHVwbGljYXRlLnR4dFBLBQYAAAAAAgACAHYAAACEAAAAAAA=", "base64")])
    const directory = await readZipDirectory(blob, signal())
    expect(directory.entries.map(x => [x.index, x.path, x.bytes])).toEqual([[0, "duplicate.txt", 19], [1, "duplicate.txt", 21]])
    const contents = []
    for (const member of directory.entries) contents.push(await (await readZipMember(blob, member, signal())).text())
    expect(contents).toEqual(["第一份 CAFÉ-Ω\n", "第二份 # [] + %20\n"])
  })

  test("projects PDF, text and explicit delimited formats through the same member policy", () => {
    const member = { index: 0, path: "原件.TSV", directory: false, encrypted: false, bytes: 0 }
    expect([zipMemberPreviewMime(member), zipMemberPreviewMime({ ...member, path: "原件.CSV" }),
      zipMemberPreviewMime({ ...member, path: "原件.json" }), zipMemberPreviewMime({ ...member, path: "资料/原件.PDF" })])
      .toEqual(["text/tab-separated-values", "text/csv", "text/plain", "application/pdf"])
  })

  test("projects PNG and both JPEG filename extensions through the current member MIME policy", () => {
    const member = { index: 0, path: "图片/原件.PNG", directory: false, encrypted: false, bytes: 0 }
    expect([member, { ...member, path: "图片/原件.jPg" }, { ...member, path: "图片/原件.JPEG" }].map(zipMemberPreviewMime))
      .toEqual(["image/png", "image/jpeg", "image/jpeg"])
  })

  test("returns declared raster members with their complete original binary bytes and MIME", async () => {
    const inputs = [
      { path: "图片 #2/原件 [核对]+%20.PNG", bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 128]) },
      { path: "图片 #2/原件 [核对]+%20.JPEG", bytes: new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 255]) },
    ]
    const blob = await archive(inputs)
    const directory = await readZipDirectory(blob, signal())
    for (const member of directory.entries) {
      const result = await readZipMember(blob, member, signal())
      expect(result.type).toBe(["image/png", "image/jpeg"][member.index]!)
      expect(result.size).toBe(inputs[member.index]!.bytes.byteLength)
      expect(new Uint8Array(await result.arrayBuffer())).toEqual(inputs[member.index]!.bytes)
    }
  })

  test("retains the same exact output boundary and typed limit response for image members", async () => {
    const bytes = new Uint8Array(ZIP_PREVIEW_LIMITS.memberBytes)
    bytes[0] = 137; bytes[bytes.length - 1] = 255
    const blob = await archive([{ path: "边界.png", bytes }, { path: "超限.jpg", bytes: new Uint8Array(bytes.length + 1) }])
    const directory = await readZipDirectory(blob, signal())
    const result = await readZipMember(blob, directory.entries[0]!, signal())
    expect(result.type).toBe("image/png")
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes)
    expect(await errorCode(readZipMember(blob, directory.entries[1]!, signal()))).toBe("MEMBER_BYTES_LIMIT")
  })

  test("returns the complete selected PDF bytes and MIME from a genuine archive", async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 37, 255, 254, 0, 128, 10])
    const blob = await archive([{ path: "资料 #1/原件 [核对]+%20.PDF", bytes }])
    const member = (await readZipDirectory(blob, signal())).entries[0]!
    const result = await readZipMember(blob, member, signal())
    expect(result.type).toBe("application/pdf")
    expect(result.size).toBe(bytes.byteLength)
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes)
  })

  test("applies the same exact output boundary and typed limit response to PDF members", async () => {
    const bytes = new Uint8Array(ZIP_PREVIEW_LIMITS.memberBytes)
    bytes.set([37, 80, 68, 70]); bytes[bytes.length - 1] = 255
    const blob = await archive([{ path: "边界.pdf", bytes }, { path: "超限.PDF", bytes: new Uint8Array(bytes.length + 1) }])
    const directory = await readZipDirectory(blob, signal())
    const result = await readZipMember(blob, directory.entries[0]!, signal())
    expect(result.type).toBe("application/pdf")
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes)
    expect(await errorCode(readZipMember(blob, directory.entries[1]!, signal()))).toBe("MEMBER_BYTES_LIMIT")
  })

  test("returns the member-identity error for a changed accepted occurrence", async () => {
    const blob = await archive([{ path: "原件.txt", bytes: new Uint8Array([65]) }])
    const member = (await readZipDirectory(blob, signal())).entries[0]!
    expect(await errorCode(readZipMember(blob, { ...member, path: "别的.txt" }, signal()))).toBe("MEMBER_CHANGED")
    expect(await errorCode(readZipMember(blob, { ...member, index: 1 }, signal()))).toBe("MEMBER_CHANGED")
  })

  test("returns the unsupported-member error for actual directories, encrypted and binary entries", async () => {
    const writer = new ZipWriter(new BlobWriter(), { level: 0 })
    await writer.add("目录/", undefined, { directory: true, useWebWorkers: false })
    await writer.add("原件.bin", new BlobReader(new Blob([new Uint8Array([0, 255])])), { useWebWorkers: false })
    await writer.add("加密.txt", new BlobReader(new Blob(["真实密文"])), { useWebWorkers: false, password: "synthetic-preview-test" })
    const blob = await writer.close()
    const directory = await readZipDirectory(blob, signal())
    for (const member of directory.entries) expect(await errorCode(readZipMember(blob, member, signal()))).toBe("MEMBER_UNSUPPORTED")
  })

  test("accepts the complete member boundary and returns the declared member-limit error above it", async () => {
    const bytes = new Uint8Array(ZIP_PREVIEW_LIMITS.memberBytes)
    bytes[0] = 65; bytes[bytes.length - 1] = 90
    const blob = await archive([{ path: "边界.txt", bytes }, { path: "超限.txt", bytes: new Uint8Array(bytes.length + 1) }])
    const directory = await readZipDirectory(blob, signal())
    expect(new Uint8Array(await (await readZipMember(blob, directory.entries[0]!, signal())).arrayBuffer())).toEqual(bytes)
    expect(await errorCode(readZipMember(blob, directory.entries[1]!, signal()))).toBe("MEMBER_BYTES_LIMIT")
  })

  test("bounds actual output bytes when a genuine archive declares a smaller member size", async () => {
    const raw = new Uint8Array(await (await archive([{ path: "超限.txt", bytes: new Uint8Array(ZIP_PREVIEW_LIMITS.memberBytes + 1) }])).arrayBuffer())
    const view = new DataView(raw.buffer)
    for (let offset = 0; offset <= raw.length - 46; offset++) {
      if (view.getUint32(offset, true) === 0x02014b50) view.setUint32(offset + 24, 1, true)
    }
    const blob = new Blob([raw])
    const member = (await readZipDirectory(blob, signal())).entries[0]!
    expect(member.bytes).toBe(1)
    expect(await errorCode(readZipMember(blob, member, signal()))).toBe("MEMBER_BYTES_LIMIT")
  })

  test("returns the actual CRC parser diagnostic as the invalid-archive cause", async () => {
    const raw = new Uint8Array(await (await archive([{ path: "CRC.txt", bytes: new TextEncoder().encode("original content") }])).arrayBuffer())
    const view = new DataView(raw.buffer)
    for (let offset = 0; offset <= raw.length - 46; offset++) {
      if (view.getUint32(offset, true) === 0x02014b50) view.setUint32(offset + 16, view.getUint32(offset + 16, true) ^ 1, true)
    }
    const blob = new Blob([raw])
    const member = (await readZipDirectory(blob, signal())).entries[0]!
    try { await readZipMember(blob, member, signal()) } catch (error) {
      expect(error).toBeInstanceOf(ZipPreviewError)
      expect((error as ZipPreviewError).code).toBe("INVALID_ARCHIVE")
      expect(((error as Error).cause as Error).message).toBe("Invalid signature")
      return
    }
    throw new Error("Expected the original CRC error response")
  })

  test("preserves the exact owning cancellation reason for a member read", async () => {
    const blob = await archive([{ path: "原件.txt", bytes: new Uint8Array([65]) }])
    const member = (await readZipDirectory(blob, signal())).entries[0]!
    const controller = new AbortController()
    const reason = new Error("member dialog closed")
    controller.abort(reason)
    try { await readZipMember(blob, member, controller.signal) } catch (error) { expect(error).toBe(reason); return }
    throw new Error("Expected the original member cancellation reason")
  })
})
