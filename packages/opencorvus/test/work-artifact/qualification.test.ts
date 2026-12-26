import { prepareAcceptanceDelivery } from "../../src/work-artifact/packaged-acceptance"
import { afterAll, expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import sharp from "sharp"
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { Instance } from "../../src/project/instance"
import { Identifier } from "../../src/id/id"
import { Session } from "../../src/session"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { type OfficeRuntimeDependencies, inspectOfficePackage, secureWorkArtifactPrivateDirectory } from "../../src/work-artifact/office-runtime-base"
import { inspectPptxPackage } from "../../src/work-artifact/presentation"
import {
  WorkArtifactTargetPackageManifestSchema,
  verifyWorkArtifactTargetPackageManifest,
  writeWorkArtifactTargetPackageManifest,
} from "../../src/work-artifact/runtime/package-manifest"
import { WORK_ARTIFACT_RUNTIME_LOCK } from "../../script/work-artifact-runtime-lock"
import { acquirePinnedRuntimeDownload } from "../../script/build-runtime-binaries"
import { assertNativeArchiveClosure, assertNativeArchiveEntry } from "../../../../script/package-native-binary"
import { Process } from "../../src/util/process"
import { requireWorkArtifactValidationAuthority } from "../../src/work-artifact/validation-authority"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { createWorkArtifactTools } from "../../src/tool/work-artifact"
import { Tool } from "../../src/tool/tool"
import { WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE } from "../../src/prompt/fragments/interactive-artifact-guidance"

afterAll(async () => {
  await resetMemoryDatabase()
})

const execFileAsync = promisify(execFile)

async function minimalPresentationBytes(): Promise<Buffer> {
  const output = new Uint8ArrayWriter()
  const zip = new ZipWriter(output)
  await zip.add("[Content_Types].xml", new TextReader("<Types/>"))
  await zip.add("_rels/.rels", new TextReader("<Relationships/>"))
  await zip.add("ppt/presentation.xml", new TextReader('<p:presentation xmlns:p="urn:p"/>'))
  await zip.add("ppt/slides/slide1.xml", new TextReader('<p:sld xmlns:p="urn:p"/>'))
  await zip.close()
  return Buffer.from(await output.getData())
}

async function presentationWithPart(name: string, payload: string): Promise<Buffer> {
  const output = new Uint8ArrayWriter()
  const zip = new ZipWriter(output)
  await zip.add("[Content_Types].xml", new TextReader("<Types/>"))
  await zip.add("_rels/.rels", new TextReader("<Relationships/>"))
  await zip.add("ppt/presentation.xml", new TextReader('<p:presentation xmlns:p="urn:p"/>'))
  await zip.add("ppt/slides/slide1.xml", new TextReader('<p:sld xmlns:p="urn:p"/>'))
  await zip.add(name, new TextReader(payload))
  await zip.close()
  return Buffer.from(await output.getData())
}

test("canonical validation receipt authorizes a fresh delivery revalidation", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "root", title: "Work Artifact qualification" })
      const authority = {
        kind: "conversation" as const,
        sessionID: session.id,
        projectID: Instance.project.id,
        directory: project.path,
      }
      const operations: string[] = []
      const operationBudgets: Array<{ timeoutMs?: number; maxOutputBytes?: number }> = []
      const renderHtml = Buffer.from(`<!doctype html><html><head><style>
        .slide { position:relative; width:1280px; height:720px; background:white; }
        .title { position:absolute; left:80px; top:80px; font:48px sans-serif; }
      </style></head><body><div class="main"><div class="slide-container"><div class="slide-wrapper">
        <div class="slide"><div class="title">Qualified</div></div>
      </div></div></div></body></html>`)
      const dependencies: OfficeRuntimeDependencies = {
        async officeCliPath() {
          return process.execPath
        },
        async runtimeIdentity() {
          return {
            id: "officecli",
            label: "OfficeCLI qualification fixture",
            version: "1.0.143",
            lockRevision: "a".repeat(64),
            packageSha: "b".repeat(64),
          }
        },
        async runOfficeCli(input) {
          operations.push([input.args[0], path.basename(input.args[1]!), input.args[2]].join(" "))
          operationBudgets.push({ timeoutMs: input.timeoutMs, maxOutputBytes: input.maxOutputBytes })
          if (input.args[0] === "create") {
            await fs.writeFile(input.args[1]!, await minimalPresentationBytes(), { mode: 0o600 })
          }
          if (input.args[0] === "batch") {
            const commands = JSON.parse(
              await fs.readFile(input.args[input.args.indexOf("--input") + 1]!, "utf8"),
            ) as unknown[]
            return {
              code: 0,
              stdout: Buffer.from(
                JSON.stringify({
                  success: true,
                  data: {
                    results: commands.map((_, index) => ({ index, success: true })),
                    summary: {
                      total: commands.length,
                      executed: commands.length,
                      succeeded: commands.length,
                      failed: 0,
                      skipped: 0,
                    },
                  },
                }),
              ),
              stderr: Buffer.alloc(0),
            }
          }
          if (input.args[0] === "view" && input.args[2] === "html") {
            return { code: 0, stdout: renderHtml, stderr: Buffer.alloc(0) }
          }
          if (input.args[0] === "query") {
            return {
              code: 0,
              stdout: Buffer.from(JSON.stringify({ success: true, data: { matches: 0, results: [] } })),
              stderr: Buffer.alloc(0),
            }
          }
          if (input.args[0] === "get") {
            return {
              code: 0,
              stdout: Buffer.from(JSON.stringify({
                success: true,
                data: { matches: 1, results: [{ path: "/", type: "presentation", childCount: 1,
                  children: [{ path: "/slide[1]", type: "slide", childCount: 0, children: [] }] }] },
              })),
              stderr: Buffer.alloc(0),
            }
          }
          return {
            code: 0,
            stdout: Buffer.from(JSON.stringify({ success: true, data: { count: 0, issues: [] } })),
            stderr: Buffer.alloc(0),
          }
        },
      }
      // Left open on purpose: a completed assistant Message is immutable, so a
      // Tool request Part has to land while the Message is still in flight —
      // exactly the order a real turn produces. The Message is completed after
      // the Part is written, below.
      const assistant = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        parentID: "msg_work_artifact_qualification_user",
        role: "assistant",
        author: "orchestrator",
        time: { created: Date.now() },
        agent: "orchestrator",
        providerID: "test",
        modelID: "test",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        finish: "tool-calls",
      })
      if (assistant.role !== "assistant") throw new Error("Expected the qualification assistant")
      const tools = createWorkArtifactTools(dependencies)
      const context = {
        sessionID: session.id,
        messageID: assistant.id,
        callID: "call_work_artifact_qualification",
        agent: "orchestrator",
        abort: new AbortController().signal,
        messages: [],
        executionAuthority: authority,
        executionSurface: Tool.executionSurface(
          Object.values(tools).map((tool) => tool.id),
          [],
        ),
        extra: { projectID: Instance.project.id },
        metadata() {},
      } satisfies Tool.Context
      const authored = await tools.author.init().then((tool) =>
        tool.execute(
          {
            profile: "office.presentation@1",
            filename: "qualification.pptx",
            locale: "en-US",
            aspect_ratio: "16:9",
            slides: [{ title: "Qualified", background: "#FFFFFF", elements: [] }],
          },
          context,
        ),
      )
      const source = JSON.parse(authored.output).source as { url: string; sha: string }
      const selected = { profile: "office.presentation@1" as const, source_url: source.url, source_filename: "复核会原件.pptx" }
      const inspected = await tools.inspect
        .init()
        .then((tool) => tool.execute(selected, context))
      expect(JSON.parse(inspected.output).source).toMatchObject({ filename: "复核会原件.pptx", url: source.url })
      expect(JSON.parse(inspected.output).content).toEqual({
        success: true,
        data: { matches: 1, results: [{ path: "/", type: "presentation", childCount: 1,
          children: [{ path: "/slide[1]", type: "slide", childCount: 0, children: [] }] }] },
      })
      expect(JSON.parse(inspected.output).notes).toEqual([""])
      const validation = await tools.validate
        .init()
        .then((tool) => tool.execute(selected, context))
      expect(JSON.parse(validation.output).source).toMatchObject({ filename: "复核会原件.pptx", url: source.url })
      const validated = JSON.parse(validation.output) as {
        validation_receipt: { url: string; sha: string }
        validation_receipt_payload: Awaited<ReturnType<typeof requireWorkArtifactValidationAuthority>>["payload"]
        renders: Array<{ url: string; sha: string }>
      }
      const validatedRender = await AttachmentStore.read(
        Instance.project.id,
        AttachmentStore.nameFromUrl(validated.renders[0]!.url)!.name,
      )
      const validatedRenderMetadata = await sharp(validatedRender).metadata()
      const receiptBytes = await AttachmentStore.read(
        Instance.project.id,
        AttachmentStore.nameFromUrl(validated.validation_receipt.url)!.name,
      )
      expect(JSON.parse(receiptBytes.toString("utf8"))).toEqual(validated.validation_receipt_payload)
      const validationTime = Date.now()
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: assistant.id,
        type: "tool",
        callID: "call_work_artifact_validate_qualification",
        tool: "work_artifact_validate",
        state: {
          status: "completed",
          input: selected,
          output: validation.output,
          title: validation.title,
          metadata: { truncated: false },
          time: { start: validationTime, end: validationTime + 1 },
        },
      })
      expect(
        await requireWorkArtifactValidationAuthority({
          sessionID: session.id,
          receiptUrl: validated.validation_receipt.url,
          receiptSha: validated.validation_receipt.sha,
        }),
      ).toEqual({ payload: validated.validation_receipt_payload, sourceFilename: "复核会原件.pptx" })

      const receiptInput = {
        title: "Qualified presentation",
        source_url: source.url,
        validation_receipt_url: validated.validation_receipt.url,
        validation_receipt_sha: validated.validation_receipt.sha,
      }
      const { Database, sql } = await import("../../src/storage/db")
      const beforeDelivery = () =>
        Database.use((db) => db.all(sql`SELECT id FROM interactive_artifact WHERE message_id=${assistant.id}`))
      const original = beforeDelivery()
      for (const profile of ["office.document@1", "office.spreadsheet@1"] as const) {
        const timeout = new DOMException("Office delivery timed out", "TimeoutError")
        await expect((await tools.deliver.init()).execute({ ...receiptInput, profile }, {
          ...context, extra: { ...context.extra, toolPartID: Identifier.ascending("part") }, abort: AbortSignal.abort(timeout),
        })).rejects.toBe(timeout)
      }
      const { delivered, completion: publication } = await prepareAcceptanceDelivery(tools.deliver, {
        ...receiptInput, profile: "office.presentation@1",
        slides: [{ slide: 1, title: "Qualified", markdown: "Freshly revalidated." }],
      }, context)
      const deliveredOutput = JSON.parse(delivered.output)
      const reason = new Error("Delivery cancelled")
      await expect(
        Session.persistCompletedToolResult({ ...publication, signal: AbortSignal.abort(reason) }),
      ).rejects.toBe(reason)
      expect(beforeDelivery()).toEqual(original)
      await Session.persistCompletedToolResult(publication)
      await Session.persistCompletedToolResult(publication)
      expect(beforeDelivery()).toEqual([{ id: deliveredOutput.artifactID }])
      await Session.updateMessage({ ...assistant, time: { ...assistant.time, completed: Date.now() } })
      expect(deliveredOutput.source).toMatchObject({ url: source.url, filename: "复核会原件.pptx" })
      expect(delivered.attachments?.[0]).toMatchObject({ url: source.url, filename: "复核会原件.pptx" })
      expect(await AttachmentStore.readReference(Instance.project.id, path.basename(source.url)))
        .toMatchObject({ url: source.url, filename: "qualification.pptx" })
      expect({ next: deliveredOutput.next, display: delivered.display }).toEqual({
        next: WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
        display: [{ type: "interactive-artifact", artifactID: deliveredOutput.artifactID }],
      })
      expect({
        authoredSourceSha: source.sha,
        inspectedSourceSha: JSON.parse(inspected.output).source.sha,
        deliveredSourceSha: deliveredOutput.source.sha,
        renderCount: deliveredOutput.renders.length,
        attachmentCount: delivered.attachments?.length,
        interactiveArtifact: delivered.display?.[0]?.type,
        validatedRenderSize: [validatedRenderMetadata.width, validatedRenderMetadata.height],
        boundedOperations: operationBudgets.every(
          (budget) =>
            typeof budget.timeoutMs === "number" &&
            budget.timeoutMs > 0 &&
            budget.timeoutMs <= 120_000 &&
            typeof budget.maxOutputBytes === "number" &&
            budget.maxOutputBytes > 0 &&
            budget.maxOutputBytes <= 80 * 1024 * 1024,
        ),
        operations,
      }).toEqual({
        authoredSourceSha: source.sha,
        inspectedSourceSha: source.sha,
        deliveredSourceSha: source.sha,
        renderCount: 1,
        attachmentCount: 3,
        interactiveArtifact: "interactive-artifact",
        validatedRenderSize: [1280, 720],
        boundedOperations: true,
        operations: [
          "create qualification.pptx --type",
          "batch qualification.pptx --input",
          "get candidate.pptx /",
          "query candidate.pptx notes,tc",
          "validate qualification.pptx --json",
          "view qualification.pptx issues",
          "query qualification.pptx notes",
          "view qualification.pptx html",
          "validate qualification.pptx --json",
          "view qualification.pptx issues",
          "query qualification.pptx notes",
          "view qualification.pptx html",
        ],
      })
    },
  })
}, 60_000)

