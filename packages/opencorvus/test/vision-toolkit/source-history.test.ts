import { afterEach, expect, test } from "bun:test"
import { decodeReadOutput } from "@opencorvus-ai/transport-protocol"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { ConversationHistory } from "@/memory/conversation-history"
import { Instance } from "@/project/instance"
import { requireRuntimePackage } from "@/runtime/package-require"
import { Session } from "@/session"
import { projectInspection } from "@/session/attachment-index"
import { SessionCompaction } from "@/session/compaction"
import { SessionEventLog } from "@/session/event-log"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { rawToolResultOutput, SESSION_TOOL_NOTICE, visibleToolResult } from "@/session/tool-result-normalization"
import { AttachmentStore } from "@/storage/attachment-store"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("a copied visual workflow can reuse uploaded paths from a read, comparison and script", async () => {
  await using source = await memoryProject("uploaded-reference")
  await using target = await memoryProject("recovered-reference")
  const model = { providerID: "local-vision-history", modelID: "session-prompt-owner-model" }
  const calls: ({ id: string; name: string; arguments: Record<string, unknown> } | undefined)[] = [undefined]
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  const icons = path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons")
  const images = await Promise.all(["128x128.png", "64x64.png"].map(name => fs.readFile(path.join(icons, name))))
  try {
    await configurePermissionProject(source.path, model, provider.apiURL)
    const archive = await Instance.provide({ directory: source.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      await fs.writeFile(path.join(source.path, "notes.txt"), "Compare both versions")
      const session = await Session.create({ kind: "assistant", title: "Compare revisions" })
      const port = SessionHarnessDriver.open(session.id)
      const refs = await Promise.all(images.map(bytes => AttachmentStore.write(Instance.project.id, bytes, "image/png", "icon.png")))
      await port.submit({
        type: "user_turn", agent: "coding", model, wait: true, byteMaterializationProjectID: Instance.project.id,
        parts: [
          { type: "text", text: "Keep both versions." },
          ...refs.map(({ url, mime, filename }) => ({ type: "file" as const, presentation: "attachment-index" as const, url, mime, filename })),
        ],
      })
      const uploaded = await Session.messages({ sessionID: session.id })
      const paths = uploaded.flatMap(m => m.parts).filter(p => p.type === "file").map(p => `attachment:${p.id}/file/0`)
      expect(paths).toHaveLength(2)
      const [filePath, comparePath] = paths
      calls.push(
        { id: "find", name: "capability_search", arguments: { queries: ["vision_inspect"] } },
        { id: "compare", name: "vision_inspect", arguments: { action: "diff", filePath, comparePath } },
        { id: "batch", name: "read", arguments: { files: [
          "notes.txt", { filePath, imageRegion: { x: 8, y: 4, width: 24, height: 18 } }, comparePath,
        ] } },
        { id: "script", name: "run_script", arguments: {
          code: `await tools.read({ files: ["notes.txt", ${JSON.stringify(filePath)}] }); return (await tools.vision_inspect({ action: "inspect", filePath: ${JSON.stringify(comparePath)} })).metadata.width`,
        } },
        { id: "single", name: "read", arguments: { filePath } },
        { id: "saved", name: "read", arguments: { filePath: comparePath, asAttachment: true } },
      )
      await port.submit({ type: "user_turn", agent: "coding", model, text: "Compare the uploaded icons", wait: true })
      return SessionEventLog.exportJsonl(session.id)
    } })
    await Instance.provide({ directory: target.path, fn: async () => {
      const imported = await Session.create({ kind: "assistant", title: "Import revisions" })
      await SessionEventLog.importJsonl(imported.id, archive)
      const fork = await Session.fork({ sessionID: imported.id })
      const history = await Session.messages({ sessionID: fork.id })
      const parts = history.flatMap(m => m.parts).filter(p => p.type === "tool")
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript(history)
      const result = transcript.render({ system: [], promptText: "Continue", maxTokens: 50000 })
      const text = result.messages.flatMap(m => typeof m.content === "string" ? [m.content] :
        m.content.flatMap(p => p.type === "text" ? [p.text] : [])).join("\n")
      const projectID = Instance.project.id
      for (const call of ["compare", "batch", "script"]) {
        const part = parts.find(p => p.callID === call)!
        expect(part.state.status).toBe("completed")
        const section = text.split(`call_id="${call}"`)[1]!.split("</tool>")[0]!
        const { state } = JSON.parse(section.split("<metadata>")[1]!.split("</metadata>")[0]!)
        const output = section.split("<output>")[1]!.split("</output>")[0]!
          .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")
        const paths: string[] = call === "batch"
          ? decodeReadOutput(output, state)!.sections.slice(1).map(s => s.path)
          : state.snapshots.map((row: { filePath: string }) => row.filePath)
        expect(paths).toEqual((call === "compare" ? [0, 1] : [1, 2]).map(i => `attachment:${part.id}/original/${i}`))
        for (const [i, locator] of paths.entries()) {
          const ref = ConversationHistory.resolveAttachmentLocator(locator, projectID)
          expect(ref.filename).toBe("icon.png")
          expect((await AttachmentStore.readVerifiedReference({ projectID, url: ref.url })).bytes).toEqual(images[i]!)
        }
      }
      const script = parts.find(p => p.callID === "script")!
      const throughScript = history.slice(0, history.findIndex(message => message.info.id === script.messageID) + 1)
      expect(SessionCompaction.extractDeterministicExecutionLedger({ sessionID: fork.id, selectedHead: throughScript }).filesRead)
        .toEqual([{ path: "notes.txt", reads: 2 }, ...[1, 2].map(i => ({ path: `attachment:${script.id}/original/${i}`, reads: 3 }))])
      const single = parts.find(p => p.callID === "single")!
      const saved = parts.find(p => p.callID === "saved")!
      const ledger = SessionCompaction.extractDeterministicExecutionLedger({ sessionID: fork.id, selectedHead: history })
      expect(ledger.filesRead).toEqual([
        { path: "notes.txt", reads: 2 },
        { path: `attachment:${single.id}/result/0`, reads: 4 },
        { path: `attachment:${saved.id}/original/0`, reads: 4 },
      ])
      for (const [i, row] of ledger.filesRead.slice(1).entries()) {
        const ref = ConversationHistory.resolveAttachmentLocator(row.path, projectID)
        expect((await AttachmentStore.readVerifiedReference({ projectID, url: ref.url })).bytes).toEqual(images[i]!)
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test("a compact visual handoff retains both sets of sample coordinates and rereadable originals under deep paths", async () => {
  await using project = await memoryProject("inspection-transcript")
  const directory = project.path
  const model = { providerID: "local-vision-history", modelID: "session-prompt-owner-model" }
  const folder = Array.from({ length: 10 }, (_, i) => `workspace-${i}/resources/design/collections/localized/brand-assets`).join("/")
  const filePath = folder + "/reference/chart.png", comparePath = folder + "/implementation/chart.png"
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: [
    { id: "find", name: "capability_search", arguments: { queries: ["vision_inspect"] } },
    { id: "compare", name: "vision_inspect", arguments: { action: "diff", filePath, comparePath } },
  ] })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const width = 480, height = 680
    const encode = (data: Buffer) => sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer()
    const data = Buffer.alloc(width * height * 4, 255)
    const original = await encode(data)
    for (let y = 15; y < 640; y += 40) {
      for (let row = y; row < y + 4; row++) {
        const start = 4 * (width * row + 100)
        data.fill(Buffer.from([30, 27, 101, 255]), start, start + 4 * 9)
        data.fill(Buffer.from([254, 255, 255, 255]), start + 4 * 240, start + 4 * 251)
      }
    }
    const implementation = await encode(data)
    for (const [name, bytes] of [[filePath, original], [comparePath, implementation]] as const) {
      await fs.mkdir(path.dirname(path.join(directory, name)), { recursive: true })
      await fs.writeFile(path.join(directory, name), bytes)
    }
    await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const session = await Session.create({ kind: "assistant", title: "Preserve the palette corrections" })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text: "Compare the two charts", agent: "coding", model, wait: true })
      await fs.writeFile(path.join(directory, filePath), implementation)
      const history = await Session.messages({ sessionID: session.id })
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript(history)
      const render = (expandFields: boolean) => {
        const request = transcript.render({ system: [], promptText: "Continue", maxTokens: 40000, expandFields })
        const text = request.messages.map(m => typeof m.content === "string" ? m.content :
          m.content.map(p => p.type === "text" ? p.text : "").join("")).join("")
        const section = text.split('call_id="compare"')[1]!.split("</tool>")[0]!
        return {
          report: JSON.parse(section.split("<metadata>")[1]!.split("</metadata>")[0]!).state,
          output: JSON.parse(section.split("<output>")[1]!.split("</output>")[0]!),
        }
      }
      const compact = render(false), full = render(true)
      expect(compact.report).toMatchObject({
        mismatchedPixels: 576, diffRegionCount: 16, remainingDiffRegions: { count: 4 },
        exactChanges: { changedPixels: 1280, unmarkedPixels: 704, remainingUnmarkedRegions: { count: 4 } },
      })
      expect(compact.report.diffRegions[11].sample).toEqual({
        x: 100, y: 455, width: 9, height: 4, referenceRGBA: "#FFFFFFFF", candidateRGBA: "#1E1B65FF",
      })
      expect(compact.report.exactChanges.unmarkedRegions[11].sample).toEqual({
        x: 340, y: 455, width: 11, height: 4, referenceRGBA: "#FFFFFFFF", candidateRGBA: "#FEFFFFFF",
      })
      expect(compact.report.diffRegions).toHaveLength(12)
      expect(compact.report.exactChanges.unmarkedRegions).toHaveLength(12)
      expect(compact.report.diffRegions).toEqual(full.report.diffRegions)
      expect(compact.report.exactChanges).toEqual(full.report.exactChanges)
      expect(compact.output.kind).toBe("compaction_large_text")
      expect(full.output).toMatchObject({ kind: "compaction_repeated_tool_field", location: "metadata.state" })
      expect(full.report.snapshots.map((row: { filePath: string }) => row.filePath)).toEqual([filePath, comparePath])
      for (const [index, bytes] of [original, implementation].entries()) {
        const snapshot = compact.report.snapshots[index]
        expect(snapshot).toMatchObject({ index, read: full.report.snapshots[index].read })
        const projectID = Instance.project.id
        const { url } = ConversationHistory.resolveAttachmentLocator(snapshot.read.filePath, projectID)
        expect((await AttachmentStore.readVerifiedReference({ projectID, url })).bytes).toEqual(bytes)
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test("imported inspections bind original reads and derived links to the restored project", async () => {
  await using owner = await memoryProject("inspection-source")
  await using target = await memoryProject("inspection-destination")
  const model = { providerID: "local-vision-history", modelID: "session-prompt-owner-model" }
  const filePath = "baseline.png", comparePath = "revision.png"
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: [
    { id: "find", name: "capability_search", arguments: { queries: ["vision_inspect"] } },
    { id: "grid", name: "vision_inspect", arguments: { action: "grid", filePath } },
    { id: "diff", name: "vision_inspect", arguments: { action: "diff", filePath, comparePath } },
  ] })
  try {
    await configurePermissionProject(owner.path, model, provider.apiURL)
    const archive = await Instance.provide({ directory: owner.path, fn: async () => {
      const icons = path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons")
      await fs.copyFile(path.join(icons, "128x128.png"), path.join(owner.path, filePath))
      await fs.copyFile(path.join(icons, "64x64.png"), path.join(owner.path, comparePath))
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const session = await Session.create({ kind: "assistant", title: "Review two icons" })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text: "Compare both icons", agent: "coding", model, wait: true })
      return SessionEventLog.exportJsonl(session.id)
    } })
    await Instance.provide({ directory: target.path, fn: async () => {
      const projectID = Instance.project.id
      const session = await Session.create({ kind: "assistant", title: "Recover both sources" })
      await SessionEventLog.importJsonl(session.id, archive)
      const messages = await Session.messages({ sessionID: session.id })
      const tools = messages.flatMap(message => message.parts).filter(part => part.type === "tool" && part.tool === "vision_inspect")
      expect(tools.map(part => part.type === "tool" && part.callID)).toEqual(["grid", "diff"])
      for (const part of tools) {
        if (part.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed inspection")
        const notice = "Follow up on the original design."
        const visible = visibleToolResult(part.state.output, { ...part.state.metadata, [SESSION_TOOL_NOTICE]: notice })
        const projected = projectInspection(part.id, { ...part.state, ...visible })
        if (!projected) throw new Error("Expected a bound inspection")
        const raw = rawToolResultOutput(projected.output, projected.metadata)
        expect(projected.output).toBe(raw + "\n\n" + notice)
        const report = JSON.parse(raw)
        const link = part.callID === "grid" ? "gridImageUrl" : "diffHeatmapUrl"
        const derived = part.state.attachments![0]!
        expect(report[link]).toBe(derived.url)
        expect(projected.metadata[link]).toBe(derived.url)
        expect(AttachmentStore.nameFromUrl(derived.url)?.projectID).toBe(projectID)
        const filenames = part.callID === "grid" ? [filePath] : [filePath, comparePath]
        expect(report.snapshots).toHaveLength(filenames.length)
        for (const [i, filename] of filenames.entries()) {
          const locator = `attachment:${part.id}/original/${i}`
          const source = ConversationHistory.resolveAttachmentLocator(locator, projectID)
          expect(report.snapshots[i]).toMatchObject({ read: { filePath: locator }, source: { filename, url: source.url } })
        }
      }
    } })
  } finally {
    provider.server.stop(true)
  }
}, 120_000)

test("a second coding session can reuse the inspected original after a same-path revision and project reopen", async () => {
  await using project = await memoryProject()
  const directory = project.path
  const model = { providerID: "local-vision-history", modelID: "session-prompt-owner-model" }
  const filePath = "source/图标.png"
  const comparison = "candidate/图标.dat"
  const target = path.join(directory, filePath)
  const original = await fs.readFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"))
  const revised = await fs.readFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/64x64.png"))
  const calls: { id: string; name: string; arguments: Record<string, unknown> }[] = [
    { id: "find", name: "capability_search", arguments: { queries: ["vision_inspect"] } },
    { id: "inspect", name: "vision_inspect", arguments: { action: "inspect", filePath, maxColors: 16 } },
    { id: "measure", name: "run_script", arguments: {
      code: `const [first, , last] = await Promise.all([
        tools.vision_inspect({ action: "inspect", filePath: ${JSON.stringify(filePath)} }),
        tools.read({ files: ["notes.txt", "missing.txt"] }),
        tools.vision_inspect({ action: "inspect", filePath: ${JSON.stringify(comparison)} }),
        tools.read({ files: [".", { filePath: "notes.txt", limit: 1 }] }),
      ])
      return [last.metadata.width, first.metadata.width]`,
    } },
  ]
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  async function submit(text: string) {
    const session = await Session.create({ kind: "assistant", title: text })
    await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text, agent: "coding", model, wait: true })
    return Session.messages({ sessionID: session.id })
  }
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    await fs.mkdir(path.dirname(target))
    await fs.writeFile(target, original)
    await fs.mkdir(path.join(directory, "candidate"))
    await fs.writeFile(path.join(directory, comparison), revised)
    await fs.writeFile(path.join(directory, "notes.txt"), "Compare icon sizes")
    const { messageID, scriptID, measured, readOriginal } = await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const history = await submit("Measure the project icon")
      const parts = history.flatMap(message => message.parts)
      const call = parts.find(part => part.type === "tool" && part.callID === "inspect")
      expect(call).toMatchObject({ state: { status: "completed", metadata: { width: 128, height: 128 } } })
      const script = parts.find(part => part.type === "tool" && part.callID === "measure")
      expect(script).toMatchObject({ state: { status: "completed", metadata: {
        rpcCalls: 4,
        readPages: [
          { index: 1, filePath: "notes.txt" }, { index: 4, filePath: "." }, { index: 5, filePath: "notes.txt" },
        ],
      } } })
      const sent = provider.promptRequests().at(-1)!.body as {
        stream: boolean
        messages: { role: string; tool_call_id?: string; content: string }[]
      }
      expect(sent.stream).toBe(true)
      const receipt = sent.messages.find(message => message.role === "tool" && message.tool_call_id === "inspect")!
      const measured = JSON.parse(receipt.content)
      const user = history.find(message => message.info.role === "user")!
      const fold = await SessionCompaction.process({
        sessionID: user.info.sessionID, parentID: user.info.id, model,
        auto: false, overflow: true, abort: AbortSignal.timeout(90_000),
      })
      expect(fold.status).toBe("completed")
      const summaryRequest = provider.promptRequests().at(-1)!.body as { messages: { content: string }[] }
      const transcript = summaryRequest.messages.map(message => message.content).join("\n")
      expect(transcript).toContain(`- ${filePath} (read 2x)\n- ${comparison}\n- .\n- notes.txt (read 2x)`)
      const inspection = transcript.split('call_id="inspect"')[1]!.split("</tool>")[0]!
      const metadata = JSON.parse(inspection.split("<metadata>")[1]!.split("</metadata>")[0]!)
      const reference = JSON.parse(inspection.split("<output>")[1]!.split("</output>")[0]!)
      expect(reference).toEqual({
        kind: "compaction_repeated_tool_field", location: "metadata.state", indent: 2, omit: ["truncated"],
      })
      expect(metadata.state).toEqual({ ...measured, truncated: false })
      const { truncated, ...report } = metadata.state
      expect(JSON.stringify(report, null, reference.indent)).toBe(receipt.content)
      const scriptBody = transcript.split('call_id="measure"')[1]!.split("</tool>")[0]!
      const scriptMetadata = JSON.parse(scriptBody.split("<metadata>")[1]!.split("</metadata>")[0]!)
      const readOriginal = scriptMetadata.state.snapshots[1].read
      return { messageID: call!.messageID, scriptID: script!.messageID, measured, readOriginal }
    } })
    await Instance.disposeAll()
    await fs.writeFile(target, revised)
    await fs.writeFile(path.join(directory, comparison), original)
    await Instance.provide({ directory, fn: async () => {
      const projectId = Instance.project.id
      const page = ConversationHistory.readContext({ projectId, messageID, before: 0, after: 0 })
      const refs = page?.messages[0]?.attachmentRefs
      expect(refs).toMatchObject([{ tool: "vision_inspect", role: "original", fileIndex: 0, filePath, bytes: original.length }])
      const ref = refs![0]!
      expect(ref.locator).toBe(`attachment:${ref.partID}/original/0`)
      expect(ref.read).toEqual({ filePath: ref.locator! })
      expect((await AttachmentStore.readVerifiedReference({ projectID: projectId, url: ref.url })).bytes).toEqual(original)
      expect(measured).toMatchObject({
        width: 128, height: 128, snapshots: [{ index: 0, filePath, source: { url: ref.url, size: original.length }, read: ref.read }],
      })
      const scriptPage = ConversationHistory.readContext({ projectId, messageID: scriptID, before: 0, after: 0 })
      const snapshots = scriptPage?.messages[0]?.attachmentRefs
      expect(snapshots).toMatchObject([
        { tool: "run_script", role: "original", fileIndex: 0, filePath, url: ref.url },
        { tool: "run_script", role: "original", fileIndex: 3, filePath: comparison, bytes: revised.length },
      ])
      expect(snapshots![1]!.locator).toBe(`attachment:${snapshots![1]!.partID}/original/3`)
      expect(snapshots![0]!.read).toEqual({ filePath: snapshots![0]!.locator! })
      expect(snapshots![1]!.read).toEqual({
        filePath: snapshots![1]!.locator!, imageRegion: { x1: 0, y1: 0, x2: 1000, y2: 1000 },
      })
      expect(readOriginal).toEqual(snapshots![1]!.read)
      const next = provider.promptRequests().length
      calls[next] = {
        id: "read_originals", name: "read", arguments: { files: [readOriginal, "notes.txt", measured.snapshots[0].read] },
      }
      calls[next + 1] = {
        id: "reuse", name: "write", arguments: { filePath: "deliverable/icon.png", attachmentUrl: ref.locator },
      }
      const history = await submit("Save the originally inspected icon for the deliverable")
      expect(history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "read_originals"))
        .toMatchObject({ state: { status: "completed", metadata: { snapshots: [
          { index: 0, attachmentIndex: 0, source: { url: snapshots![1]!.url }, imageRegion: { width: 64, height: 64 } },
          { index: 2, attachmentIndex: 1, source: { url: ref.url } },
        ] } } })
      expect(history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "reuse"))
        .toMatchObject({ state: { status: "completed" } })
      expect(await fs.readFile(path.join(directory, "deliverable/icon.png"))).toEqual(original)
      expect(await fs.readFile(target)).toEqual(revised)
      const sessionID = page!.session.id
      const selectedHead = await Session.messages({ sessionID })
      expect(SessionCompaction.extractDeterministicExecutionLedger({ sessionID, selectedHead }).filesRead)
        .toEqual([
          { path: filePath, reads: 2 }, { path: comparison, reads: 1 },
          { path: ".", reads: 1 }, { path: "notes.txt", reads: 2 },
        ])
    } })
  } finally {
    provider.server.stop(true)
  }
}, 180_000)
