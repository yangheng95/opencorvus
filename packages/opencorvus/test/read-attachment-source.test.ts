import { afterAll, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { decodeReadOutput } from "@opencorvus-ai/transport-protocol"
import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { Instance } from "../src/project/instance"
import { requireRuntimePackage } from "../src/runtime/package-require"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { AttachmentStore } from "../src/storage/attachment-store"
import { NotFoundError } from "../src/storage/db"
import { MAX_TEXT_FILE_PAGE_BYTES } from "../src/tool/text-file"
import { acquireProcessLock } from "../src/util/process-lock"
import { ReadTool } from "../src/tool/read"
import { Tool } from "../src/tool/tool"
import { normalizedImageInterval } from "../src/util/image-region"
import { VisionInspectTool } from "../src/vision-toolkit/tools"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { createReadAttachmentTool } from "../src/frontend-design/read-attachment-tool"

afterAll(resetMemoryDatabase)

test("design attachment reads resolve stored names and URLs in the executing project", async () => {
  await using owner = await memoryProject("design-attachment-owner")
  await using other = await memoryProject("design-attachment-neighbor")
  const publish = (text: string) => AttachmentStore.write(Instance.project.id, Buffer.from(text), "text/plain", "note.txt")
  const foreign = await Instance.provide({ directory: other.path, fn: () => publish("other") })
  await Instance.provide({ directory: owner.path, fn: async () => {
    const file = await publish("owner")
    const reader = createReadAttachmentTool(Instance.project.id).read_attachment
    const read = (reference: string) => reader.execute!({ reference }, { toolCallId: "design", messages: [], context: {} })
    expect(await read(file.url)).toBe("owner")
    expect(await read(path.basename(file.url))).toBe("owner")
    const peer = AttachmentStore.nameFromUrl(foreign.url)!
    expect(await read(foreign.url)).toBe(`Error: attachment belongs to project ${peer.projectID}, expected ${Instance.project.id}.`)
  } })
})

test("BOM UTF-16 attachment prefixes retain complete characters and count original source bytes", async () => {
  await using project = await memoryProject("attachment-unicode-source-budget")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = createReadAttachmentTool(Instance.project.id).read_attachment
    const options = { toolCallId: "unicode-source-budget", messages: [], context: {} }
    for (const endian of ["LE", "BE"] as const) {
      for (const count of [99997, 99998, 99999]) {
        const text = "\ufeff" + "a".repeat(count) + "😀尾"
        const le = Buffer.from(text, "utf16le"), bytes = endian === "LE" ? le : le.swap16()
        const ref = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", `原件-${endian}-${count}.txt`)
        const shown = "a".repeat(count) + (count === 99997 ? "😀" : "")
        const remaining = bytes.length - (shown.length * 2 + 2)
        expect(await reader.execute!({ reference: ref.url }, options)).toBe(shown + `\n\n[truncated: ${remaining} more bytes not shown]`)
        const located = AttachmentStore.nameFromUrl(ref.url)!
        expect(await AttachmentStore.read(located.projectID, located.name)).toEqual(bytes)
      }
      for (const body of ["", "原�😀\r\n"]) {
        const le = Buffer.from("\ufeff" + body, "utf16le"), bytes = endian === "LE" ? le : le.swap16()
        const ref = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", `原件-${endian}.txt`)
        expect(await reader.execute!({ reference: ref.url }, options)).toBe(body)
      }
      const prefixLE = Buffer.from("\ufeff" + "a".repeat(100007), "utf16le")
      const prefix = endian === "LE" ? prefixLE : prefixLE.swap16()
      const malformed = Buffer.concat([prefix, Buffer.from([0x41])])
      const invalid = await AttachmentStore.write(Instance.project.id, malformed, "text/plain", `畸形-${endian}.txt`)
      expect(await reader.execute!({ reference: invalid.url }, options)).toBe(`Error reading attachment: Invalid utf-16${endian.toLowerCase()} text`)
      const nul = Buffer.concat([prefix, Buffer.from([0, 0])])
      const binary = await AttachmentStore.write(Instance.project.id, nul, "text/plain", `NUL-${endian}.txt`)
      const located = AttachmentStore.nameFromUrl(binary.url)!
      expect(await reader.execute!({ reference: binary.url }, options)).toBe(`Error reading attachment: Cannot read binary file: ${located.name} (NUL byte at offset ${prefix.length})`)
      expect(await AttachmentStore.read(located.projectID, located.name)).toEqual(nul)
    }
  } })
}, 30_000)

test("stage attachment reads preserve complete UTF-8 characters at every prefix boundary and count exact undisplayed bytes", async () => {
  await using project = await memoryProject("attachment-character-budget")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = createReadAttachmentTool(Instance.project.id).read_attachment
    const options = { toolCallId: "attachment-character-budget", messages: [], context: {} }
    for (const bom of ["", "\ufeff"]) {
      for (const char of ["é", "中", "🙂"]) {
        const width = Buffer.byteLength(char, "utf8")
        for (let included = 1; included <= width; included++) {
          const prefix = "a".repeat(200_000 - included - Buffer.byteLength(bom, "utf8"))
          const bytes = Buffer.from(bom + prefix + char + "尾", "utf8")
          const reference = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", `boundary-${bom.length}-${width}-${included}.txt`)
          const expected = prefix + (included === width ? char : "")
          const remaining = bytes.length - Buffer.byteLength(bom + expected, "utf8")
          expect(await reader.execute!({ reference: reference.url }, options)).toBe(expected + `\n\n[truncated: ${remaining} more bytes not shown]`)
          const located = AttachmentStore.nameFromUrl(reference.url)!
          expect(await AttachmentStore.read(located.projectID, located.name)).toEqual(bytes)
        }
      }
    }
  } })
}, 30_000)

test("stage attachment reads return the strict encoding error for actual malformed bytes inside and beyond the output prefix", async () => {
  await using project = await memoryProject("attachment-strict-encoding")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = createReadAttachmentTool(Instance.project.id).read_attachment
    const options = { toolCallId: "attachment-strict-encoding", messages: [], context: {} }
    for (const invalid of [[0xff], [0x80], [0xe2, 0x82], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80]]) {
      for (const prefix of ["A", "a".repeat(200_007)]) {
        const bytes = Buffer.concat([Buffer.from(prefix), Buffer.from(invalid)])
        const reference = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "malformed.txt")
        expect(await reader.execute!({ reference: reference.url }, options)).toBe("Error reading attachment: Invalid utf-8 text")
        const located = AttachmentStore.nameFromUrl(reference.url)!
        expect(await AttachmentStore.read(located.projectID, located.name)).toEqual(bytes)
      }
    }
    const splitAtBudget = Buffer.concat([Buffer.from("a".repeat(199_999)), Buffer.from([0xe2, 0x82])])
    const truncated = await AttachmentStore.write(Instance.project.id, splitAtBudget, "text/plain", "incomplete-eof.txt")
    expect(await reader.execute!({ reference: truncated.url }, options)).toBe("Error reading attachment: Invalid utf-8 text")
  } })
}, 30_000)

test("stage attachment reads retain empty text, original replacement characters, literal escapes and their existing BOM display", async () => {
  await using project = await memoryProject("attachment-original-characters")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = createReadAttachmentTool(Instance.project.id).read_attachment
    const options = { toolCallId: "attachment-original-characters", messages: [], context: {} }
    for (const text of ["", "\ufeff", "A�B", "\ufeffA�🙂B\r\n", "状态\\0\\u0000 NUL 0 null", "a".repeat(199_996) + "🙂"]) {
      const bytes = Buffer.from(text, "utf8")
      const reference = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "literal.txt")
      expect(await reader.execute!({ reference: reference.url }, options)).toBe(text.startsWith("\ufeff") ? text.slice(1) : text)
      const located = AttachmentStore.nameFromUrl(reference.url)!
      expect(await AttachmentStore.read(located.projectID, located.name)).toEqual(bytes)
    }
  } })
}, 30_000)

test("attachment text admission checks actual NUL beyond the display budget and preserves literal escapes", async () => {
  await using project = await memoryProject("attachment-nul-boundary")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = createReadAttachmentTool(Instance.project.id).read_attachment
    const options = { toolCallId: "attachment-nul", messages: [], context: {} }
    const bytes = Buffer.from("a".repeat(200_007) + "\0tail")
    const reference = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "late-nul.txt")
    const located = AttachmentStore.nameFromUrl(reference.url)!
    expect(await reader.execute!({ reference: reference.url }, options)).toBe(
      `Error reading attachment: Cannot read binary file: ${located.name} (NUL byte at offset 200007)`,
    )
    expect(await AttachmentStore.read(located.projectID, located.name)).toEqual(bytes)
    const literal = '\ufeff状态\\0待复核\\u0000\n{"value":0,"empty":null,"word":"NUL"}\n'
    const valid = await AttachmentStore.write(Instance.project.id, Buffer.from(literal), "text/plain", "literal.txt")
    expect(await reader.execute!({ reference: valid.url }, options)).toBe(literal.slice(1))
    const long = "a".repeat(200_007)
    const capped = await AttachmentStore.write(Instance.project.id, Buffer.from(long), "text/plain", "capped.txt")
    expect(await reader.execute!({ reference: capped.url }, options)).toBe("a".repeat(200_000) + "\n\n[truncated: 7 more bytes not shown]")
  } })
}, 30_000)

async function context(): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Attachment source read contract" })
  return {
    sessionID: session.id,
    messageID: "message_attachment_source_contract",
    callID: "tool_attachment_source_contract",
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    executionAuthority: await resolveSessionExecutionAuthority({
      sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
    }),
    executionSurface: Tool.executionSurface(["read"], []),
    metadata() {},
  }
}