test("PPTX parser supervision maps its wall-clock budget to a bounded error", async () => {
  await expect(inspectPptxPackage(await minimalPresentationBytes(), { timeoutMs: 1 })).rejects.toThrow(
    "Work Artifact Office package inspection exceeded 1ms",
  )
})

test("DOCX inspection counts expanded bytes across compressed document parts", async () => {
  const output = new Uint8ArrayWriter()
  const zip = new ZipWriter(output)
  const parts = {
    "[Content_Types].xml": "<Types/>",
    "_rels/.rels": "<Relationships/>",
    "word/document.xml": `<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>${"正文".repeat(8192)}</w:t></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": '<w:styles xmlns:w="urn:w"/>',
  }
  for (const [name, text] of Object.entries(parts)) await zip.add(name, new TextReader(text), { level: 6 })
  await zip.close()
  const inspection = await inspectOfficePackage(Buffer.from(await output.getData()), "docx")
  expect(inspection).toEqual({
    unitCount: 1,
    entryCount: 4,
    uncompressedBytes: Object.values(parts).reduce((sum, text) => sum + Buffer.byteLength(text), 0),
  })
})

test("PPTX inspection accepts the pinned OfficeCLI chart part closure", async () => {
  const inspection = await inspectPptxPackage(
    await presentationWithPart(
      "ppt/slides/charts/chart1.xml",
      '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>',
    ),
  )
  expect(inspection).toEqual({ slideCount: 1, entryCount: 5, uncompressedBytes: expect.any(Number) })
})

const dynamicArrayMetadata =
  '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>'

async function dynamicArrayWorkbook(options: { metadata?: string; targetMode?: string } = {}): Promise<Buffer> {
  const output = new Uint8ArrayWriter()
  const zip = new ZipWriter(output)
  await zip.add(
    "[Content_Types].xml",
    new TextReader(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/metadata1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"/></Types>',
    ),
  )
  await zip.add("_rels/.rels", new TextReader("<Relationships/>"))
  await zip.add(
    "xl/workbook.xml",
    new TextReader('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'),
  )
  await zip.add(
    "xl/worksheets/sheet1.xml",
    new TextReader(
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="B2" cm="1"><f t="array" ref="B2">MIN(_xlfn._xlws.FILTER(A2:A3,ISNUMBER(A2:A3),0))</f><v>2.1</v></c></row></sheetData></worksheet>',
    ),
  )
  await zip.add(
    "xl/_rels/workbook.xml.rels",
    new TextReader(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="metadata" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata" Target="/xl/metadata1.xml"${options.targetMode ? ` TargetMode="${options.targetMode}"` : ""}/></Relationships>`,
    ),
  )
  await zip.add("xl/metadata1.xml", new TextReader(options.metadata ?? dynamicArrayMetadata))
  await zip.close()
  return Buffer.from(await output.getData())
}

