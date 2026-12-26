import { PresentationElement } from "../../src/work-artifact/presentation.schema"
import { prepareAcceptanceDelivery } from "../../src/work-artifact/packaged-acceptance"
import { afterAll, expect, test } from "bun:test"
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "../../src/id/id"
import { findInteractiveArtifact } from "../../src/interactive-artifact/persist"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { toolFailureCauseFromUnknown } from "../../src/session/tool-failure-cause"
import { Tool } from "../../src/tool/tool"
import { createWorkArtifactTools } from "../../src/tool/work-artifact"
import { Process } from "../../src/util/process"
import { AttachmentStore } from "../../src/storage/attachment-store"
import sharp from "sharp"
import { type OfficeRuntimeDependencies, OFFICECLI_INACTIVITY_TIMEOUT_MS, requireOperationBudget, prepareWorkArtifactRuntimeEnvironment } from "../../src/work-artifact/office-runtime-base"
import { WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST, WorkArtifactTargetPackageManifestSchema, verifyWorkArtifactTargetPackageManifest } from "../../src/work-artifact/runtime/package-manifest"
import { officeCliRuntime, parseWorkArtifactRuntimeLock, WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH } from "../../src/work-artifact/runtime/runtime-lock"
import { requireWorkArtifactValidationAuthority } from "../../src/work-artifact/validation-authority"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

const packageRoot = process.env.OPENCORVUS_WORK_ARTIFACT_PACKAGE_ROOT
const packagedTest = packageRoot ? test : test.skip

afterAll(async () => {
  await resetMemoryDatabase()
})

const lifecycleBudgetMs = 170_000