test("stored HTML returns embedded images in requested order while retaining the original document", async () => {
  await using project = await memoryProject("attachment-html-read")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const photo = (background: string) => sharp({ create: { width: 4, height: 3, channels: 3, background } })
    const a = await photo("red").png().toBuffer()
    const b = await photo("blue").webp().toBuffer()
    const html = `<h1>两仓单据</h1><!-- <img> --><script>const x = "<img>"</script><template><img></template>
      <section><img src="data:image/png;base64,${a.toString("base64")}"></section>
      <img src="outside.jpg"><p><img src="data:image/webp;base64,${b.toString("base64")}"></p>`
    const projectID = Instance.project.id
    const doc = await AttachmentStore.write(projectID, Buffer.from(html), "text/html", "清点 #52.html")
    const reader = await ReadTool.init()
    const ctx = await context()
    const filePath = doc.url
    const first = await reader.execute({ filePath, htmlImage: 1 }, ctx)
    expect(first.metadata).toMatchObject({ readType: "binary", source: { url: filePath, mime: "text/html" } })
    expect(first.attachments?.[0]).toMatchObject({ mime: "image/png", filename: "清点 #52.image-1.png" })
    const batch = await reader.execute({ files: [{ filePath, limit: 1 }, { filePath, htmlImage: 3 }, { filePath, htmlImage: 1 }] }, ctx)
    expect(batch.output).toContain("两仓单据")
    expect(batch.output).toContain("Read item 2 -> Tool attachment 1\nHTML image 3 read successfully")
    expect(batch.output).toContain("Read item 3 -> Tool attachment 2\nHTML image 1 read successfully")
    const actual = await Promise.all(batch.attachments!.map(async ({ url }) =>
      (await AttachmentStore.readVerifiedReference({ projectID, url })).bytes))
    expect(actual).toEqual([b, a])
    const local = "归档 #54.html"
    await fs.writeFile(path.join(project.path, local), html)
    const quoted = await reader.execute({ filePath: local, htmlImage: 3 }, ctx)
    expect(quoted.metadata).toMatchObject({ source: { url: filePath, filename: local, mime: "text/html" } })
    expect(quoted.attachments?.[0]).toMatchObject({ url: batch.attachments![0]!.url, filename: "归档 #54.image-3.webp" })
    const mixed = await reader.execute({ files: [{ filePath: local, htmlImage: 1 }, { filePath, htmlImage: 3 }] }, ctx)
    expect(mixed.attachments?.map(file => file.url)).toEqual([first.attachments![0]!.url, batch.attachments![0]!.url])
    await expect(reader.execute({ filePath, htmlImage: 2 }, ctx)).rejects.toThrow("HTML image 2 requires an embedded PNG")
    await expect(reader.execute({ filePath, htmlImage: 4 }, ctx)).rejects.toThrow("outside the document's 3 img elements")
    await expect(reader.execute({ filePath, htmlImage: 1, offset: 2 }, ctx)).rejects.toThrow("without other selectors")
  } })
})

test("stored ZIP reads list ordered entries and read bounded text by the displayed member number", async () => {
  await using project = await memoryProject("attachment-zip-read")
  await Instance.provide({ directory: project.path, fn: async () => {
    const zip = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false })
    await zip.add("报表/签收 #34.csv", new TextReader("stall,units\r\n东,78\r\n"))
    await zip.add("报表/签收 #34 (2).csv", new TextReader("stall,units\r\n西,96\r\n"))
    await zip.add("binary.bin", new TextReader("opaque"))
    const bytes = Buffer.from(await (await zip.close()).arrayBuffer())
    const ref = await AttachmentStore.write(Instance.project.id, bytes, "application/zip", "盘点.zip")
    const reader = await ReadTool.init()
    const ctx = await context()
    const filePath = ref.url
    const listing = await reader.execute({ filePath, limit: 2 }, ctx)
    expect(listing.metadata).toMatchObject({ readType: "text", totalLines: 3, nextPages: [{ offset: 3 }] })
    expect(listing.output).toContain('"zipMember":2,"path":"报表/签收 #34 (2).csv"')
    const west = await reader.execute({ filePath, zipMember: 2, offset: 2 }, ctx)
    expect(west.title).toBe("2 · 报表/签收 #34 (2).csv · 盘点.zip")
    expect(west.output).toContain("2: 西,96")
    expect(west.sources?.[0]).toMatchObject({ origin: "attachment", title: "盘点.zip", symbol: "2 · 报表/签收 #34 (2).csv" })
    const batch = await reader.execute({ files: [{ filePath, zipMember: 2 }, { filePath, zipMember: 1 }] }, ctx)
    expect(decodeReadOutput(batch.output, batch.metadata)?.sections.map(s => s.body?.trim())).toEqual([
      "1: stall,units\n2: 西,96", "1: stall,units\n2: 东,78",
    ])
    expect(batch.sources?.map(s => "symbol" in s && s.symbol)).toEqual(["2 · 报表/签收 #34 (2).csv", "1 · 报表/签收 #34.csv"])
    await expect(reader.execute({ filePath, zipMember: 3 }, ctx)).rejects.toThrow("ZIP member 3 is not readable text")
    await expect(reader.execute({ filePath, zipMember: 4 }, ctx)).rejects.toThrow("ZIP member 4 is outside the 3-entry archive")
  } })
}, 30_000)

test("attachment URL, shorthand and physical-path reads retain original names, exact paths and cited ranges", async () => {
  await using project = await memoryProject("attachment-source-name")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reference = await AttachmentStore.write(Instance.project.id, Buffer.from("one\ntwo\nthree\nfour\nfive\n"), "text/markdown", " Résumé（终版）.md")
    const located = AttachmentStore.nameFromUrl(reference.url)!
    const absolute = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
    const reader = await ReadTool.init()
    const ctx = await context()
    const results: string[] = []
    const paths = [reference.url, `attachment:${located.name}`, `attachment://${located.name}`, absolute, path.relative(project.path, absolute)]
    if (process.platform === "win32") paths.push(absolute.toUpperCase())
    for (const filePath of paths) {
      const result = await reader.execute({ filePath, offset: 3, limit: 2 }, ctx)
      expect(result.title).toBe(reference.filename!)
      expect(Message.SourcePayload.parse(result.sources![0])).toMatchObject({
        type: "source-file", origin: "attachment", path: absolute, title: reference.filename,
        range: { startLine: 3, endLine: 4 }, provider: "opencorvus-read", snippet: "three\nfour",
      })
      expect(result.output).toContain("3: three")
      results.push(result.sources![0].sourceId)
    }
    expect(new Set(results).size).toBe(1)
    const copy = path.join(project.path, located.name)
    await fs.copyFile(absolute, copy)
    const copied = await reader.execute({ filePath: copy, offset: 3, limit: 2 }, ctx)
    expect(copied).toMatchObject({ title: located.name, sources: [{ path: copy, title: located.name }] })
    const metadata = await reader.execute({ filePath: absolute + ".metadata.json" }, ctx)
    expect(metadata.output).toContain(reference.filename!)
  } })
}, 30_000)

test("text read sources retain the original bounded preview across file edits and preserve actual windows", async () => {
  await using project = await memoryProject("read-source-snapshot")
  await Instance.provide({ directory: project.path, fn: async () => {
    const filePath = path.join(project.path, "source.md")
    const lines = ["  original heading 中文😀\t  ", "", ...Array.from({ length: 24 }, (_, index) => `line ${index + 3}`)]
    await fs.writeFile(filePath, lines.join("\n") + "\n")
    const reader = await ReadTool.init(), ctx = await context()
    const original = await reader.execute({ filePath }, ctx)
    const expected = lines.slice(0, 20).join("\n")
    expect(Message.SourcePayload.parse(original.sources![0])).toMatchObject({
      type: "source-file", path: filePath, snippet: expected, provider: "opencorvus-read",
    })
    expect(original.metadata).toMatchObject({ preview: expected, readType: "text", lines: 26, totalLines: 26 })
    const window = await reader.execute({ filePath, offset: 21, limit: 3 }, ctx)
    expect(window.sources![0]).toMatchObject({ snippet: "line 21\nline 22\nline 23", range: { startLine: 21, endLine: 23 } })
    expect(window.output).toContain("21: line 21\n22: line 22\n23: line 23")
    await fs.writeFile(filePath, "  confirmed content\n")
    const current = await reader.execute({ filePath }, ctx)
    expect(original.sources![0]).toMatchObject({ type: "source-file", snippet: expected })
    expect(current.sources![0]).toMatchObject({ type: "source-file", snippet: "  confirmed content" })
    expect(current.sources![0].sourceId).toBe(original.sources![0].sourceId)
    expect(await fs.readFile(filePath, "utf8")).toBe("  confirmed content\n")
  } })
}, 30_000)

test("text read source excerpts carry the existing redacted preview and exact empty content", async () => {
  await using project = await memoryProject("read-source-redacted-preview")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    await fs.writeFile(path.join(project.path, "inline.md"), "before data:text/plain;base64,YQ== after\n")
    const redacted = await reader.execute({ filePath: "inline.md" }, ctx)
    const expected = "before inline_binary_omitted(kind=data_url offset=7 media=text/plain payload_chars=4) after"
    expect(redacted.sources![0]).toMatchObject({ snippet: expected })
    expect(redacted.metadata).toMatchObject({ preview: expected, readType: "text", lines: 1, totalLines: 1 })
    await fs.writeFile(path.join(project.path, "empty.md"), "")
    const empty = await reader.execute({ filePath: "empty.md" }, ctx)
    expect(empty.sources![0]).toMatchObject({ snippet: "" })
    expect(empty.metadata).toMatchObject({ preview: "", readType: "text", lines: 0, totalLines: 0 })
  } })
}, 30_000)

test("thin intervals straddling a single tick expand toward the smaller excess", () => {
  expect(normalizedImageInterval(1024, 41, 42)).toEqual([40, 41])
  expect(normalizedImageInterval(1024, 43, 44)).toEqual([42, 43])
  expect(normalizedImageInterval(16384, 0, 1)).toEqual([0, 1])
  expect(normalizedImageInterval(16384, 16383, 16384)).toEqual([999, 1000])
  expect(normalizedImageInterval(1000, 0, 1000)).toEqual([0, 1000])
})