for (const format of ["xlsx", "embedded"] as const) {
  const inspectWorkbook = async (bytes: Buffer) => {
    if (format === "xlsx") return inspectOfficePackage(bytes, "xlsx")
    const output = new Uint8ArrayWriter()
    const zip = new ZipWriter(output)
    await zip.add("[Content_Types].xml", new TextReader("<Types/>"))
    await zip.add("_rels/.rels", new TextReader("<Relationships/>"))
    await zip.add("ppt/presentation.xml", new TextReader('<p:presentation xmlns:p="urn:p"/>'))
    await zip.add("ppt/slides/slide1.xml", new TextReader('<p:sld xmlns:p="urn:p"/>'))
    await zip.add("ppt/embeddings/workbook1.xlsx", new Uint8ArrayReader(bytes))
    await zip.close()
    return inspectOfficePackage(Buffer.from(await output.getData()), "pptx")
  }

  test(`${format} inspection accepts native dynamic-array metadata`, async () => {
    expect(await inspectWorkbook(await dynamicArrayWorkbook())).toEqual({
      unitCount: 1,
      entryCount: format === "xlsx" ? 6 : 5,
      uncompressedBytes: expect.any(Number),
      ...(format === "xlsx" ? { storedFunctionCounts: { "_xlfn._xlws.FILTER": 1 } } : {}),
    })
  }, 90_000)

  test(`${format} dynamic-array inspection maps entity declarations and external relationships to explicit errors`, async () => {
    const entity = await dynamicArrayWorkbook({ metadata: `<!DOCTYPE metadata>${dynamicArrayMetadata}` })
    const entityError = await inspectWorkbook(entity).catch((error: unknown) => error)
    expect(entityError).toBeInstanceOf(Error)
    expect((entityError as Error).message).toContain("contains a document type or entity declaration: xl/metadata1.xml")
    const external = await dynamicArrayWorkbook({ targetMode: "External" })
    const externalError = await inspectWorkbook(external).catch((error: unknown) => error)
    expect(externalError).toBeInstanceOf(Error)
    expect((externalError as Error).message).toContain(
      "contains an external package relationship: xl/_rels/workbook.xml.rels",
    )
  }, 90_000)
}