packagedTest("packaged Work Artifact runtime completes the production typed Tool lifecycle", async () => {
  const deadline = performance.now() + lifecycleBudgetMs
  const root = path.resolve(packageRoot!)
  const manifest = WorkArtifactTargetPackageManifestSchema.parse(
    JSON.parse(await fs.readFile(path.join(root, WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST), "utf8")),
  )
  const lock = parseWorkArtifactRuntimeLock(
    JSON.parse(await fs.readFile(path.join(root, ...WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH.split("/")), "utf8")),
  )
  await verifyWorkArtifactTargetPackageManifest({ root, target: manifest.target, lock })
  const runtime = officeCliRuntime(lock)
  const executableEntry = manifest.files.find((file) => file.kind === "executable")!
  const executable = path.join(root, ...executableEntry.path.split("/"))
  const dependencies: OfficeRuntimeDependencies = {
    async officeCliPath() {
      return executable
    },
    async runtimeIdentity() {
      return {
        id: "officecli",
        label: `OfficeCLI v${runtime.version}`,
        version: runtime.version,
        lockRevision: manifest.runtime_lock_revision,
        packageSha: executableEntry.sha256,
      }
    },
    async runOfficeCli(input) {
      const phase = [input.args[0], input.args.find(value => value.startsWith("/slide["))].filter(Boolean).join(" ")
      const env = { ...(await prepareWorkArtifactRuntimeEnvironment(input.cwd)), ...runtime.execution_policy.environment }
      try {
        const remaining = requireOperationBudget(deadline, lifecycleBudgetMs, input.abort)
        return await Process.runHost([executable, ...input.args], {
          cwd: input.cwd,
          abort: input.abort,
          env,
          inactivityTimeoutMs: OFFICECLI_INACTIVITY_TIMEOUT_MS,
          inactivityTimeoutMessage: `OfficeCLI was inactive for ${OFFICECLI_INACTIVITY_TIMEOUT_MS}ms`,
          timeoutMs: input.timeoutMs === undefined ? remaining : Math.min(input.timeoutMs, remaining),
          maxOutputBytes: input.maxOutputBytes,
        })
      } catch (cause) {
        const remaining = Math.max(0, Math.floor(deadline - performance.now()))
        throw new Error(`Packaged OfficeCLI phase ${phase} failed with ${remaining}ms left`, { cause })
      }
    },
  }
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "root", title: "Packaged Work Artifact lifecycle" })
      const authority = {
        kind: "conversation" as const,
        sessionID: session.id,
        projectID: Instance.project.id,
        directory: project.path,
      }
      // Mirrors src/work-artifact/packaged-acceptance.ts: the assistant stays in flight until its
      // Tool Parts are written, because a completed assistant may not receive a new Tool request.
      const assistant = {
        id: Identifier.ascending("message"), sessionID: session.id, parentID: "msg_packaged_work_artifact_user",
        role: "assistant" as const, author: "orchestrator", time: { created: Date.now() },
        agent: "orchestrator", providerID: "qualification", modelID: "qualification",
        path: { cwd: project.path, root: project.path }, cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      }
      await Session.updateMessage(assistant)
      const tools = createWorkArtifactTools(dependencies)
      const context: Tool.Context = {
        sessionID: session.id, messageID: assistant.id, callID: "call_packaged_work_artifact", agent: "orchestrator",
        abort: new AbortController().signal, messages: [], executionAuthority: authority,
        executionSurface: Tool.executionSurface(Object.values(tools).map((tool) => tool.id), []),
        extra: { projectID: Instance.project.id }, metadata() {},
      }
      const picture = await AttachmentStore.write(
        Instance.project.id,
        await sharp({ create: { width: 32, height: 32, channels: 4, background: "#2563EB" } }).png().toBuffer(),
        "image/png",
        "qualification-picture.png",
      )
      const expectedNotes = [
        "第1页讲解｜中文与 Latin。\n\n保留制表符\t与字面 \\n，特殊字符 < > &。\n最后一行。",
        "",
        "第3页讲解：保留退款 −4.85 与零金额 0.00。\n历史回执不等于当前输入通过。",
      ]
      const authored = await tools.author.init().then((tool) => tool.execute({
        profile: "office.presentation@1", filename: "演示资格验证.pptx", locale: "en-US", aspect_ratio: "16:9",
        slides: [{
          title: "Packaged qualification",
          background: "#FFFFFF",
          notes: "第1页讲解｜中文与 Latin。\r\n\r\n保留制表符\t与字面 \\n，特殊字符 < > &。\r最后一行。",
          elements: [{
            kind: "chart", x: 2, y: 2, width: 29, height: 14, chart_type: "column",
            title: "Qualified values", categories: ["A", "B"],
            series: [{ name: "Value", values: [28.25, 7.35] }], colors: ["#2563EB"],
            legend: "bottom", data_labels: "value", data_label_position: "insideEnd", data_label_number_format: "0.00",
            data_label_font_size_pt: 18, axis_font_size_pt: 16,
          }, {
            kind: "picture", x: 31.867, y: 0.5, width: 2, height: 2,
            source_url: picture.url, alt: "Qualification blue square",
          }, PresentationElement.parse({
            kind: "text", x: 2, y: 0.05, width: 26, height: 1.9,
            text: "中文标题与 Latin caption", font_size: 32, font: "Microsoft YaHei", color: "#142D4E",
          }), PresentationElement.parse({
            kind: "shape", x: 2, y: 16.3, width: 29, height: 2.25, geometry: "rect",
            fill: "none", text: "两行记录保留负数 −4.85\nSecond line keeps zero 0.00", font_size: 18,
          })],
        }, {
          title: "Plain notes page", background: "#FFFFFF", notes: "",
          elements: [PresentationElement.parse({ kind: "text", x: 2, y: 2, width: 26, height: 2.1,
            text: "A slide with an empty speaker-notes value.", font_size: 24, color: "#142D4E", font: "Microsoft YaHei" }),
            { kind: "table", x: 2, y: 5, width: 28, height: 6, font_size: 18,
              columns: ["站点", "调整额", "说明"], rows: [["青浦", "−4.85", ""], ["建德", "0.00", "已复核"]] }],
        }, {
          title: "Chinese notes page", background: "#FFFFFF", notes: expectedNotes[2],
          elements: [PresentationElement.parse({ kind: "text", x: 2, y: 2, width: 26, height: 2.1,
            paragraphs: [{ runs: [{ text: "中文讲解与 " }, { text: "source", bold: true }, { text: " identity" }] }],
            font_size: 24, color: "#142D4E", font: "Microsoft YaHei" })],
        }],
      }, context))
      const source = JSON.parse(authored.output).source as { url: string; sha: string; filename: string }
      const sourcePath = AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(source.url))!
      const zip = new ZipReader(new Uint8ArrayReader(Uint8Array.from(await fs.readFile(sourcePath))))
      try {
        const entries = await zip.getEntries()
        const slide = await entries.find((entry) => entry.filename === "ppt/slides/slide1.xml")!.getData!(new TextWriter())
        const pictureXml = slide.match(/<p:pic>[\s\S]*?<\/p:pic>/)![0]
        const x = Number(pictureXml.match(/<a:off\b[^>]*\bx="(\d+)"/)![1])
        const width = Number(pictureXml.match(/<a:ext\b[^>]*\bcx="(\d+)"/)![1])
        expect({ width, rightEdge: x + width }).toEqual({ width: 720_000, rightEdge: 12_192_000 })
      } finally {
        await zip.close()
      }
      const chart = await dependencies.runOfficeCli({
        executionAuthority: authority, args: ["get", sourcePath, "/slide[1]/chart[1]", "--json"],
        cwd: project.path, abort: context.abort, timeoutMs: OFFICECLI_INACTIVITY_TIMEOUT_MS, maxOutputBytes: 1024 * 1024,
      })
      expect(chart.code).toBe(0)
      expect(JSON.parse(chart.stdout.toString()).data.results[0].format).toMatchObject({
        "dataLabels": "value", "labelPos": "inEnd", "dataLabels.numFmt": "0.00", "series1": "Value:28.25,7.35",
        "labelFont.size": "18pt", "axisFont": "16",
      })
      const textGeometry: { code: number; text: string; format: Record<string, string> }[] = []
      for (const index of [1, 2]) {
        const result = await dependencies.runOfficeCli({
          executionAuthority: authority, args: ["get", sourcePath, `/slide[1]/shape[${index}]`, "--json"],
          cwd: project.path, abort: context.abort, timeoutMs: OFFICECLI_INACTIVITY_TIMEOUT_MS, maxOutputBytes: 1024 * 1024,
        })
        const shape = JSON.parse(result.stdout.toString()).data.results[0]
        textGeometry.push({ code: result.code, text: shape.text, format: shape.format })
      }
      expect(textGeometry).toMatchObject([
        { code: 0, text: "中文标题与 Latin caption", format: { size: "32pt", width: "26cm", height: "1.9cm" } },
        { code: 0, text: "两行记录保留负数 −4.85\nSecond line keeps zero 0.00", format: { size: "18pt", width: "29cm", height: "2.25cm" } },
      ])
      const originalSource = await fs.readFile(sourcePath)
      const inspected = await tools.inspect.init().then((tool) => tool.execute({ profile: "office.presentation@1", source_url: source.url }, context))
      const inspection = JSON.parse(
        inspected.metadata.truncated ? await fs.readFile(String(inspected.metadata.outputPath), "utf8") : inspected.output,
      )
      expect(inspection.inspection.slideCount).toBe(3)
      expect(inspection.content).toMatchObject({
        success: true,
        data: { matches: 1, results: [{ path: "/", type: "presentation", childCount: 3,
          format: { slideWidth: "960pt", slideHeight: "540pt" },
          children: [
            { path: "/slide[1]", type: "slide", childCount: 4 },
            { path: "/slide[2]", type: "slide", childCount: 2 },
            { path: "/slide[3]", type: "slide", childCount: 1 },
          ] }] },
      })
      expect(inspection.notes).toEqual(expectedNotes)
      expect(inspection.content.data.results[0].children[2].children[0].text).toBe("中文讲解与 source identity")
      const table = inspection.content.data.results[0].children[1].children.find(
        (node: { type: string }) => node.type === "table",
      )
      expect(table.children.map((row: { children: { text: string }[] }) => row.children.map(cell => cell.text))).toEqual([
        ["站点", "调整额", "说明"], ["青浦", "−4.85", ""], ["建德", "0.00", "已复核"],
      ])
      expect(table.children[1].children[1]).toMatchObject({
        type: "tc", path: `${table.path}/tr[2]/tc[2]`, text: "−4.85",
      })
      const nativeNotes: { code: number; text: string; lang: string }[] = []
      for (const slide of [1, 3]) {
        const result = await dependencies.runOfficeCli({
          executionAuthority: authority, args: ["get", sourcePath, "/slide[" + slide + "]/notes", "--json"],
          cwd: project.path, abort: context.abort, timeoutMs: OFFICECLI_INACTIVITY_TIMEOUT_MS, maxOutputBytes: 1024 * 1024,
        })
        const note = JSON.parse(result.stdout.toString()).data.results[0]
        nativeNotes.push({ code: result.code, text: note.text, lang: note.format.lang })
      }
      expect(nativeNotes).toEqual([
        { code: 0, text: expectedNotes[0], lang: "en-US" },
        { code: 0, text: expectedNotes[2], lang: "en-US" },
      ])
      const elements = inspection.content.data.results[0].children[0].children as Array<{
        path: string; type: string; text: string; format: Record<string, unknown>
      }>
      expect(elements.filter((element) => element.type === "shape").map((element) => ({
        path: element.path, text: element.text,
        size: element.format.size, width: element.format.width, height: element.format.height,
      }))).toEqual([
        { path: expect.stringMatching(/^\/slide\[1\]\/shape\[@id=\d+\]$/), text: "中文标题与 Latin caption",
          size: "32pt", width: "26cm", height: "1.9cm" },
        { path: expect.stringMatching(/^\/slide\[1\]\/shape\[@id=\d+\]$/),
          text: "两行记录保留负数 −4.85\nSecond line keeps zero 0.00", size: "18pt", width: "29cm", height: "2.25cm" },
      ])
      expect(await fs.readFile(sourcePath)).toEqual(originalSource)
      const validated = await tools.validate.init().then((tool) => tool.execute({ profile: "office.presentation@1", source_url: source.url }, context))
      const validation = JSON.parse(validated.output)
      expect(validation.notes).toEqual(expectedNotes)
      let unpublishedReceiptError: unknown
      try {
        await requireWorkArtifactValidationAuthority({
          sessionID: session.id,
          receiptUrl: validation.validation_receipt.url,
          receiptSha: validation.validation_receipt.sha,
        })
      } catch (error) {
        unpublishedReceiptError = error
      }
      expect(
        toolFailureCauseFromUnknown({
          error: unpublishedReceiptError,
          originSite: "qualification.work-artifact.receipt-source",
          classification: "tool-execution",
        }),
      ).toMatchObject({
        kind: "tool-execution",
        name: "WorkArtifactReceiptSourceError",
        data: {
          canonical_error_metadata: {
            receiptUrl: validation.validation_receipt.url,
            receiptSha: validation.validation_receipt.sha,
          },
        },
      })
      const now = Date.now()
      await Session.updatePart({
        id: Identifier.ascending("part"), sessionID: session.id, messageID: assistant.id, type: "tool",
        callID: "call_packaged_work_artifact_validate", tool: "work_artifact_validate",
        state: { status: "completed", input: { profile: "office.presentation@1", source_url: source.url }, output: validated.output,
          title: validated.title, metadata: { truncated: false }, time: { start: now, end: now + 1 } },
      })
      const { delivered, completion } = await prepareAcceptanceDelivery(tools.deliver, {
        profile: "office.presentation@1", title: "Packaged qualification", source_url: source.url,
        validation_receipt_url: validation.validation_receipt.url,
        validation_receipt_sha: validation.validation_receipt.sha,
        slides: [
          { slide: 1, title: "Packaged qualification", markdown: "Real packaged runtime evidence." },
          { slide: 2, title: "Plain notes page", markdown: "An empty speaker-notes value." },
          { slide: 3, title: "Chinese notes page", markdown: "Actual native speaker notes." },
        ],
      }, context)
      await Session.persistCompletedToolResult(completion)
      await Session.updateMessage({ ...assistant, time: { ...assistant.time, completed: Date.now() }, finish: "tool-calls" })
      expect({ authored: source.filename, delivered: JSON.parse(delivered.output).source.filename }).toEqual({
        authored: "演示资格验证.pptx", delivered: "演示资格验证.pptx",
      })
      expect(
        findInteractiveArtifact({
          sessionID: session.id,
          artifactID: JSON.parse(delivered.output).artifactID,
          projectID: Instance.project.id,
        })?.payload,
      ).toMatchObject({
        renderer: "presentation@1",
        slides: [
          { title: "Packaged qualification", imageAlt: "Packaged qualification", notes: expectedNotes[0] },
          { title: "Plain notes page", imageAlt: "Plain notes page", notes: "" },
          { title: "Chinese notes page", imageAlt: "Chinese notes page", notes: expectedNotes[2] },
        ],
      })
      expect({
        sourceSha: source.sha,
        inspectedSha: inspection.source.sha,
        deliveredSha: JSON.parse(delivered.output).source.sha,
        receiptDigest: createHash("sha256").update(JSON.stringify(validation.validation_receipt_payload)).digest("hex"),
        attachments: delivered.attachments?.length,
        display: delivered.display?.[0]?.type,
      }).toEqual({
        sourceSha: source.sha, inspectedSha: source.sha, deliveredSha: source.sha,
        receiptDigest: validation.validation_receipt.sha, attachments: 5, display: "interactive-artifact",
      })
    },
  })
}, lifecycleBudgetMs + 10_000)