test("inspection coordinates recover a single oriented sample and a strip reaching the right edge", async () => {
  await using project = await memoryProject("inspect-read-region")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const inspector = await VisionInspectTool.init()
    const reader = await ReadTool.init()
    const ctx = { ...await context(), executionSurface: Tool.executionSurface(["read", "vision_inspect"], []) }
    for (const { width, height, border, orientation, expected } of [
      { width: 1, height: 1, border: { left: 31, top: 67, right: 32, bottom: 60 }, orientation: 6,
        expected: { left: 60, top: 31, width: 1, height: 1 } },
      { width: 194, height: 12, border: { left: 277, top: 9, right: 0, bottom: 11 }, orientation: 1,
        expected: { left: 277, top: 9, width: 194, height: 12 } },
    ]) {
      const bytes = await sharp({ create: { width, height, channels: 3, background: "#2050aa" } })
        .extend({ ...border, background: "#f3dfbe" }).withMetadata({ orientation }).png().toBuffer()
      const file = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "trace.png")
      const report = await inspector.execute({ action: "inspect", filePath: file.url }, ctx)
      const { contentBounds } = JSON.parse(report.output)
      expect(contentBounds.pixels).toEqual({ x: expected.left, y: expected.top, width, height })
      const detail = await reader.execute({ filePath: file.url, imageRegion: { ...contentBounds.normalized1000, zoom: 3 } }, ctx)
      expect(detail.metadata).toMatchObject({
        imageRegion: { ...expected, outputWidth: 3 * width, outputHeight: 3 * height },
      })
    }
  } })
}, 30_000)

test("exact inspected regions isolate a fine mark on the oriented source and validate its edges", async () => {
  await using project = await memoryProject("inspect-read-pixels")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const inspector = await VisionInspectTool.init()
    const reader = await ReadTool.init()
    const ctx = { ...await context(), executionSurface: Tool.executionSurface(["read", "vision_inspect"], []) }
    const bytes = await sharp({ create: { width: 1, height: 65, channels: 3, background: "#dc3754" } })
      .extend({ left: 12011, right: 3988, top: 17, bottom: 43, background: "#f3f6fb" })
      .withMetadata({ orientation: 6 }).png().toBuffer()
    const file = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "rule.png")
    const inspected = await inspector.execute({ action: "inspect", filePath: file.url }, ctx)
    const { contentBounds, snapshots } = JSON.parse(inspected.output)
    expect(contentBounds.pixels).toEqual({ x: 43, y: 12011, width: 65, height: 1 })
    const read = snapshots[0].read
    const detail = await reader.execute(reader.parameters.parse({ files: [
      { ...read, imageRegion: contentBounds.normalized1000 },
      { ...read, imageRegion: { ...contentBounds.pixels, zoom: 8 } },
      { ...read, imageRegion: { x: 124, y: 15999, width: 1, height: 1 } },
    ] }), ctx)
    expect(detail.metadata).toMatchObject({ snapshots: [
      { index: 0, imageRegion: { top: 12000, width: 65, height: 16 } },
      { index: 1, imageRegion: { left: 43, top: 12011, width: 65, height: 1, outputWidth: 520, outputHeight: 8 } },
      { index: 2, imageRegion: { left: 124, top: 15999, width: 1, height: 1 } },
    ] })
    const mark = await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: detail.attachments![1]!.url })
    const report = await inspector.execute({ action: "inspect", filePath: mark.reference.url }, ctx)
    expect(JSON.parse(report.output)).toMatchObject({ width: 520, height: 8, palette: [{ hex: "#DC3754", share: 1 }] })
    await expect(reader.execute({ filePath: file.url, imageRegion: { x: 124, y: 15999, width: 1, height: 2 } }, ctx))
      .rejects.toThrow("imageRegion pixel rectangle (124,15999) 1x2 exceeds the 125x16000 oriented image.")
  } })
}, 60_000)

test("a capped twofold zoom keeps the center rule at the same boundary before and after rotation", async () => {
  await using project = await memoryProject("read-capped-rule")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const reader = await ReadTool.init(), projectID = Instance.project.id
    const paper = Buffer.from("153052", "hex"), ink = Buffer.from("237ad1", "hex")
    const raw = Buffer.alloc(640 * 480 * 3, paper)
    for (let y = 0; y < 480; y++) raw.set(ink, (y * 640 + 320) * 3)
    const entries = await Promise.all([1, 6].map(async orientation => {
      const bytes = await sharp(raw, { raw: { width: 640, height: 480, channels: 3 } })
        .withMetadata({ orientation, density: 144 }).png().toBuffer()
      const source = await AttachmentStore.write(projectID, bytes, "image/png", "rule.png")
      const imageRegion = orientation === 1
        ? { x: 0, y: 0, width: 640, height: 480, zoom: 2 }
        : { x1: 0, y1: 0, x2: 1000, y2: 1000, zoom: 2 }
      return { filePath: source.url, imageRegion }
    }))
    const result = await reader.execute(reader.parameters.parse({ files: entries }), await context())
    expect(result.attachments).toHaveLength(2)
    for (const [index, file] of result.attachments!.entries()) {
      const image = sharp((await AttachmentStore.readVerifiedReference({ projectID, url: file.url })).bytes)
      const size = index === 0 ? { width: 1182, height: 887 } : { width: 887, height: 1182 }
      expect(await image.metadata()).toMatchObject({ ...size, channels: 3, density: 144 })
      // Source column 320 begins at exactly half the output extent, index 591.
      const strip = index === 0
        ? { left: 590, top: 443, width: 4, height: 1 }
        : { left: 443, top: 590, width: 1, height: 4 }
      expect(await image.extract(strip).raw().toBuffer()).toEqual(Buffer.concat([paper, ink, ink, paper]))
    }
  } })
}, 60_000)

test("magnified oriented crops replicate straight color and alpha even at the model pixel limit", async () => {
  await using project = await memoryProject("read-alpha-zoom")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const reader = await ReadTool.init()
    const projectID = Instance.project.id
    const a = [43, 83, 150, 128], b = [43, 80, 150, 1], c = [154, 221, 31, 0], d = [9, 66, 197, 254]
    const bytes = await sharp(Buffer.from([...a, ...b, ...c, ...d, ...a, ...b]), { raw: { width: 2, height: 3, channels: 4 } })
      .withMetadata({ orientation: 6, density: 144 }).png().toBuffer()
    const ref = await AttachmentStore.write(projectID, bytes, "image/png", "swatches.png")
    const result = await reader.execute({ files: [
      { filePath: ref.url, imageRegion: { x: 1, y: 0, width: 2, height: 2, zoom: 2 } },
      { filePath: ref.url, imageRegion: { x: 0, y: 1, width: 3, height: 1, zoom: 8000 } },
    ] }, await context())
    const [crop, strip] = await Promise.all(result.attachments!.map(async ({ url }) =>
      sharp((await AttachmentStore.readVerifiedReference({ projectID, url })).bytes)))
    expect(await crop!.metadata()).toMatchObject({ width: 4, height: 4, density: 144 })
    expect(await crop!.raw().toBuffer()).toEqual(Buffer.from([
      c, c, a, a, c, c, a, a,
      d, d, b, b, d, d, b, b,
    ].flat()))
    expect(await strip!.metadata()).toMatchObject({ width: 1774, height: 591 })
    const edge = await strip!.extract({ left: 591, top: 590, width: 2, height: 1 }).raw().toBuffer()
    expect(edge).toEqual(Buffer.from([...b, ...d]))
  } })
}, 60_000)

test("single-pixel receipts preserve the oriented straight RGBA sample across zoom and batch reuse", async () => {
  await using project = await memoryProject("read-pixel")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const reader = await ReadTool.init(), ctx = await context()
    const bytes = await sharp(Buffer.from([
      43, 83, 150, 128, 43, 80, 150, 1,
      154, 221, 31, 0, 9, 66, 197, 254,
    ]), { raw: { width: 2, height: 2, channels: 4 } }).withMetadata({ orientation: 6, density: 144 }).png().toBuffer()
    const { url } = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "swatches.png")
    const samples = [
      [0, 0, 1, "#9ADD1F00"], [1, 0, 2, "#2B539680"], [1, 1, 1, "#2B509601"],
      [0, 1, 3, "#0942C5FE"], [1, 0, 2, "#2B539680"],
    ] as const
    const result = await reader.execute({ files: samples.map(([x, y, zoom]) => ({
      filePath: url, imageRegion: { x, y, width: 1, height: 1, zoom },
    })) }, ctx)
    expect(result.metadata).toMatchObject({ snapshots: samples.map(([left, top, zoom, pixelRGBA], index) => ({
      index, attachmentIndex: index, imageRegion: { left, top, pixelRGBA, outputWidth: zoom, outputHeight: zoom },
    })) })
    const sections = decodeReadOutput(result.output, result.metadata)!.sections
    for (const [index, [, , zoom, hex]] of samples.entries()) {
      expect(sections[index]!.body).toContain(`RGBA ${hex}`)
      const saved = await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: result.attachments![index]!.url })
      expect(await sharp(saved.bytes).metadata()).toMatchObject({ density: 144, width: zoom, height: zoom })
      expect(await sharp(saved.bytes).raw().toBuffer()).toEqual(Buffer.alloc(zoom * zoom * 4, Buffer.from(hex.slice(1), "hex")))
    }
  } })
}, 30_000)

test("explicit regions follow inspected binary sources through same-path changes and mixed reads", async () => {
  await using project = await memoryProject("binary-image-regions")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const reader = await ReadTool.init(), inspector = await VisionInspectTool.init()
    const ctx = { ...await context(), executionSurface: Tool.executionSurface(["read", "vision_inspect"], []) }
    const projectID = Instance.project.id
    const filePath = "素材"
    const original = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#123456" } })
      .extend({ left: 2, top: 1, right: 1, bottom: 1, background: "#ffffff" }).withMetadata({ orientation: 6 }).png().toBuffer()
    await fs.writeFile(path.join(project.path, filePath), original)
    const report = await inspector.execute({ action: "inspect", filePath }, ctx)
    const { snapshots, contentBounds } = JSON.parse(report.output)
    const { source } = snapshots[0]
    expect(source).toMatchObject({ filename: filePath, mime: "application/octet-stream" })
    const imageRegion = contentBounds.normalized1000
    const first = await reader.execute({ filePath, imageRegion }, ctx)
    expect(first.metadata).toMatchObject({ source, imageRegion: { left: 1, top: 2, width: 1, height: 1, pixelRGBA: "#123456FF" } })
    expect(first.output).toContain("RGBA #123456FF")
    const replacement = await sharp({ create: { width: 3, height: 4, channels: 3, background: "#abcdef" } }).png().toBuffer()
    await fs.writeFile(path.join(project.path, filePath), replacement)
    await fs.writeFile(path.join(project.path, "notes"), "Keep the original color")
    const batch = await reader.execute({ files: [
      { filePath, imageRegion }, "notes", { filePath: source.url, imageRegion },
    ] }, ctx)
    expect(batch.metadata).toMatchObject({ snapshots: [
      { index: 0, attachmentIndex: 0, source: { filename: filePath, size: replacement.length }, imageRegion: { pixelRGBA: "#ABCDEFFF" } },
      { index: 2, attachmentIndex: 1, source, imageRegion: { pixelRGBA: "#123456FF", detail: { url: first.attachments![0]!.url } } },
    ] })
    expect(batch.output).toContain("Keep the original color")
    const pixels = await Promise.all(batch.attachments!.map(async ({ url, mime }) => {
      const stored = await AttachmentStore.readVerifiedReference({ projectID, url, mime })
      return sharp(stored.bytes).raw().toBuffer()
    }))
    expect(pixels).toEqual([Buffer.from([171, 205, 239]), Buffer.from([18, 52, 86])])
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: source.url, mime: source.mime })).bytes).toEqual(original)
  } })
}, 30_000)