test("PPTX inspection maps corrupt, macro, and external relationship inputs to explicit errors", async () => {
  await expect(inspectPptxPackage(Buffer.from("not-a-zip"))).rejects.toThrow()
  await expect(inspectPptxPackage(await presentationWithPart("ppt/vbaProject.bin", "macro"))).rejects.toThrow(
    "unsupported create-only OOXML part: ppt/vbaProject.bin",
  )
  await expect(
    inspectPptxPackage(
      await presentationWithPart(
        "ppt/slides/_rels/slide1.xml.rels",
        '<Relationship TargetMode="External" Target="https://example.invalid"/>',
      ),
    ),
  ).rejects.toThrow("Office package contains an external package relationship")
})

test("PPTX inspection bounds actual highly-compressed output instead of trusting directory sizes", async () => {
  const output = new Uint8ArrayWriter()
  const zip = new ZipWriter(output)
  await zip.add("[Content_Types].xml", new TextReader("<Types/>"))
  await zip.add("_rels/.rels", new TextReader("<Relationships/>"))
  await zip.add("ppt/presentation.xml", new TextReader('<p:presentation xmlns:p="urn:p"/>'))
  await zip.add("ppt/slides/slide1.xml", new TextReader(" ".repeat(8 * 1024 * 1024 + 1)))
  await zip.close()
  const forged = Buffer.from(await output.getData())
  for (let offset = 0; offset + 46 <= forged.length; offset++) {
    if (forged.readUInt32LE(offset) !== 0x02014b50) continue
    const nameLength = forged.readUInt16LE(offset + 28)
    const extraLength = forged.readUInt16LE(offset + 30)
    const commentLength = forged.readUInt16LE(offset + 32)
    const name = forged.subarray(offset + 46, offset + 46 + nameLength).toString("utf8")
    if (name === "ppt/slides/slide1.xml") {
      forged.writeUInt32LE(1, offset + 24)
      const localOffset = forged.readUInt32LE(offset + 42)
      if (forged.readUInt32LE(localOffset) === 0x04034b50) forged.writeUInt32LE(1, localOffset + 22)
    }
    offset += 45 + nameLength + extraLength + commentLength
  }
  await expect(inspectPptxPackage(forged)).rejects.toThrow(
    "Office package/ppt/slides/slide1.xml exceeds 8388608 actual bytes",
  )
}, 30_000)