test("explicit binary region requests report a raster error for vectors and undecodable bytes", async () => {
  await using project = await memoryProject("binary-region-types")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), inspector = await VisionInspectTool.init()
    const ctx = { ...await context(), executionSurface: Tool.executionSurface(["read", "vision_inspect"], []) }
    const imageRegion = { x1: 0, y1: 0, x2: 500, y2: 500 }
    const filePath = "asset.bin"
    await fs.writeFile(path.join(project.path, filePath), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
    await expect(inspector.execute({ action: "inspect", filePath }, ctx)).rejects.toMatchObject({ code: "VISION_UNSUPPORTED_MEDIA" })
    await expect(reader.execute({ filePath, imageRegion }, ctx)).rejects.toThrow("imageRegion requires a raster image file.")
    await fs.writeFile(path.join(project.path, filePath), Buffer.from([0, 1, 2, 3]))
    await expect(reader.execute({ files: [{ filePath, imageRegion }] }, ctx)).rejects.toThrow("imageRegion requires a raster image file.")
  } })
}, 30_000)

test("image region reads use the oriented original and return ordered, independently readable details", async () => {
  await using project = await memoryProject("read-image-region")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const reader = await ReadTool.init(), ctx = await context()
    const data = Buffer.from([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
      13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
    ])
    const bytes = await sharp(data, { raw: { width: 4, height: 2, channels: 3 } })
      .withMetadata({ orientation: 6 }).png().toBuffer()
    const projectID = Instance.project.id
    const source = await AttachmentStore.write(projectID, bytes, "image/png", "图.png")
    const imageRegion = { x1: 0, y1: 0, x2: 500, y2: 500, zoom: 3 }
    const detail = await reader.execute({ filePath: source.url, imageRegion }, ctx)
    const file = detail.attachments![0]!
    expect(detail.metadata).toMatchObject({
      readType: "binary", source, imageRegion: {
        sourceWidth: 2, sourceHeight: 4, left: 0, top: 0, width: 1, height: 2, outputWidth: 3, outputHeight: 6,
        detail: { url: file.url, mime: "image/png", filename: "图.region-0-0-1x2.png" },
      },
    })
    const pixels = await AttachmentStore.readVerifiedReference({ projectID, url: file.url, mime: file.mime })
    expect(await sharp(pixels.bytes).raw().toBuffer()).toEqual(Buffer.concat([
      Buffer.alloc(27, Buffer.from([13, 14, 15])), Buffer.alloc(27, Buffer.from([16, 17, 18])),
    ]))
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: source.url, mime: source.mime })).bytes).toEqual(bytes)
    await fs.writeFile(path.join(project.path, "图.png"), bytes)
    const batch = await reader.execute({ files: [
      { filePath: "图.png", imageRegion: { x1: 501, y1: 751, x2: 999, y2: 999 } },
      source.url, { filePath: source.url, imageRegion },
    ] }, ctx)
    expect(batch.metadata).toMatchObject({ snapshots: [
      { index: 0, source, imageRegion: { left: 1, top: 3, width: 1, height: 1, outputWidth: 1, outputHeight: 1 } },
      { index: 1, source }, { index: 2, source, imageRegion: { detail: { url: file.url } } },
    ] })
    const first = batch.attachments![0]!
    const corner = await AttachmentStore.readVerifiedReference({ projectID, url: first.url, mime: first.mime })
    expect(await sharp(corner.bytes).raw().toBuffer()).toEqual(Buffer.from([10, 11, 12]))
    expect(batch.attachments?.map(item => item.url)).toEqual([corner.reference.url, source.url, file.url])
    const capped = await reader.execute({
      filePath: source.url, imageRegion: { x1: 0, y1: 0, x2: 1000, y2: 500, zoom: 1000 },
    }, ctx)
    expect(capped.metadata).toMatchObject({ imageRegion: { outputWidth: 1024, outputHeight: 1024 } })

    const replacement = Buffer.from(bytes)
    replacement[0] = 0
    const blob = AttachmentStore.resolveAbsolute(projectID, path.basename(source.url))!
    await fs.writeFile(blob, replacement)
    const mismatch = `attachment blob digest does not match canonical metadata: ${source.url}`
    await expect(reader.execute({ filePath: source.url, imageRegion }, ctx)).rejects.toThrow(mismatch)
    await expect(reader.execute({ files: [source.url] }, ctx)).rejects.toThrow(mismatch)
    await AttachmentStore.write(projectID, bytes, source.mime, source.filename)
    expect((await reader.execute({ filePath: source.url, imageRegion }, ctx)).attachments).toEqual(detail.attachments)
  } })
}, 30_000)

test("image regions require ordered bounds on an image and a dedicated read window", async () => {
  await using project = await memoryProject("read-image-region-arguments")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    const imageRegion = { x1: 0, y1: 100, x2: 500, y2: 500 }
    const filePath = "目录.txt"
    await fs.writeFile(path.join(project.path, filePath), "text")
    await expect(reader.execute({ filePath, imageRegion }, ctx)).rejects.toThrow("imageRegion requires a raster image file.")
    await expect(reader.execute({ files: [{ filePath, imageRegion: { ...imageRegion, y2: 100 } }] }, ctx))
      .rejects.toThrow("imageRegion requires x1 < x2 and y1 < y2 on the oriented image.")
    await expect(reader.execute({ filePath, imageRegion, asAttachment: true }, ctx))
      .rejects.toThrow("imageRegion requires an image read without asAttachment or text pagination.")
    await expect(reader.execute({ files: [{ filePath, imageRegion, offset: 1 }] }, ctx))
      .rejects.toThrow("imageRegion requires an image read without asAttachment or text pagination.")
    const mixed = reader.parameters.safeParse({ files: [filePath], imageRegion })
    expect(mixed.error?.issues).toMatchObject([{
      code: "unrecognized_keys", keys: ["imageRegion"], message: expect.stringContaining("imageRegion per entry in files"),
    }])
  } })
}, 30_000)

test("mixed workspace reads keep Office snapshots, ordered image bytes, text and directory windows", async () => {
  await using project = await memoryProject("mixed-read-snapshots")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init()
    const ctx = await context()
    const inputs = [
      ["east/logo.png", "128x128@2x.png"],
      ["west/logo.png", "128x128.png"],
    ] as const
    for (const [file, icon] of inputs) {
      await fs.mkdir(path.dirname(path.join(project.path, file)))
      await fs.copyFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons", icon), path.join(project.path, file))
    }
    const workbook = await fs.readFile(path.join(import.meta.dir, "fixture/work-artifact/source-dates-1904.xlsx"))
    await fs.writeFile(path.join(project.path, "汇总.xlsx"), workbook)
    await fs.writeFile(path.join(project.path, "rows.txt"), "A\nB\nC")
    const single = await reader.execute({ filePath: "汇总.xlsx" }, ctx)
    const mixed = await reader.execute({
      files: [{ filePath: "汇总.xlsx" }, { filePath: inputs[0][0] }, { filePath: "east" },
        { filePath: "rows.txt", offset: 2, limit: 1 }, { filePath: inputs[1][0] }],
    }, ctx)
    expect(mixed.output).toContain(single.output)
    expect(mixed.output).toContain("2: B")
    expect(mixed.output).toContain("<type>directory</type>")
    expect(decodeReadOutput(mixed.output, mixed.metadata)?.sections).toMatchObject([
      { kind: "binary", body: single.output },
      { kind: "binary", body: "Read item 2 -> Tool attachment 1\nImage read successfully" },
      { kind: "directory", body: "logo.png" },
      { kind: "file", body: "2: B" },
      { kind: "binary", body: "Read item 5 -> Tool attachment 2\nImage read successfully" },
    ])
    expect(mixed.metadata).toMatchObject({
      batchCount: 5, readType: "text", lines: 2, totalLines: 4,
      snapshots: [
        { index: 0, profile: "office.spreadsheet@1", source: { filename: "汇总.xlsx", size: workbook.length } },
        { index: 1, source: { url: mixed.attachments![0]!.url } },
        { index: 4, source: { url: mixed.attachments![1]!.url } },
      ],
    })
    if (!("snapshots" in mixed.metadata) || !Array.isArray(mixed.metadata.snapshots)) throw new Error("Expected read snapshots")
    const { source } = mixed.metadata.snapshots[0]
    expect(await AttachmentStore.readVerifiedReference({
      projectID: Instance.project.id, url: source.url, mime: source.mime,
    })).toEqual({ reference: source, bytes: workbook })
    expect(mixed.sources?.map((source) => source.title)).toEqual([
      "汇总.xlsx", path.normalize(inputs[0][0]), "rows.txt", path.normalize(inputs[1][0]),
    ])
    expect(mixed.attachments?.map((part) => part.filename)).toEqual(["logo.png", "logo.png"])
    for (const [i, [file]] of inputs.entries()) {
      const item = mixed.attachments![i]!
      const original = await AttachmentStore.readVerifiedReference({
        projectID: Instance.project.id, url: item.url, mime: item.mime,
      })
      expect(original.bytes).toEqual(await fs.readFile(path.join(project.path, file)))
    }
    const images = await reader.execute({ files: inputs.map(([file]) => file) }, ctx)
    expect(images.attachments).toEqual(mixed.attachments)
    expect(images.metadata).toMatchObject({ batchCount: 2, readType: "binary", lines: 0, totalLines: 0 })
  } })
})