test("PPTX inspection recursively rejects executable content in a chart workbook", async () => {
  const workbookOutput = new Uint8ArrayWriter()
  const workbook = new ZipWriter(workbookOutput)
  await workbook.add("[Content_Types].xml", new TextReader("<Types/>"))
  await workbook.add("_rels/.rels", new TextReader("<Relationships/>"))
  await workbook.add("xl/workbook.xml", new TextReader("<workbook/>"))
  await workbook.add("xl/vbaProject.bin", new TextReader("macro"))
  await workbook.close()
  const output = new Uint8ArrayWriter()
  const zip = new ZipWriter(output)
  await zip.add("[Content_Types].xml", new TextReader("<Types/>"))
  await zip.add("_rels/.rels", new TextReader("<Relationships/>"))
  await zip.add("ppt/presentation.xml", new TextReader('<p:presentation xmlns:p="urn:p"/>'))
  await zip.add("ppt/slides/slide1.xml", new TextReader('<p:sld xmlns:p="urn:p"/>'))
  await zip.add("ppt/embeddings/workbook1.xlsx", new Uint8ArrayReader(await workbookOutput.getData()))
  await zip.close()
  await expect(inspectPptxPackage(Buffer.from(await output.getData()))).rejects.toThrow(
    "embedded workbook contains an unsupported create-only OOXML part: xl/vbaProject.bin",
  )
}, 45_000)

test("concurrent runtime preparation publishes one verified download for every reader", async () => {
  await using cache = await memoryDirectory()
  const filename = "OfficeCLI-NOTICE"
  const cached = path.join(cache.path, filename)
  const notice = Buffer.from("Office runtime notice\r\n")
  const transfers: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      transfers.push(new URL(request.url).pathname)
      return new Response(notice)
    },
  })
  try {
    const input = {
      cacheDir: cache.path, filename, maxBytes: 1024, sha256: createHash("sha256").update(notice).digest("hex"),
      url: new URL(filename, server.url).href, fetcher: fetch,
    }
    const readers = await Promise.all(Array.from({ length: 4 }, async () => {
      const source = await acquirePinnedRuntimeDownload(input)
      return { source, bytes: await fs.readFile(source) }
    }))
    expect(readers).toEqual(Array.from({ length: 4 }, () => ({ source: cached, bytes: notice })))
    expect(transfers).toEqual(["/OfficeCLI-NOTICE"])
  } finally {
    await server.stop(true)
  }
})

test("a failed runtime refresh retains the previous file and releases the cache for a verified replacement", async () => {
  await using cache = await memoryDirectory()
  const filename = "runtime.bin"
  const cached = path.join(cache.path, filename)
  const previous = Buffer.from("previous revision")
  const replacement = Buffer.from("pinned revision")
  await fs.writeFile(cached, previous)
  let available = false
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => available ? new Response(replacement) : new Response(null, { status: 503 }),
  })
  try {
    const input = {
      cacheDir: cache.path, filename, maxBytes: 1024, sha256: createHash("sha256").update(replacement).digest("hex"),
      url: new URL(filename, server.url).href, fetcher: fetch,
    }
    await expect(acquirePinnedRuntimeDownload(input)).rejects.toThrow(`Failed to download ${input.url}: HTTP 503`)
    expect(await fs.readFile(cached)).toEqual(previous)
    available = true
    const result = await acquirePinnedRuntimeDownload(input)
    expect(await fs.readFile(result)).toEqual(replacement)
  } finally {
    await server.stop(true)
  }
})

const offlineFetch = Object.assign(async () => { throw new Error("Download source unavailable") }, { preconnect() {} })

test("pinned runtime cache returns the exact verified bytes with an offline download source", async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "work-artifact-cache-"))
  const bytes = Buffer.from("Immutable runtime fixture\r\n")
  const filename = "runtime.bin"
  try {
    await fs.writeFile(path.join(cacheDir, filename), bytes)
    const located = await acquirePinnedRuntimeDownload({
      cacheDir, filename, maxBytes: 1024, sha256: createHash("sha256").update(bytes).digest("hex"),
      url: "https://example.invalid/runtime.bin",
      fetcher: offlineFetch,
    })
    expect(located).toBe(path.join(cacheDir, filename))
    expect(await fs.readFile(located)).toEqual(bytes)
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true })
  }
})

test("pinned runtime cache retains the original read error and cached bytes", async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "work-artifact-cache-"))
  const bytes = Buffer.from("Pinned cached runtime bytes")
  const filename = "runtime.bin", cached = path.join(cacheDir, filename)
  const failure = Object.assign(new Error("Temporary cache read failure"), { code: "EBUSY" })
  const open = fs.open
  await fs.writeFile(cached, bytes)
  const reader = spyOn(fs, "open").mockImplementation((...args) =>
    String(args[0]) === cached ? Promise.reject(failure) : open(...args),
  )
  try {
    await expect(acquirePinnedRuntimeDownload({
      cacheDir, filename, maxBytes: 1024, sha256: createHash("sha256").update(bytes).digest("hex"),
      url: "https://example.invalid/runtime.bin",
      fetcher: offlineFetch,
    })).rejects.toBe(failure)
  } finally {
    reader.mockRestore()
  }
  try {
    expect(await fs.readFile(cached)).toEqual(bytes)
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true })
  }
})