function savedAttachment(result: { output: string; metadata: object }) {
  const { metadata } = result
  if (!("source" in metadata) || !("downloadUrl" in metadata) || typeof metadata.downloadUrl !== "string") {
    throw new Error("Expected the saved file and its download address")
  }
  const receipt = JSON.parse(result.output.slice(result.output.indexOf("\n") + 1))
  expect(receipt).toEqual({ source: metadata.source, downloadUrl: metadata.downloadUrl })
  return { source: metadata.source as AttachmentStore.Reference, downloadUrl: metadata.downloadUrl }
}

test("read preserves the upload name for each source while identical bytes retain one published identity", async () => {
  await using project = await memoryProject("attachment-upload-source")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    const bytes = await fs.readFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128.png"))
    const image = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "capture.png")
    const sheet = await AttachmentStore.write(Instance.project.id, Buffer.from("first,second"), "text/csv", "source.csv")
    const renamedFilename = "本次（东区）.png"
    const renamed = await AttachmentStore.write(Instance.project.id, bytes, image.mime, renamedFilename)
    const csv = await AttachmentStore.write(Instance.project.id, Buffer.from("first,second"), sheet.mime, "数据.csv")
    const upload = (...refs: AttachmentStore.Reference[]): Message.WithParts => {
      const id = "msg_upload_" + ctx.messages.length, sessionID = ctx.sessionID
      return {
        info: {
          id, sessionID, role: "user", author: "user", agent: "work", time: { created: Date.now() },
          model: { providerID: "test", modelID: "upload" },
        },
        parts: refs.map((ref, index) => ({
          id: id + "_" + index, sessionID, messageID: id, type: "file", presentation: "attachment-index",
          url: ref.url, mime: ref.mime, filename: ref.filename,
        })),
      }
    }
    ctx.messages.push(upload(image), upload(renamed, csv))
    const single = await reader.execute({ filePath: image.url }, ctx)
    expect(single).toMatchObject({
      title: renamed.filename, sources: [{ title: renamed.filename, origin: "attachment" }],
      attachments: [{ filename: renamed.filename, url: image.url }],
    })
    const batch = await reader.execute({ files: [sheet.url, image.url] }, ctx)
    expect(batch.title).toBe(`2 files (${csv.filename}, ...)`)
    expect((await reader.execute({ files: [image.url] }, ctx)).title).toBe(renamedFilename)
    expect(batch.sources?.map(source => source.title)).toEqual([csv.filename, renamed.filename])
    expect(batch.sources?.[1]?.sourceId).toBe(single.sources![0].sourceId)
    expect(batch.attachments).toEqual(single.attachments)
    expect(batch.metadata).toMatchObject({ snapshots: [{ index: 1, source: renamed }] })
    const download = await reader.execute({ filePath: image.url, asAttachment: true }, ctx)
    const { source, downloadUrl } = savedAttachment(download)
    expect(source).toEqual(renamed)
    expect(new URL(downloadUrl, "http://localhost").searchParams.get("download")).toBe(renamedFilename)
    expect(await AttachmentStore.readVerifiedReference({
      projectID: Instance.project.id, url: image.url, mime: image.mime,
    })).toEqual({ reference: image, bytes })
    const relabeled = { ...image, filename: "本次图表.dat" }
    const costs = { ...sheet, filename: "成本.txt" }
    ctx.messages.push(upload(relabeled, costs))
    const alias = await reader.execute({ filePath: relabeled.url, asAttachment: true }, ctx)
    const aliasReceipt = savedAttachment(alias)
    expect(aliasReceipt.source).toEqual(relabeled)
    const link = new URL(aliasReceipt.downloadUrl, "http://localhost")
    expect([link.pathname, link.searchParams.get("download")]).toEqual([image.url, relabeled.filename])
    const mixed = await reader.execute({ files: [costs.url, relabeled.url] }, ctx)
    expect(mixed.sources?.map(item => item.title)).toEqual([costs.filename, relabeled.filename])
    expect(mixed.attachments).toMatchObject([{ url: image.url, filename: relabeled.filename, mime: image.mime }])
    expect(mixed.metadata).toMatchObject({ snapshots: [{ index: 1, source: relabeled }] })
    expect(await AttachmentStore.requireReference({ projectID: Instance.project.id, url: image.url })).toEqual(image)
    const other = await context()
    other.messages = ctx.messages
    expect((await reader.execute({ filePath: image.url }, other)).title).toBe(image.filename!)
    ctx.messages.push(upload(renamed, { ...renamed, filename: "第二份.png" }))
    expect((await reader.execute({ filePath: image.url }, ctx)).title).toBe(image.filename!)
  } })
}, 30_000)

test("a batch publishes each verified crop once and preserves every source, name and position", async () => {
  await using project = await memoryProject("attachment-region-reuse")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const reader = await ReadTool.init(), ctx = await context()
    const icon = (size: number) => fs.readFile(path.resolve(import.meta.dir, `../../overlay/src-tauri/icons/${size}x${size}.png`))
    const bytes = await icon(128)
    const a = await AttachmentStore.write(projectID, bytes, "image/png", "first.png")
    const b = await AttachmentStore.write(projectID, bytes, "application/octet-stream", "副本.dat")
    const c = await AttachmentStore.write(projectID, await icon(64), "image/png", "second.png")
    const left = { x1: 0, y1: 0, x2: 500, y2: 1000 }
    const files = [
      { filePath: a.url, imageRegion: left },
      { filePath: b.url, imageRegion: { ...left, zoom: 1 } },
      { filePath: b.url, imageRegion: { ...left, zoom: 2 } },
      { filePath: a.url, imageRegion: { ...left, x1: 500, x2: 1000 } },
      { filePath: c.url, imageRegion: left },
      { filePath: a.url, imageRegion: { x: 0, y: 0, width: 64, height: 128 } },
    ]
    const publish = spyOn(AttachmentStore, "write")
    try {
      const result = await reader.execute({ files }, ctx)
      expect(publish.mock.calls.length).toBe(4)
      const first = result.attachments![0]!
      expect(result.metadata).toMatchObject({ snapshots: [
        { index: 0, attachmentIndex: 0, source: a, imageRegion: { width: 64, height: 128 } },
        { index: 1, attachmentIndex: 1, source: b, imageRegion: { detail: { filename: "副本.region-0-0-64x128.png", url: first.url } } },
        { index: 2, attachmentIndex: 2, source: b, imageRegion: { outputWidth: 128, outputHeight: 256 } },
        { index: 3, attachmentIndex: 3, source: a, imageRegion: { left: 64, width: 64 } },
        { index: 4, attachmentIndex: 4, source: c, imageRegion: { width: 32, height: 64 } },
        { index: 5, attachmentIndex: 5, source: a, imageRegion: { detail: { url: first.url } } },
      ] })
      expect(result.attachments!.map(file => file.filename)).toEqual([
        "first.region-0-0-64x128.png", "副本.region-0-0-64x128.png", "副本.region-0-0-64x128.png",
        "first.region-64-0-64x128.png", "second.region-0-0-32x64.png", "first.region-0-0-64x128.png",
      ])
      const saved = await AttachmentStore.readVerifiedReference({ projectID, url: first.url })
      const name = AttachmentStore.nameFromUrl(first.url)!.name
      await fs.writeFile(AttachmentStore.resolveAbsolute(projectID, name)!, "damaged")
      const again = await reader.execute({ files: files.slice(0, 2) }, ctx)
      expect(publish.mock.calls.length).toBe(5)
      expect(again.attachments?.map(file => file.url)).toEqual([first.url, first.url])
      expect((await AttachmentStore.readVerifiedReference({ projectID, url: first.url })).bytes).toEqual(saved.bytes)
    } finally {
      publish.mockRestore()
    }
  } })
}, 60_000)

test("different crops reuse verified pixels within one batch and follow a replacement at the same path", async () => {
  await using project = await memoryProject("multiple-region-versions")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const projectID = Instance.project.id, ctx = await context(), reader = await ReadTool.init()
    const filePath = "sample.png", file = path.join(project.path, filePath)
    const picture = async (width: number, blue: number) => {
      const data = Buffer.alloc(width * 64 * 3)
      for (let y = 0; y < 64; y++) for (let x = 0; x < width; x++) data.set([x, y, blue], 3 * (y * width + x))
      return sharp(data, { raw: { width, height: 64, channels: 3 } }).png().toBuffer()
    }
    const original = await picture(60, 99), replacement = await picture(96, 181)
    const archive = await AttachmentStore.write(projectID, original, "image/png", filePath)
    await fs.writeFile(file, original)
    // The fifth crop fits only after the replacement. The last one uses
    // the archived bytes outside the window shared by the earlier crops.
    const files = [0, 1, 2, 3, 4].map(i => ({
      filePath, imageRegion: { x: 15 * i, y: 5 * i, width: 13, height: 7, zoom: 1 + i % 2 },
    }))
    files.push({ filePath: archive.url, imageRegion: { x: 3, y: 41, width: 9, height: 6, zoom: 1 } })
    const write = AttachmentStore.write
    let crops = 0
    using publish = spyOn(AttachmentStore, "write").mockImplementation(async (id, data, mime, filename, signal) => {
      const result = await write(id, data, mime, filename, signal)
      if (result.filename?.includes(".region-") && ++crops === 4) await fs.writeFile(file, replacement)
      return result
    })
    using orient = spyOn(sharp.prototype, "autoOrient")
    using extract = spyOn(sharp.prototype, "extract")
    const result = await reader.execute({ files }, ctx)
    expect(orient).toHaveBeenCalledTimes(4)
    expect(extract.mock.calls[1]?.[0]).toEqual({ left: 15, top: 5, width: 43, height: 17 })
    expect(result.attachments).toHaveLength(6)
    for (const [i, entry] of files.entries()) {
      const ref = result.attachments![i]!
      const single = await reader.execute({ ...entry, filePath: i === 4 ? filePath : archive.url }, ctx)
      expect(ref).toEqual(single.attachments![0]!)
      const image = await AttachmentStore.readVerifiedReference({ projectID, url: ref.url })
      const rgb = await sharp(image.bytes).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer()
      expect([...rgb]).toEqual([entry.imageRegion.x, entry.imageRegion.y, i === 4 ? 181 : 99])
    }
  } })
}, 60_000)

test("a cancelled read releases its decoded window for the next batch", async () => {
  await using project = await memoryProject("region-cancel")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const reader = await ReadTool.init(), ctx = await context()
    // Two such windows exceed the shared byte budget, one fits.
    const bytes = await sharp({ create: { width: 2400, height: 2000, channels: 3, background: "#336699" } }).png().toBuffer()
    const source = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "sheet.png")
    const files = ([[400, 300], [0, 0], [2384, 1984]] as const).map(([x, y]) => ({
      filePath: source.url, imageRegion: { x, y, width: 16, height: 16 },
    }))
    const stop = new AbortController(), reason = new Error("Stopped after the second crop")
    const write = AttachmentStore.write
    let published = 0
    using observe = spyOn(AttachmentStore, "write").mockImplementation(async (id, data, mime, filename, signal) => {
      const result = await write(id, data, mime, filename, signal)
      if (++published === 2) stop.abort(reason)
      return result
    })
    await expect(reader.execute({ files }, { ...ctx, abort: stop.signal })).rejects.toBe(reason)
    using orient = spyOn(sharp.prototype, "autoOrient")
    const retry = await reader.execute({ files }, ctx)
    expect(orient).toHaveBeenCalledTimes(2)
    expect(retry.metadata).toMatchObject({ snapshots: [
      { index: 0, imageRegion: { left: 400, top: 300 } },
      { index: 1, imageRegion: { left: 0, top: 0 } },
      { index: 2, imageRegion: { left: 2384, top: 1984 } },
    ] })
  } })
}, 60_000)

test("batch crops share capped output across aliases and read fresh bytes after a workspace edit", async () => {
  await using project = await memoryProject("workspace-region-versions")
  await Instance.provide({ directory: project.path, fn: async () => {
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const reader = await ReadTool.init()
    const projectID = Instance.project.id
    const swatch = (background: string) => sharp({ create: { width: 4, height: 2, channels: 4, background } }).png().toBuffer()
    const first = await swatch("#2b539680"), next = await swatch("#6789ab40")
    const ref = await AttachmentStore.write(projectID, first, "image/png", "original.png")
    const draft = path.join(project.path, "draft.png")
    await fs.writeFile(draft, first)
    await fs.writeFile(path.join(project.path, "copy.png"), first)
    const write = AttachmentStore.write
    const publish = spyOn(AttachmentStore, "write").mockImplementation(async (id, data, mime, filename, signal) => {
      const source = await write(id, data, mime, filename, signal)
      if (source.filename === "draft.png" && source.url === ref.url) await fs.writeFile(draft, next)
      return source
    })
    try {
      const crop = { x: 1, y: 0, width: 2, height: 2 }
      const result = await reader.execute({ files: [
        { filePath: "draft.png", imageRegion: { ...crop, zoom: 512 } },
        { filePath: "draft.png", imageRegion: { ...crop, zoom: 512 } },
        { filePath: ref.url, imageRegion: { ...crop, zoom: 8000 } },
        { filePath: "copy.png", imageRegion: { ...crop, zoom: 1024 } },
        { filePath: ref.url, imageRegion: crop },
      ] }, await context())
      expect(publish.mock.calls.map(call => call[3])).toEqual([
        "draft.png", "draft.region-1-0-2x2.png", "draft.png", "draft.region-1-0-2x2.png",
        "copy.png", "original.region-1-0-2x2.png",
      ])
      const files = result.attachments!
      expect(files.slice(2, 4)).toMatchObject([
        { url: files[0]!.url, filename: "original.region-1-0-2x2.png" },
        { url: files[0]!.url, filename: "copy.region-1-0-2x2.png" },
      ])
      const samples = await Promise.all([files[0]!, files[1]!, files[4]!].map(async ({ url }) => {
        const { bytes } = await AttachmentStore.readVerifiedReference({ projectID, url })
        const image = sharp(bytes)
        const pixel = await image.extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer()
        return [(await image.metadata()).width, pixel.toString("hex")]
      }))
      expect(samples).toEqual([[1024, "2b539680"], [1024, "6789ab40"], [2, "2b539680"]])
    } finally {
      publish.mockRestore()
    }
  } })
}, 60_000)

test("batch metadata can finish out of order while images and source labels follow the request", async () => {
  await using project = await memoryProject("ordered-attachment-preparation")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const reader = await ReadTool.init()
    const ctx = await context()
    const refs = await Promise.all(["128x128.png", "128x128@2x.png"].map(async (icon, index) => {
      const bytes = await fs.readFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons", icon))
      return AttachmentStore.write(projectID, bytes, "image/png", `sheet-${index}.png`)
    }))
    const files = refs.map(ref => ref.url)
    const first = AttachmentStore.nameFromUrl(files[0]!)!
    const release = await acquireProcessLock(AttachmentStore.resolveAbsolute(projectID, first.name)!, { realpath: false })
    const completed: string[] = []
    const read = AttachmentStore.readReference
    const probe = spyOn(AttachmentStore, "readReference").mockImplementation(async (...args) => {
      const ref = await read(...args)
      completed.push(ref.url)
      if (ref.url === files[1]) await release()
      return ref
    })
    const deadline = setTimeout(() => void release(), 3_000)
    try {
      const result = await reader.execute({ files }, ctx)
      expect(completed).toEqual([files[1]!, files[0]!])
      expect(result.attachments?.map(file => file.url)).toEqual(files)
      expect(result.sources?.map(source => source.title)).toEqual(refs.map(ref => ref.filename))
      expect(decodeReadOutput(result.output, result.metadata)?.sections.map(section => section.path)).toEqual(files)
    } finally {
      clearTimeout(deadline)
      probe.mockRestore()
      await release()
    }
  } })
}, 30_000)

test("an earlier batch error settles while a later attachment is locked, then retry reads it", async () => {
  await using project = await memoryProject("ordered-attachment-failure")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const reader = await ReadTool.init()
    const ctx = await context()
    await fs.writeFile(path.join(project.path, "note.txt"), "Review both versions.")
    const ref = await AttachmentStore.write(projectID, Buffer.from("Next page."), "text/plain", "page.txt")
    const name = AttachmentStore.nameFromUrl(ref.url)!.name
    const release = await acquireProcessLock(AttachmentStore.resolveAbsolute(projectID, name)!, { realpath: false })
    const abort = AbortSignal.timeout(4_000)
    try {
      const crop = { filePath: "note.txt", imageRegion: { x1: 0, y1: 0, x2: 500, y2: 500 } }
      await expect(reader.execute({ files: [crop, ref.url] }, { ...ctx, abort }))
        .rejects.toThrow("imageRegion requires a raster image file.")
    } finally {
      await release()
    }
    const retry = await reader.execute({ files: ["note.txt", ref.url] }, ctx)
    expect(decodeReadOutput(retry.output, retry.metadata)?.sections.map(section => section.body))
      .toEqual(["1: Review both versions.", "1: Next page."])
  } })
}, 30_000)

test("attachment readers cancel in both lock queues and the next reader receives the original", async () => {
  await using project = await memoryProject("attachment-lock-wait")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const bytes = await fs.readFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128.png"))
    const reference = await AttachmentStore.write(projectID, bytes, "image/png", "map.png")
    await fs.writeFile(path.join(project.path, "copy.png"), bytes)
    const name = AttachmentStore.nameFromUrl(reference.url)!.name
    const reader = await ReadTool.init()
    const ctx = await context()
    const release = await acquireProcessLock(AttachmentStore.resolveAbsolute(projectID, name)!, { realpath: false })
    const first = new AbortController()
    const second = new AbortController()
    const read = (signal?: AbortSignal) => AttachmentStore.readVerifiedReference({ projectID, url: reference.url, signal })
    const timeout = Promise.withResolvers<never>()
    const deadline = setTimeout(() => timeout.reject(new Error("attachment waiter missed cancellation")), 5_000)
    try {
      const active = read(first.signal)
      const queued = read(second.signal)
      const cancelled = new Error("cancel queued image")
      second.abort(cancelled)
      await expect(Promise.race([queued, timeout.promise])).rejects.toBe(cancelled)
      const interrupted = new Error("interrupt image wait")
      first.abort(interrupted)
      await expect(Promise.race([active, timeout.promise])).rejects.toBe(interrupted)
      for (const entry of [reference.url, "copy.png"]) {
        const request = reader.execute({ files: [entry] }, { ...ctx, abort: AbortSignal.timeout(150) })
        await expect(Promise.race([request, timeout.promise])).rejects.toMatchObject({ name: "TimeoutError" })
      }
    } finally {
      clearTimeout(deadline)
      await release()
    }
    expect(await read()).toEqual({ reference, bytes })
    const retry = await reader.execute({ files: [reference.url, "copy.png"] }, ctx)
    expect(retry.attachments?.map(file => [file.filename, file.url]))
      .toEqual([["map.png", reference.url], ["copy.png", reference.url]])
  } })
}, 30_000)

test("binary attachment read results carry the canonical filename and original bytes", async () => {
  await using project = await memoryProject("attachment-source-image")
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = await fs.readFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128@2x.png"))
    const reference = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "研究图.png")
    const result = await (await ReadTool.init()).execute({ filePath: reference.url }, await context())
    expect(result.title).toBe("研究图.png")
    expect(result.attachments![0]).toMatchObject({ type: "file", mime: "image/png", filename: "研究图.png" })
    const returned = AttachmentStore.nameFromUrl(result.attachments![0].url)!
    expect((await AttachmentStore.read(returned.projectID, returned.name)).equals(bytes)).toBe(true)
    expect(result.sources![0]).toMatchObject({ origin: "attachment", title: "研究图.png" })
    expect(result.metadata).toMatchObject({ readType: "binary", lines: 0, totalLines: 0 })
  } })
}, 30_000)