test("pinned runtime download bounds a chunked body before buffering the overrun", async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "work-artifact-download-"))
  try {
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]))
          controller.enqueue(new Uint8Array([4, 5, 6]))
          controller.close()
        },
      }),
    )
    await expect(
      acquirePinnedRuntimeDownload({
        cacheDir,
        filename: "bounded.bin",
        maxBytes: 4,
        sha256: createHash("sha256").update(new Uint8Array([1, 2, 3, 4, 5, 6])).digest("hex"),
        url: "https://example.invalid/bounded.bin",
        fetcher: Object.assign(async () => response, { preconnect() {} }),
      }),
    ).rejects.toThrow("bounded.bin contains more than 4 bytes")
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true })
  }
})

test("canonical attachment reads reject same-size digest tampering before Work Artifact parsing", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const reference = await AttachmentStore.write(
        Instance.project.id,
        Buffer.from("AAAA"),
        "image/png",
        "integrity.png",
      )
      const located = AttachmentStore.nameFromUrl(reference.url)!
      const absolute = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
      await fs.writeFile(absolute, Buffer.from("BBBB"))
      await expect(
        AttachmentStore.requireReference({
          projectID: Instance.project.id,
          url: reference.url,
          mime: "image/png",
        }),
      ).rejects.toThrow("attachment blob digest does not match canonical metadata")
    },
  })
})

test("canonical attachment reads reject metadata-sized over-limit input before allocating its body", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const reference = await AttachmentStore.write(
        Instance.project.id,
        Buffer.from("12345"),
        "image/png",
        "bounded.png",
      )
      await expect(
        AttachmentStore.readVerifiedReference({
          projectID: Instance.project.id,
          url: reference.url,
          mime: "image/png",
          maxBytes: 4,
        }),
      ).rejects.toThrow("attachment blob exceeds 4 bytes")
    },
  })
})