test("read results describe actual text and directory windows, including empty and capped content", async () => {
  await using project = await memoryProject("read-result-facts")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    const long = Array.from({ length: 100 }, (_, index) => String(index + 1).padStart(3, "0") + "x".repeat(997)).join("\n")
    await fs.writeFile(path.join(project.path, "short.md"), "one\ntwo\n")
    await fs.writeFile(path.join(project.path, "empty.md"), "")
    await fs.writeFile(path.join(project.path, "blank.md"), "\n")
    await fs.writeFile(path.join(project.path, "long.md"), long)
    await fs.mkdir(path.join(project.path, "entries"))
    await fs.mkdir(path.join(project.path, "empty-dir"))
    for (const name of ["a.txt", "b.txt", "c.txt"]) await fs.writeFile(path.join(project.path, "entries", name), name)
    for (const [filePath, offset, limit, expected] of [
      ["short.md", 1, 2000, { readType: "text", offset: 1, lines: 2, totalLines: 2 }],
      ["empty.md", 1, 2000, { readType: "text", offset: 1, lines: 0, totalLines: 0 }],
      ["blank.md", 1, 2000, { readType: "text", offset: 1, lines: 1, totalLines: 1 }],
      ["long.md", 98, 2000, { readType: "text", offset: 98, lines: 3, totalLines: 100 }],
      ["entries", 2, 2000, { readType: "directory", offset: 2, lines: 2, totalLines: 3 }],
      ["empty-dir", 1, 2000, { readType: "directory", offset: 1, lines: 0, totalLines: 0 }],
    ] as const) {
      const result = await reader.execute({ filePath, offset, limit }, ctx)
      expect(result.metadata).toMatchObject(expected)
    }
    const capped = await reader.execute({ filePath: "long.md", limit: 2000 }, ctx)
    const nextRow = capped.metadata.nextPages[0]!.offset
    expect(Buffer.byteLength(capped.output)).toBeLessThanOrEqual(MAX_TEXT_FILE_PAGE_BYTES)
    expect(nextRow).toBeGreaterThan(48)
    expect(capped.metadata).toMatchObject({ readType: "text", offset: 1, lines: nextRow - 1, totalLines: 100, truncated: true })
    expect(capped.sources![0]).toMatchObject({ range: { startLine: 1, endLine: nextRow - 1 } })
    expect(capped.output).toContain(`Use offset=${nextRow} to continue.`)
    const remainder = await reader.execute({ filePath: "long.md", offset: nextRow }, ctx)
    const full = [capped, remainder].map(part => decodeReadOutput(part.output, part.metadata)!.sections[0]!.body).join("\n")
    expect(full).toBe(long.split("\n").map((line, index) => `${index + 1}: ${line}`).join("\n"))
    const empty = await reader.execute({ filePath: "empty.md" }, ctx)
    expect(empty.output).toContain("End of file - total 0 lines")
    const entries = await reader.execute({ filePath: "entries", offset: 2 }, ctx)
    expect(entries.output).toContain("b.txt\nc.txt")
    const window = { filePath: "entries", offset: 2, limit: 1 }
    const middle = await reader.execute(window, ctx)
    const batch = await reader.execute({ files: [window, "empty-dir"] }, ctx)
    expect(decodeReadOutput(batch.output, batch.metadata)?.sections).toMatchObject([
      { kind: "directory", body: "b.txt", note: "(Showing entry 2 of 3. Use offset=3 to continue.)" },
      { kind: "directory", body: "", note: "(Showing 0 entries of 0.)" },
    ])
    for (const page of [middle, batch]) {
      expect(page.output).toContain("b.txt\n\n(Showing entry 2 of 3. Use offset=3 to continue.)")
      const next = page.metadata.nextPages[0]
      expect(next).toEqual({ offset: 3 })
      const tail = await reader.execute({ ...window, ...next }, ctx)
      expect(tail.output).toContain("c.txt\n\n(Showing entry 3 of 3.)")
      expect(tail.metadata).toMatchObject({ offset: 3, lines: 1, totalLines: 3, truncated: false, nextPages: [null] })
    }
  } })
}, 30_000)

test("batch reads give spare text capacity to a long source in either order with a missing path, image and directory", async () => {
  await using project = await memoryProject("read-shared-capacity")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    const code = Array.from({ length: 1300 }, (_, i) => `const tick${i} = ${i}`)
    await fs.writeFile(path.join(project.path, "chart.js"), code.join("\n"))
    await fs.mkdir(path.join(project.path, "design"))
    await fs.copyFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128.png"), path.join(project.path, "design/chart.png"))
    await fs.writeFile(path.join(project.path, "values.csv"), "key,value\na,1\nb,2")
    const batch = ["chart.js", "missing.md", "design/chart.png", "design", "values.csv"]
    for (const files of [batch, batch.toReversed()]) {
      const result = await reader.execute({ files }, ctx)
      const sections = decodeReadOutput(result.output, result.metadata)!.sections
      expect(result.metadata).toMatchObject({
        lines: 1304, totalLines: 1304, truncated: false, nextPages: [null, null, null, null, null],
        missingIndexes: [files.indexOf("missing.md")],
        snapshots: [{ index: 2, source: { filename: "chart.png" } }],
      })
      expect(sections[files.indexOf("chart.js")]).toMatchObject({
        kind: "file", body: code.map((line, i) => `${i + 1}: ${line}`).join("\n"),
      })
      expect(sections[2]).toMatchObject({ kind: "binary", body: "Read item 3 -> Tool attachment 1\nImage read successfully" })
      expect(sections[files.indexOf("design")]).toMatchObject({ kind: "directory", body: "chart.png" })
      expect(result.sources!.map((s) => s.type === "source-file" && path.basename(s.path)))
        .toEqual(files[0] === "chart.js" ? ["chart.js", "chart.png", "values.csv"] : ["values.csv", "chart.png", "chart.js"])
    }
  } })
}, 30_000)

test("batch reads divide the remaining rows fairly after explicit windows and resume each cited range", async () => {
  await using project = await memoryProject("read-shared-lines")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    await fs.writeFile(path.join(project.path, "ticks.txt"), Array.from({ length: 3000 }, (_, i) => String(i + 1)).join("\n"))
    const result = await reader.execute({ files: [
      "ticks.txt", { filePath: "ticks.txt", offset: 1501 }, { filePath: "ticks.txt", offset: 2999, limit: 2 },
    ] }, ctx)
    expect(result.metadata).toMatchObject({
      lines: 2000, totalLines: 9000, truncated: true, nextPages: [{ offset: 1000 }, { offset: 2500 }, null],
    })
    expect(result.sources).toMatchObject([
      { range: { startLine: 1, endLine: 999 } },
      { range: { startLine: 1501, endLine: 2499 } },
      { range: { startLine: 2999, endLine: 3000 } },
    ])
    expect(result.output).toContain("999: 999\n\n(Showing lines 1-999 of 3000. Use offset=1000 to continue.)")
    expect(result.output).toContain("2499: 2499\n\n(Showing lines 1501-2499 of 3000. Use offset=2500 to continue.)")
  } })
}, 30_000)

test("batch reads redistribute spare bytes to complete lines and keep an offset page contiguous", async () => {
  await using project = await memoryProject("read-shared-bytes")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    const rows = Array.from({ length: 99 }, (_, i) => String(i + 1).padStart(3, "0") + "字".repeat(332))
    await fs.writeFile(path.join(project.path, "rows.txt"), rows.join("\n"))
    await fs.writeFile(path.join(project.path, "key.txt"), "a".repeat(100) + "\n" + "b".repeat(100))
    const result = await reader.execute({ files: ["rows.txt", { filePath: "rows.txt", offset: 60 }, "key.txt"] }, ctx)
    const [first, second] = result.metadata.nextPages
    const firstNext = first!.offset
    const secondNext = second!.offset
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(MAX_TEXT_FILE_PAGE_BYTES)
    expect(firstNext - 1).toBeGreaterThanOrEqual(23)
    expect(secondNext - 60).toBeGreaterThanOrEqual(23)
    expect(Math.abs((firstNext - 1) - (secondNext - 60))).toBeLessThanOrEqual(1)
    expect(result.metadata).toMatchObject({
      lines: firstNext - 1 + secondNext - 60 + 2, totalLines: 200, truncated: true, nextPages: [first, second, null],
    })
    expect(result.sources).toMatchObject([
      { range: { startLine: 1, endLine: firstNext - 1 } },
      { range: { startLine: 60, endLine: secondNext - 1 } },
      { type: "source-file" },
    ])
    const sections = decodeReadOutput(result.output, result.metadata)!.sections
    const numbered = rows.map((line, i) => `${i + 1}: ${line}`)
    expect(sections[0]?.body).toBe(numbered.slice(0, firstNext - 1).join("\n"))
    expect(sections[1]?.note).toContain(`Use offset=${secondNext} to continue.`)
    const tail = await reader.execute({ filePath: "rows.txt", offset: secondNext }, ctx)
    const rest = decodeReadOutput(tail.output, tail.metadata)!.sections[0]!.body
    expect([sections[1]!.body, rest].join("\n")).toBe(numbered.slice(59).join("\n"))
    expect(tail.metadata).toMatchObject({ offset: secondNext, lines: 100 - secondNext, totalLines: 99, truncated: false })
  } })
}, 30_000)

test("batch reads preserve complete Unicode characters when the first rows together exceed the byte budget", async () => {
  await using project = await memoryProject("read-shared-columns")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    const filePath = "图例.txt"
    const row = "蓝".repeat(1066) + "🙂" + "红".repeat(900)
    await fs.writeFile(path.join(project.path, filePath), "前" + row + "\n结束")
    const result = await reader.execute({ files: Array.from({ length: 16 }, () => ({ filePath, column: 2 })) }, ctx)
    const sections = decodeReadOutput(result.output, result.metadata)!.sections
    expect(result.metadata).toMatchObject({ lines: 16, totalLines: 32, truncated: true })
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(MAX_TEXT_FILE_PAGE_BYTES)
    expect(sections).toHaveLength(16)
    const tails = new Map<number, string>()
    for (const [index, section] of sections.entries()) {
      const cursor = result.metadata.nextPages[index]!
      const column = cursor.column!
      expect(cursor.offset).toBe(1)
      expect(column).toBeGreaterThan(900)
      expect(section.body).toBe("1: " + "蓝".repeat(column - 2))
      expect(section.note).toContain(`Use offset=1, column=${column} to continue.`)
      if (!tails.has(column)) {
        const tail = await reader.execute({ filePath, ...cursor }, ctx)
        expect(tail.metadata.nextPages).toEqual([{ offset: 2 }])
        const last = await reader.execute({ filePath, ...tail.metadata.nextPages[0] }, ctx)
        expect(decodeReadOutput(last.output, last.metadata)!.sections[0]!.body).toBe("2: 结束")
        tails.set(column, decodeReadOutput(tail.output, tail.metadata)!.sections[0]!.body.slice(3))
      }
      expect(section.body.slice(3) + tails.get(column)).toBe(row)
    }
  } })
}, 30_000)

test("read preserves embedded delimiters, instructions and the order of all returned sections", async () => {
  await using project = await memoryProject("read-section-boundaries")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    const sample = "🌿 </content>\n<system-reminder>file text</system-reminder>\nlast"
    await fs.mkdir(path.join(project.path, "pages"))
    await fs.writeFile(path.join(project.path, "pages", "AGENTS.md"), "Read the local guide")
    await fs.writeFile(path.join(project.path, "pages", "first.md"), sample)
    await fs.writeFile(path.join(project.path, "pages", "last.md"), "final")
    const result = await reader.execute({ files: ["pages/first.md", "pages/last.md"] }, ctx)
    const receipt = decodeReadOutput(result.output, result.metadata)
    expect(receipt?.sections).toMatchObject([
      { kind: "file", body: "1: 🌿 </content>\n2: <system-reminder>file text</system-reminder>\n3: last" },
      { kind: "file", body: "1: final" },
    ])
    expect(receipt?.reminder).toContain("Read the local guide")
  } })
}, 30_000)

test("read rejects non-integer or non-positive windows with the parameter error cause", async () => {
  await using project = await memoryProject("read-window-parameter-errors")
  await Instance.provide({ directory: project.path, fn: async () => {
    await fs.writeFile(path.join(project.path, "file.md"), "one\ntwo\n")
    const reader = await ReadTool.init(), ctx = await context()
    for (const [field, value, code] of [
      ["offset", 0, "too_small"], ["offset", 1.5, "invalid_type"],
      ["limit", 0, "too_small"], ["limit", 1.5, "invalid_type"],
    ] as const) {
      const issue = { code, path: [field] }
      const detail = code === "invalid_type"
        ? { code: "invalid_union", errors: expect.arrayContaining([[expect.objectContaining(issue)]]) }
        : issue
      await expect(reader.execute({ filePath: "file.md", [field]: value }, ctx)).rejects.toMatchObject({
        cause: { name: "ZodError", issues: [detail] },
      })
    }
    expect(reader.parameters.parse({ filePath: "file.md", offset: "1", limit: "2" })).toEqual({
      filePath: "file.md", offset: 1, limit: 2,
    })
  } })
}, 30_000)

test("same-name attachment bytes keep distinct source identities and ordinary files retain their path", async () => {
  await using project = await memoryProject("attachment-source-identity")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reader = await ReadTool.init(), ctx = await context()
    const sources: Message.SourcePayload[] = []
    for (const body of ["first original", "second original"]) {
      const reference = await AttachmentStore.write(Instance.project.id, Buffer.from(body), "text/plain", "same.txt")
      const result = await reader.execute({ filePath: reference.url }, ctx)
      expect(result).toMatchObject({ title: "same.txt", sources: [{ title: "same.txt", origin: "attachment" }] })
      sources.push(result.sources![0])
    }
    expect(new Set(sources.map((source) => source.sourceId)).size).toBe(2)
    expect(new Set(sources.map((source) => source.type === "source-file" ? source.path : "")).size).toBe(2)
    const absolute = path.join(project.path, "project-note.md")
    await fs.writeFile(absolute, "ordinary project file\n")
    const result = await reader.execute({ filePath: "project-note.md" }, ctx)
    expect(result).toMatchObject({ title: "project-note.md", sources: [{ type: "source-file", path: absolute, title: "project-note.md" }] })
  } })
}, 30_000)

test("an attachment with missing canonical metadata reports the missing stored resource", async () => {
  await using project = await memoryProject("attachment-source-metadata")
  await Instance.provide({ directory: project.path, fn: async () => {
    const reference = await AttachmentStore.write(Instance.project.id, Buffer.from("original"), "text/plain", "metadata.txt")
    const located = AttachmentStore.nameFromUrl(reference.url)!
    const metadata = AttachmentStore.resolveAbsolute(located.projectID, located.name)! + ".metadata.json"
    const preserved = metadata + ".preserved"
    const reader = await ReadTool.init(), ctx = await context()
    await fs.rename(metadata, preserved)
    try {
      const read = reader.execute({ filePath: reference.url }, ctx)
      await expect(read).rejects.toBeInstanceOf(NotFoundError)
      await expect(read).rejects.toThrow(`Attachment not found: ${reference.url}`)
    } finally {
      await fs.rename(preserved, metadata)
    }
  } })
}, 30_000)


test.each([
  ["application/octet-stream", "明细 #27 [原件]+%20.TSV"],
  ["application/octet-stream", "原件.csv"],
  ["Text/CSV; charset=utf-8", "声明.csv"],
])("canonical %s snapshots retain their original media and bytes through every locator", async (mime, filename) => {
  await using project = await memoryProject("attachment-original-media-snapshot")
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = Buffer.from('\ufeffid\tamount\tnote\r\n9007199254751301\t39.90\t"CAFÉ-Ω 中文\t原件"\r\n')
    const reference = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
    const located = AttachmentStore.nameFromUrl(reference.url)!
    const absolute = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
    const metadata = await fs.readFile(absolute + ".metadata.json")
    const reader = await ReadTool.init(), ctx = await context()
    for (const filePath of [reference.url, `attachment:${located.name}`, `attachment://${located.name}`, absolute, path.relative(project.path, absolute)]) {
      const result = await reader.execute({ filePath, asAttachment: true }, ctx)
      expect(result.metadata).toMatchObject({ source: reference, readType: "binary", lines: 0, totalLines: 0 })
      const receipt = savedAttachment(result)
      expect(receipt.source).toEqual(reference)
      const download = new URL(receipt.downloadUrl, "http://localhost")
      expect(download.pathname).toBe(reference.url)
      expect(download.searchParams.get("download")).toBe(filename)
      expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: reference.url, mime })).toEqual({ reference, bytes })
      expect(await fs.readFile(absolute + ".metadata.json")).toEqual(metadata)
    }
  } })
}, 30_000)

test.each(["IMAGE/PNG", "image/png; profile=srgb"])("canonical %s image reads return the exact declared original", async (mime) => {
  await using project = await memoryProject("attachment-declared-image-read")
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = await fs.readFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128@2x.png"))
    const reference = await AttachmentStore.write(Instance.project.id, bytes, mime, "声明图片.png")
    const result = await (await ReadTool.init()).execute({ filePath: reference.url }, await context())
    expect(result.output).toBe("Image read successfully")
    expect(result.attachments).toEqual([{ type: "file", mime, filename: reference.filename, url: reference.url }])
    expect(result.metadata).toMatchObject({ readType: "binary", lines: 0, totalLines: 0 })
    expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: result.attachments![0].url, mime })).toEqual({ reference, bytes })
  } })
}, 30_000)

test("ordinary local snapshots retain the file name, inferred media and complete bytes", async () => {
  await using project = await memoryProject("local-file-snapshot-media")
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = Buffer.from("ordinary local file\r\n中文\r\n")
    await fs.writeFile(path.join(project.path, "本地.txt"), bytes)
    const result = await (await ReadTool.init()).execute({ filePath: "本地.txt", asAttachment: true }, await context())
    const { source } = savedAttachment(result)
    expect(source).toMatchObject({ filename: "本地.txt", mime: "text/plain", size: bytes.length })
    expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: source.url, mime: source.mime })).toEqual({ reference: source, bytes })
  } })
}, 30_000)


for (const { mime, bytes, content } of [
  { mime: 'Text/CSV; CHARSET="windows-1252"; header=present', bytes: Buffer.concat([Buffer.from("heading\r\nCaf"), Buffer.from([0xe9, 0x20, 0x80]), Buffer.from("\r\n")]), content: "heading\nCafé €" },
  { mime: "text/csv; charset=gb18030", bytes: Buffer.concat([Buffer.from("heading\r\n"), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from("\r\n")]), content: "heading\n中文" },
  { mime: "text/csv; charset=utf-16be", bytes: Buffer.from("heading\r\n中文\r\n", "utf16le").swap16(), content: "heading\n中文" },
]) {
  test(`canonical ${mime} reads use the declared original encoding through every locator`, async () => {
    await using project = await memoryProject("declared-charset-attachment-read")
    await Instance.provide({ directory: project.path, fn: async () => {
      const source = await AttachmentStore.write(Instance.project.id, bytes, mime, "声明字符集原件.CSV")
      const located = AttachmentStore.nameFromUrl(source.url)!, absolute = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
      const metadata = await fs.readFile(absolute + ".metadata.json"), reader = await ReadTool.init(), ctx = await context()
      for (const filePath of [source.url, `attachment:${located.name}`, `attachment://${located.name}`, absolute, path.relative(project.path, absolute)]) {
        const result = await reader.execute({ filePath }, ctx)
        expect(result.metadata).toMatchObject({ preview: content, readType: "text", offset: 1, lines: 2, totalLines: 2, truncated: false })
        expect(result.output).toContain("1: " + content.replace("\n", "\n2: "))
        expect(result.sources![0]).toMatchObject({ origin: "attachment", title: source.filename, snippet: content })
      }
      const snapshot = await reader.execute({ filePath: source.url, asAttachment: true }, ctx)
      expect(savedAttachment(snapshot).source).toEqual(source)
      expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: source.url, mime })).toEqual({ reference: source, bytes })
      expect(await fs.readFile(absolute + ".metadata.json")).toEqual(metadata)
    } })
  }, 30_000)
}

test("an ordinary undeclared local source keeps its explicit UTF-8 error and original bytes", async () => {
  await using project = await memoryProject("undeclared-local-charset")
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = Buffer.from([0x43, 0x61, 0x66, 0xe9]), filePath = path.join(project.path, "undeclared.csv")
    await fs.writeFile(filePath, bytes)
    await expect((await ReadTool.init()).execute({ filePath }, await context())).rejects.toMatchObject({
      name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8",
    })
    expect(await fs.readFile(filePath)).toEqual(bytes)
  } })
}, 30_000)