test("target package manifest binds binary architecture, digests, and deterministic file kinds", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "work-artifact-package-"))
  try {
    const executable = path.join(root, "bin", "officecli.exe")
    const dataFiles = WORK_ARTIFACT_RUNTIME_LOCK.runtimes[0].source.data_assets.map((asset) => ({
      asset,
      filename: path.join(root, ...asset.package_path.split("/")),
    }))
    const lock = path.join(root, "licenses", "WORK-ARTIFACT-RUNTIMES-LOCK.json")
    await fs.mkdir(path.dirname(executable), { recursive: true })
    await fs.mkdir(path.dirname(dataFiles[0]!.filename), { recursive: true })
    const pe = Buffer.alloc(512)
    pe.write("MZ", 0, "ascii")
    pe.writeUInt32LE(0x80, 0x3c)
    pe.write("PE\0\0", 0x80, "ascii")
    pe.writeUInt16LE(0x8664, 0x84)
    await fs.writeFile(executable, pe)
    await Promise.all(dataFiles.map(({ asset, filename }) => fs.writeFile(filename, asset.source_file)))
    await fs.writeFile(lock, `${JSON.stringify(WORK_ARTIFACT_RUNTIME_LOCK, undefined, 2)}\n`)
    const manifest = await writeWorkArtifactTargetPackageManifest({
      root,
      target: { os: "win32", arch: "x64" },
      lock: WORK_ARTIFACT_RUNTIME_LOCK,
    })
    await expect(
      verifyWorkArtifactTargetPackageManifest({
        root,
        target: { os: "win32", arch: "x64" },
        lock: WORK_ARTIFACT_RUNTIME_LOCK,
      }),
    ).resolves.toEqual(manifest)
    expect(
      manifest.files.map((file) => ({ path: file.path, kind: file.kind, mode: file.mode, target: file.binary_target })),
    ).toEqual([
      { path: "bin/officecli.exe", kind: "executable", mode: null, target: { os: "win32", arch: "x64" } },
      { path: "licenses/OfficeCLI-LICENSE", kind: "data", mode: null, target: undefined },
      { path: "licenses/OfficeCLI-NOTICE", kind: "data", mode: null, target: undefined },
      { path: "licenses/OfficeCLI-THIRD-PARTY-NOTICES.txt", kind: "data", mode: null, target: undefined },
      { path: "licenses/WORK-ARTIFACT-RUNTIMES-LOCK.json", kind: "data", mode: null, target: undefined },
    ])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("container package smoke checks the unified Work Artifact lock and complete OfficeCLI notices", async () => {
  const dockerfile = await fs.readFile(path.resolve(import.meta.dir, "../../Dockerfile"), "utf8")
  for (const filename of [
    "WORK-ARTIFACT-RUNTIMES-LOCK.json",
    "OfficeCLI-LICENSE",
    "OfficeCLI-NOTICE",
    "OfficeCLI-THIRD-PARTY-NOTICES.txt",
  ])
    expect(dockerfile).toContain(`test -f /opt/opencorvus/licenses/${filename}`)
})

test("POSIX manifest and archive contracts preserve executable 0755 and data 0644", () => {
  const manifest = WorkArtifactTargetPackageManifestSchema.parse({
    schema_version: 1,
    phase: "final",
    target: { os: "linux", arch: "x64" },
    runtime_lock_revision: "a".repeat(64),
    files: [
      {
        path: "bin/officecli",
        kind: "executable",
        sha256: "b".repeat(64),
        size: 1,
        mode: "0755",
        binary_target: { os: "linux", arch: "x64" },
        signature: { status: "not_applicable", identity: null },
      },
      { path: "licenses/OfficeCLI-LICENSE", kind: "data", sha256: "c".repeat(64), size: 1, mode: "0644" },
    ],
  })
  expect(manifest.files.map((file) => file.mode)).toEqual(["0755", "0644"])
  const listing = [
    "-rwxr-xr-x user/group 1 2026-08-12 00:00 ./bin/officecli",
    "-rw-r--r-- user/group 1 2026-08-12 00:00 ./licenses/OfficeCLI-LICENSE",
    "-rw-r--r-- user/group 1 2026-08-12 00:00 ./work-artifact-target-package-manifest.json",
  ].join("\n")
  assertNativeArchiveEntry({
    archive: "fixture.tar.gz",
    listing,
    path: "bin/officecli",
    kind: "executable",
    platform: "linux",
  })
  assertNativeArchiveEntry({
    archive: "fixture.tar.gz",
    listing,
    path: "licenses/OfficeCLI-LICENSE",
    kind: "data",
    platform: "linux",
  })
  assertNativeArchiveEntry({
    archive: "fixture.tar.gz",
    listing,
    path: "work-artifact-target-package-manifest.json",
    kind: "data",
    platform: "linux",
  })
  assertNativeArchiveClosure({
    archive: "fixture.tar.gz",
    listing: `drwxr-xr-x user/group 0 2026-08-12 00:00 ./\n${listing}`,
    platform: "linux",
  })
})

test("Windows archive path validation maps reserved and normalized-collision names to explicit errors", () => {
  expect(() =>
    assertNativeArchiveClosure({
      archive: "windows-fixture.tar.gz",
      listing: "-rw-r--r-- user/group 1 2026-08-12 00:00 ./safe/NUL.txt",
      platform: "win32",
    }),
  ).toThrow("unsafe Windows entry path: safe/NUL.txt")
  expect(() =>
    assertNativeArchiveClosure({
      archive: "windows-fixture.tar.gz",
      listing: [
        "-rw-r--r-- user/group 1 2026-08-12 00:00 ./Résumé.txt",
        "-rw-r--r-- user/group 1 2026-08-12 00:00 ./Résumé.txt",
      ].join("\n"),
      platform: "win32",
    }),
  ).toThrow("normalized path collision")
})

test.skipIf(process.platform !== "win32")(
  "Windows Work Artifact directory grants a non-inherited private ACL to the current user",
  async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "work-artifact-acl-"))
    try {
      await secureWorkArtifactPrivateDirectory(root)
      const { stdout } = await execFileAsync("icacls.exe", [root], { windowsHide: true })
      expect({ privateGrant: stdout.includes("(OI)(CI)(F)"), inheritedGrant: stdout.includes("(I)") }).toEqual({
        privateGrant: true,
        inheritedGrant: false,
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  },
)

test("process runner enforces wall-clock and combined output limits independently of activity", async () => {
  // The production wall clock includes executable startup. Verify the child became
  // ready and continued writing before accepting a deadline failure.
  let activity = ""
  const timeoutMs = 5_000
  await expect(
    Process.runHost([process.execPath, "-e", "process.stdout.write('ready:'); setInterval(() => process.stdout.write('.'), 25)"], {
      timeoutMs,
      onStdout: chunk => { activity += Buffer.from(chunk).toString() },
      maxOutputBytes: 1024,
    }),
  ).rejects.toThrow(`Process timed out after ${timeoutMs}ms`)
  expect(activity).toMatch(/^ready:\.{2,}$/)
  await expect(
    Process.runHost([process.execPath, "-e", "process.stdout.write('x'.repeat(4096))"], {
      timeoutMs: 10_000,
      maxOutputBytes: 1024,
    }),
  ).rejects.toThrow("Process output exceeded 1024 bytes")
})
