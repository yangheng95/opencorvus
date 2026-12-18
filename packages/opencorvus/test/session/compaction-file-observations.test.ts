import { afterEach, expect, spyOn, test } from "bun:test"
import { attachmentDownloadUrl, decodeReadOutput } from "@opencorvus-ai/transport-protocol"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { ConversationHistory } from "@/memory/conversation-history"
import { SessionMemory } from "@/memory/session-memory"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { requireRuntimePackage } from "@/runtime/package-require"
import { Session } from "@/session"
import { recordedReadSnapshots } from "@/session/attachment-index"
import { SessionCompaction } from "@/session/compaction"
import { SessionEventLog } from "@/session/event-log"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { projectAttachmentReceipt } from "@/session/read-receipt"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { rawToolResultOutput, SESSION_TOOL_NOTICE, visibleToolResult } from "@/session/tool-result-normalization"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { AttachmentStore } from "@/storage/attachment-store"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("a replacement compaction lease can replay the original image after cancellation during source pricing", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-image-lease", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [{ id: "inspect", name: "read", arguments: { filePath: "icon.png" } }],
  })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      await fs.copyFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"), path.join(directory, "icon.png"))
      const session = await Session.create({ kind: "assistant", title: "Check the uploaded icon" })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text: "Inspect the icon.", agent: "coding", model, wait: true })
      const messages = await Session.messages({ sessionID: session.id })
      const parentID = messages.find(m => m.info.role === "user")!.info.id
      const input = { sessionID: session.id, parentID, model, auto: false, overflow: true, abort: AbortSignal.timeout(90_000) }
      const lease = new AbortController()
      const reason = new Error("Compaction lease replaced during image verification")
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      try {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = () => lease.abort(reason)
        await expect(SessionCompaction.process({ ...input, leaseSignal: lease.signal })).rejects.toBe(reason)
      } finally {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      }
      const retry = await SessionCompaction.process({ ...input, leaseSignal: new AbortController().signal })
      expect(retry).toMatchObject({ status: "completed", disposition: "stop" })
      const stored = await Session.messages({ sessionID: session.id })
      expect(stored.at(-1)?.info).toMatchObject({ role: "assistant", parentID, summary: true })
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test.each(["read", "copy", "binary"] as const)("compaction keeps original input positions distinct from delivered media (%s)", async mode => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-snapshot-fold", modelID: "session-prompt-owner-model" }
  const cropPath = mode === "binary" ? "source.dat" : "icon.png"
  const calls = [{
    id: "inspect", name: "run_script", arguments: {
      timeout_ms: 120_000, allow_mutations: mode === "copy",
      code: `for (let i = 0; i < 34; i++) await tools.read({filePath:"icon.png", asAttachment:i%2===0})
        await tools.read({filePath:"icon.ts"})
        await tools.read({filePath:${JSON.stringify(cropPath)}, imageRegion:{x1:0,y1:0,x2:500,y2:500}})
        const saved = await tools.read({filePath:"icon.png", asAttachment:true})
        ${mode === "copy" ? 'await tools.write({filePath:"copy.png", attachmentUrl:saved.metadata.source.url})' : ""}
        return 36`,
    },
  }]
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      await fs.copyFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"), path.join(directory, "icon.png"))
      if (mode === "binary") {
        await fs.copyFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/64x64.png"), path.join(directory, cropPath))
      }
      await fs.writeFile(path.join(directory, "icon.ts"), "export const width = 128")
      const session = await Session.create({ kind: "assistant", title: "Inspect icon revisions" })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text: "Check the icon and its crop.", agent: "coding", model, wait: true })
      const history = await Session.messages({ sessionID: session.id })
      const part = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "inspect")
      if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed snapshot script")
      const refs = ConversationHistory.readContext({ projectId: Instance.project.id, messageID: part.messageID, before: 0, after: 0 })!.messages[0]!.attachmentRefs!
      const originals = refs.filter(r => r.role === "original")
      expect(originals).toHaveLength(36)
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript(history)
      const render = (maxTokens: number, expandFields: boolean) => {
        const result = transcript.render({ system: [], promptText: "Summarize", maxTokens, expandFields })
        expect(result.fits).toBe(true)
        return result.messages.flatMap(m => typeof m.content === "string" ? [m.content] :
          m.content.flatMap(p => p.type === "text" ? [p.text] : [])).join("\n")
      }
      const text = render(10000, false)
      const metadata = JSON.parse(text.split("<metadata>")[1]!.split("</metadata>")[0]!)
      if (mode === "copy") {
        expect(metadata.recordedFileChanges).toMatchObject({
          messageID: part.messageID, total: 1, omittedEarlier: 0,
          files: [{ fileIndex: 0, status: "added", after: refs.find(r => r.role === "after")!.locator }],
        })
        expect(await fs.readFile(path.join(directory, "copy.png"))).toEqual(await fs.readFile(path.join(directory, "icon.png")))
      }
      const reads = metadata.recordedReadSnapshots
      expect(reads).toMatchObject({ messageID: part.messageID, total: 36, omittedEarlier: 0 })
      expect(reads.files).toHaveLength(36)
      const edge = mode === "binary" ? 32 : 64
      expect(reads.files.slice(-3)).toMatchObject([
        { fileIndex: 33, filePath: "icon.png", attachmentIndex: 16 },
        { fileIndex: 35, filePath: cropPath, attachmentIndex: 17,
          imageRegion: { left: 0, top: 0, width: edge, height: edge } },
        { fileIndex: 36, filePath: "icon.png", original: originals.find(r => r.fileIndex === 36)!.locator },
      ])
      const attachments = (body: string) => JSON.parse("[" + body.split("<attachments>")[1]!.split("</attachments>")[0]! + "]")
      const media = attachments(text)
      const files = part.state.attachments!
      const full = originals.find(r => r.fileIndex === 33)!
      const crop = refs.find(r => r.role === "region" && r.fileIndex === 35)!
      expect(media[16]).toEqual({ filename: "icon.png", mime: "image/png", locator: full.locator })
      expect(media[reads.files.at(-2).attachmentIndex]).toEqual({
        filename: files[17]!.filename, mime: "image/png",
        locator: crop.locator, originalLocator: originals.find(r => r.fileIndex === 35)!.locator,
      })
      expect(ConversationHistory.resolveAttachmentLocator(media[16].locator, Instance.project.id).url).toBe(full.url)
      expect(ConversationHistory.resolveAttachmentLocator(media[17].locator, Instance.project.id).url).toBe(crop.url)
      expect(attachments(render(100000, true))).toEqual(media.map((entry: object, i: number) => ({ ...entry, url: files[i]!.url })))
      if (mode === "binary") {
        const input = reads.files.at(-2).read
        expect(input).toEqual({
          filePath: originals.find(r => r.fileIndex === 35)!.locator,
          imageRegion: { x1: 0, y1: 0, x2: 1000, y2: 1000 },
        })
        await fs.writeFile(path.join(directory, cropPath), "replacement")
        const restored = await Session.create({ kind: "assistant", title: "Read the original full image" })
        calls[provider.promptRequests().length] = { id: "original", name: "read", arguments: input }
        await SessionHarnessDriver.open(restored.id).submit({ type: "user_turn", text: "Show the original.", agent: "coding", model, wait: true })
        const reply = await Session.messages({ sessionID: restored.id })
        const read = reply.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "original")
        expect(read).toMatchObject({ state: { status: "completed", metadata: {
          imageRegion: { left: 0, top: 0, width: 64, height: 64, outputWidth: 64, outputHeight: 64 },
        } } })
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

function handleNotices(messages: Message.WithParts[]) {
  return messages.flatMap(message => message.parts.flatMap(part => {
    if (part.type !== "text") return []
    const snapshot = SessionRuntimeContext.readEphemeralHandlesSnapshot(part.metadata)
    return snapshot ? [{ text: part.text, snapshot: JSON.parse(snapshot) }] : []
  }))
}

test.each([false, true])("imported read receipts follow their originals while quoted links and notices retain their text (paged=%s)", async paged => {
  await using owner = await memoryProject("snapshot-owner")
  await using target = await memoryProject("snapshot-target")
  const model = { providerID: "portable-snapshot", modelID: "session-prompt-owner-model" }
  const filename = "调色稿 #2 & 汇总.xlsx"
  const workbook = await fs.readFile(path.join(import.meta.dir, "../fixture/work-artifact/source-dates-1904.xlsx"))
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: [
    { id: "save", name: "read", arguments: { filePath: filename, asAttachment: true } },
    { id: "mixed", name: "read", arguments: { files: [
      { filePath: "quote.txt", limit: 1 }, filename,
      { filePath: "chart.png", imageRegion: { x: 4, y: 7, width: 13, height: 19 } },
      { filePath: "pages", limit: 1 },
    ] } },
  ] })
  try {
    await configurePermissionProject(owner.path, model, provider.apiURL)
    const { archive, quoted, original } = await Instance.provide({ directory: owner.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const icon = await fs.readFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/64x64.png"))
      const original = await AttachmentStore.write(Instance.project.id, icon, "image/png", "chart.png")
      const quoted = `Original: ${original.url}`
      await fs.writeFile(path.join(owner.path, filename), workbook)
      await fs.writeFile(path.join(owner.path, "chart.png"), icon)
      await fs.writeFile(path.join(owner.path, "quote.txt"), paged ? quoted + "\nNext correction" : quoted)
      await fs.mkdir(path.join(owner.path, "pages"))
      await fs.writeFile(path.join(owner.path, "pages", "first.txt"), "A")
      if (paged) await fs.writeFile(path.join(owner.path, "pages", "second.txt"), "B")
      const session = await Session.create({ kind: "assistant", title: "Read the visual report" })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text: "Save the workbook and read the chart", agent: "coding", model, wait: true })
      return { archive: await SessionEventLog.exportJsonl(session.id), quoted, original }
    } })
    await Instance.provide({ directory: target.path, fn: async () => {
      const projectID = Instance.project.id
      const session = await Session.create({ kind: "assistant", title: "Restore the visual report" })
      await SessionEventLog.importJsonl(session.id, archive)
      const history = await Session.messages({ sessionID: session.id })
      const calls = history.flatMap(m => m.parts).filter(p => p.type === "tool")
      expect(calls.map(call => call.callID)).toEqual(["save", "mixed"])
      for (const call of calls) {
        if (call.state.status !== "completed") throw new Error("Missing read result")
        const visible = visibleToolResult(call.state.output, { ...call.state.metadata, [SESSION_TOOL_NOTICE]: quoted })
        const receipt = projectAttachmentReceipt(call.id, call.tool, { ...call.state, ...visible })
        if (!receipt) throw new Error("Missing rebound receipt")
        const body = rawToolResultOutput(receipt.output, receipt.metadata)
        expect(receipt.output).toBe(body + "\n\n" + quoted)
        if (call.callID === "save") {
          const { source, profile, downloadUrl } = call.state.metadata
          expect(downloadUrl).toBe(attachmentDownloadUrl(source))
          expect(JSON.parse(body.slice(body.indexOf("\n") + 1))).toEqual({ source, profile, downloadUrl })
          expect((await AttachmentStore.readVerifiedReference({ projectID, url: source.url })).bytes).toEqual(workbook)
        } else {
          const sections = decodeReadOutput(body, receipt.metadata)!.sections
          const [office, crop] = receipt.metadata.snapshots
          const cursor = paged ? { offset: 2 } : null
          expect(receipt.metadata).toMatchObject({ truncated: paged, nextPages: [cursor, null, null, cursor] })
          expect(sections[0]!.body).toBe(`1: ${quoted}`)
          expect(sections[3]!.body).toBe("first.txt")
          const snapshot = sections[1]!.body
          expect(JSON.parse(snapshot.slice(snapshot.indexOf("\n") + 1))).toEqual({ source: office.source, profile: office.profile })
          expect(sections[2]!.body).toContain(`Original: ${crop.source.url}`)
          expect(crop.source).toMatchObject({ sha: original.sha, filename: "chart.png" })
          expect(AttachmentStore.nameFromUrl(crop.source.url)?.projectID).toBe(projectID)
          expect(decodeReadOutput(call.state.output, call.state.metadata)!.sections[2]!.body).toContain(quoted)
        }
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

function compactBatch(history: Message.WithParts[], callID: string, maxTokens: number) {
  const transcript = SessionCompaction.TestHooks.createCompactionTranscript(history)
  const result = transcript.render({ system: [], promptText: "Summarize", maxTokens, expandFields: false })
  expect(result.fits).toBe(true)
  const text = result.messages.flatMap(m => typeof m.content === "string" ? [m.content] :
    m.content.flatMap(p => p.type === "text" ? [p.text] : [])).join("\n")
  const section = text.split(`call_id="${callID}"`)[1]!.split("</tool>")[0]!
  const reads = JSON.parse(section.split("<metadata>")[1]!.split("</metadata>")[0]!).recordedReadSnapshots
  const media = JSON.parse("[" + section.split("<attachments>")[1]!.split("</attachments>")[0]! + "]")
  return { reads, media }
}

test.each(["read", "run_script"] as const)("a compact full batch keeps every measured point bound to its own original and returned image (%s)", async tool => {
  await using project = await memoryProject("compact-pixels")
  const model = { providerID: "compact-pixels", modelID: "session-prompt-owner-model" }
  const first = "design/reference/branding/插画原稿/collection/summer-2026/artboard.png"
  const second = "build/proposed/branding/插画原稿/collection/summer-2026/artboard.png"
  const files = Array.from({ length: 16 }, (_, i) => ({
    filePath: i % 2 ? second : first,
    imageRegion: { x: 100 + i, y: 101, width: 1, height: 1 },
  }))
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [{
      id: "points", name: tool,
      arguments: tool === "read" ? { files } : { code: `await tools.read({filePath:"notes.txt"})
        await tools.read(${JSON.stringify({ files })})
        return 16` },
    }],
  })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
      const inputs = new Map<string, Buffer>()
      for (const [name, background] of [[first, "#134D79"], [second, "#72ABC1"]] as const) {
        const bytes = await sharp({ create: { width: 256, height: 128, channels: 3, background } }).png().toBuffer()
        inputs.set(name, bytes)
        await fs.mkdir(path.dirname(path.join(project.path, name)), { recursive: true })
        await fs.writeFile(path.join(project.path, name), bytes)
      }
      await fs.writeFile(path.join(project.path, "notes.txt"), "Use the two artboards")
      const session = await Session.create({ kind: "assistant", title: "Sample repeated colors" })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text: "Sample the colors", agent: "coding", model, wait: true })
      const history = await Session.messages({ sessionID: session.id })
      const part = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "points")
      if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed batch")
      const { reads, media } = compactBatch(history, "points", 10000)
      expect(reads).toMatchObject({ messageID: part.messageID, total: 16, omittedEarlier: 0 })
      expect(reads.files).toHaveLength(16)
      const projectID = Instance.project.id
      const offset = tool === "run_script" ? 1 : 0
      for (const [index, { filePath, imageRegion }] of files.entries()) {
        const row = reads.files[index]
        expect(row).toMatchObject({ fileIndex: offset + index, attachmentIndex: index, imageRegion: {
          left: imageRegion.x, top: imageRegion.y, pixelRGBA: index % 2 ? "#72ABC1FF" : "#134D79FF",
        } })
        if (tool === "run_script") {
          const owner = reads.files.find((item: { fileIndex: number }) => item.fileIndex === (row.filePathFromFileIndex ?? row.fileIndex))
          expect(owner).toMatchObject({ fileIndex: offset + 14 + index % 2, filePath })
        }
        const { locator, originalLocator } = media[row.attachmentIndex]
        expect(ConversationHistory.resolveAttachmentLocator(locator, projectID).url).toBe(part.state.attachments![index]!.url)
        const { url } = ConversationHistory.resolveAttachmentLocator(originalLocator, projectID)
        expect((await AttachmentStore.readVerifiedReference({ projectID, url })).bytes).toEqual(inputs.get(filePath)!)
      }
      if (tool === "run_script") {
        const tail = recordedReadSnapshots(part, part.state, media, 1200)
        expect(tail).toMatchObject({ total: 16, omittedEarlier: 12, files: [
          { fileIndex: 13, filePathFromFileIndex: 15 },
          { fileIndex: 14, filePathFromFileIndex: 16 },
          { fileIndex: 15, filePath: first },
          { fileIndex: 16, filePath: second },
        ] })
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test("compact script batches retain all measurements from canonical and historical image inputs", async () => {
  await using project = await memoryProject("compact-image-inputs")
  const model = { providerID: "compact-image-inputs", modelID: "session-prompt-owner-model" }
  const calls: { id: string; name: string; arguments: { code: string } }[] = []
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
      const projectID = Instance.project.id
      const originals = await Promise.all(Array.from({ length: 16 }, async (_, i) => {
        const background = i % 2 ? "#134D79" : "#72ABC1"
        const bytes = await sharp({ create: { width: 240 + i, height: 128, channels: 3, background } }).png().toBuffer()
        const ref = await AttachmentStore.write(projectID, bytes, "image/png", "swatch.png")
        return { ref, color: background + "FF" }
      }))
      const session = await Session.create({ kind: "assistant", title: "Resample the swatches" })
      const port = SessionHarnessDriver.open(session.id)
      let paths = originals.map(item => item.ref.url)
      for (const [id, x] of [["first", 30], ["again", 90]] as const) {
        const files = paths.map((filePath, i) => ({ filePath, imageRegion: { x: x + i, y: 100, width: 1, height: 1 } }))
        calls[provider.promptRequests().length] = {
          id, name: "run_script", arguments: { code: `const r = await tools.read(${JSON.stringify({ files })}); return r.metadata.batchCount` },
        }
        await port.submit({ type: "user_turn", text: "Sample " + id, agent: "coding", model, wait: true })
        const history = await Session.messages({ sessionID: session.id })
        const { reads, media } = compactBatch(history, id, 20000)
        expect(reads).toMatchObject({ total: 16, omittedEarlier: 0 })
        paths = originals.map(({ ref, color }, i) => {
          const row = reads.files[i]
          expect(row).toMatchObject({ fileIndex: i, attachmentIndex: i, imageRegion: {
            sourceWidth: 240 + i, left: x + i, top: 100, pixelRGBA: color,
          } })
          const original = media[row.attachmentIndex].originalLocator
          expect(ConversationHistory.resolveAttachmentLocator(original, projectID).url).toBe(ref.url)
          return original
        })
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test("a portable image read restores both the returned crop and its original across projects", async () => {
  await using source = await memoryProject("crop-source")
  await using target = await memoryProject("crop-target")
  const icon = await fs.readFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"))
  const model = { providerID: "portable-crop", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [{
      id: "crop", name: "read", arguments: {
        filePath: "draft.png", imageRegion: { x1: 250, y1: 0, x2: 750, y2: 500 },
      },
    }],
  })
  try {
    await configurePermissionProject(source.path, model, provider.apiURL)
    const archive = await Instance.provide({ directory: source.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      await fs.writeFile(path.join(source.path, "draft.png"), icon)
      const session = await Session.create({ kind: "assistant", title: "Portable crop" })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text: "Inspect the crop", agent: "coding", model, wait: true })
      return SessionEventLog.exportJsonl(session.id)
    } })
    await Instance.provide({ directory: target.path, fn: async () => {
      const projectID = Instance.project.id
      const targetSession = await Session.create({ kind: "assistant", title: "Restore crop" })
      const lines = archive.split("\n")
      const first = JSON.parse(lines[0]!)
      const bundle = first.payload._rollout_hydration
      expect(bundle.resources.files).toHaveLength(2)
      bundle.resources.files = bundle.resources.files.filter((file: { filename: string }) => file.filename !== "draft.png")
      const reduced = () => [JSON.stringify(first), ...lines.slice(1)].join("\n")
      await expect(SessionEventLog.importJsonl(targetSession.id, reduced())).rejects.toMatchObject({
        name: "SessionRolloutImportError", data: { code: "invalid_bundle" },
      })
      await SessionEventLog.importJsonl(targetSession.id, archive)
      const history = await Session.messages({ sessionID: targetSession.id })
      const tool = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "crop")!
      const refs = ConversationHistory.readContext({ projectId: projectID, messageID: tool.messageID, before: 0, after: 0 })!
        .messages[0]!.attachmentRefs!
      expect(refs).toMatchObject([
        { role: "region", fileIndex: 0, imageRegion: { left: 32, top: 0, width: 64, height: 64 } },
        { role: "original", fileIndex: 0, filename: "draft.png" },
      ])
      const original = ConversationHistory.resolveAttachmentLocator(refs[1]!.locator!, projectID)
      expect((await AttachmentStore.readVerifiedReference({ projectID, url: original.url })).bytes).toEqual(icon)
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript(history)
      for (const expandFields of [true, false]) {
        const result = transcript.render({ system: [], promptText: "Resume", maxTokens: 10000, expandFields })
        const text = result.messages.flatMap(m => typeof m.content === "string" ? [m.content] :
          m.content.flatMap(p => p.type === "text" ? [p.text] : [])).join("\n")
        expect(text).toContain(`Original: ${original.url}`)
      }
      const exported = await SessionEventLog.exportJsonl(targetSession.id)
      expect(JSON.parse(exported.split("\n")[0]!).payload._rollout_hydration.resources.files).toHaveLength(2)
      bundle.version = 3
      const older = await Session.create({ kind: "assistant", title: "Restore earlier crop" })
      await SessionEventLog.importJsonl(older.id, reduced())
      const oldRead = (await Session.messages({ sessionID: older.id })).flatMap(m => m.parts)
        .find(p => p.type === "tool" && p.callID === "crop")
      expect(oldRead).toMatchObject({ state: { status: "completed", attachments: [{ url: refs[0]!.url }] } })
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test.each(["fork", "archive"] as const)("a twice-restored checkpoint projects crop and source locators onto its local read (%s)", async mode => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-crop-copy", modelID: "session-prompt-owner-model" }
  const deltas = [{ content: "Inspected the cropped icon." }]
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptDeltas: deltas,
    promptToolCalls: [{
      id: "icon-detail", name: "read", arguments: {
        filePath: "icon.png", imageRegion: { x1: 0, y1: 0, x2: 500, y2: 500 },
      },
    }],
  })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      await fs.copyFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"), path.join(directory, "icon.png"))
      const source = await Session.create({ kind: "assistant", title: "Review the cropped icon" })
      const guide = await AttachmentStore.write(source.projectID, Buffer.from("asset,style\nicon,blue\n"), "text/csv", "guide.csv")
      await SessionHarnessDriver.open(source.id).submit({
        type: "user_turn", agent: "coding", model, wait: true, byteMaterializationProjectID: source.projectID,
        parts: [
          { type: "text", text: "Inspect the icon against the guide." },
          { type: "file", mime: guide.mime, url: guide.url, filename: "colors.csv", presentation: "attachment-index" },
        ],
      })
      const history = await Session.messages({ sessionID: source.id })
      const readID = (messages: Message.WithParts[]) =>
        messages.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "icon-detail")!.id
      const guideID = (messages: Message.WithParts[]) => messages.flatMap(m => m.parts).find(p => p.type === "file")!.id
      const original = readID(history)
      const note = (messages: Message.WithParts[]) =>
        `Use [crop](attachment:${readID(messages)}/region/0) and attachment:${readID(messages)}/original/0 ` +
        `with attachment:${guideID(messages)}/file/0. Example: attachment:${original}/region/0-extra`
      deltas[0]!.content = note(history)
      const summary = await SessionCompaction.process({
        sessionID: source.id, parentID: history.find(m => m.info.role === "user")!.info.id,
        model, auto: false, overflow: true, abort: AbortSignal.timeout(90_000), leaseSignal: new AbortController().signal,
      })
      expect(summary.status).toBe("completed")
      const restore = async (sessionID: string) => {
        if (mode === "fork") return Session.fork({ sessionID })
        const target = await Session.create({ kind: "assistant", title: "Reopen checkpoint" })
        await SessionEventLog.importJsonl(target.id, await SessionEventLog.exportJsonl(sessionID))
        return target
      }
      const first = await restore(source.id)
      const second = await restore(first.id)
      const stored = await Session.messages({ sessionID: second.id })
      const continuation = (messages: Message.WithParts[]) => Message.compactionContinuationTextParts(
        messages.find(m => m.info.role === "assistant" && m.info.summary)!.parts,
      ).map(p => p.text).join("")
      const local = readID(stored)
      const active = await Message.filterCompacted(MessageStore.stream(second.id))
      expect(continuation(active)).toBe(note(stored))
      expect(continuation(stored)).toBe(note(history))
      expect(ConversationHistory.resolveAttachmentLocator(`attachment:${guideID(stored)}/file/0`, Instance.project.id).filename)
        .toBe("colors.csv")
      expect(ConversationHistory.resolveAttachmentLocator(`attachment:${local}/region/0`, Instance.project.id).filename)
        .toBe("icon.region-0-0-64x64.png")
      expect((await SessionMemory.read(second.id))?.content).toBe(note(history))
      deltas[0]!.content = "Keep the verified local crop."
      const repeated = await SessionCompaction.process({
        sessionID: second.id, parentID: stored.find(m => m.info.role === "user")!.info.id,
        model, auto: false, overflow: true, abort: AbortSignal.timeout(90_000), leaseSignal: new AbortController().signal,
      })
      expect(repeated.status).toBe("completed")
      const prompt = JSON.stringify(provider.promptRequests().at(-1)!.body)
      expect(prompt).toContain(`Current Session MEMORY.MD:\\n${note(stored)}`)
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test("a fork reads the source transcript and reports its own shell closure on reopen", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-shell-fork", modelID: "session-prompt-owner-model" }
  const open = (id: string) => ({
    id, name: "bash", arguments: { command: "echo ready", description: "Prepare the review shell", shell_id: id },
  })
  const calls = [open("original")]
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  const submit = (id: string, text: string) => SessionHarnessDriver.open(id).submit({
    type: "user_turn", text, agent: "coding", model, wait: true,
  })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    const sessionID = await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const source = await Session.create({ kind: "assistant", title: "Source review" })
      await submit(source.id, "Open the source shell")
      const fork = await Session.fork({ sessionID: source.id, title: "Independent review" })
      calls[provider.promptRequests().length] = open("review")
      await submit(fork.id, "Open a shell for the independent review")
      expect([source, fork].map(({ id }) => PersistentShellRegistry.list(id).map(shell => shell.shellID)))
        .toEqual([["original"], ["review"]])
      return fork.id
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      await submit(sessionID, "Which shell closed?")
      const messages = await Session.messages({ sessionID })
      expect(messages.flatMap(message => message.parts.flatMap(part =>
        part.type === "tool" ? [[part.callID, message.info.copySources !== undefined]] : [],
      ))).toEqual([["original", true], ["review", false]])
      const notices = handleNotices(messages)
      expect(notices.map(notice => notice.snapshot.lostShells)).toEqual([["review"]])
      const last = provider.promptRequests().at(-1)!.body as { messages: { role: string; content: unknown }[] }
      const latest = last.messages.findLast(message => message.role === "user")
      expect(JSON.stringify(latest?.content)).toContain(JSON.stringify(notices[0]!.text).slice(1, -1))
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("post-compaction shell delivery follows live and persisted observations across a project reopen", async () => {
  await using project = await memoryDirectory()
  const model = { providerID: "local-shell-restore", modelID: "session-prompt-owner-model" }
  const open = { id: "open", name: "bash", arguments: {
    command: "echo ready", description: "Open the developer shell", shell_id: "dev",
  } }
  const calls = [open]
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: calls,
    promptDeltas: [{ content: "The developer guide uses shell_id=example and process_id=bg_sample as examples." }],
  })
  const submit = async (id: string, text: string) => {
    const index = provider.promptRequests().length
    await SessionHarnessDriver.open(id).submit({ type: "user_turn", text, agent: "coding", model, wait: true })
    return provider.promptRequests()[index]!.body as { messages: { role: string; content: unknown }[] }
  }
  const requests: Awaited<ReturnType<typeof submit>>[] = []
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    const id = await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Recover a short shell name" })
      await submit(sessionID, "Prepare a shell for the documentation")
      const first = (await Session.messages({ sessionID })).find(message => message.info.role === "user")!
      const fold = await SessionCompaction.process({
        parentID: first.info.id, sessionID, model, auto: false, overflow: true, abort: AbortSignal.timeout(60_000),
      })
      if (fold.status !== "completed") throw new Error(`Compaction result: ${fold.status}`)
      expect(PersistentShellRegistry.list(sessionID).map(shell => shell.shellID)).toEqual(["dev"])
      requests.push(await submit(sessionID, "Continue the developer guide"))
      return sessionID
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory: project.path, fn: async () => {
      calls[provider.promptRequests().length] = { ...open, id: "reopen" }
      requests.push(await submit(id, "Start a new shell under the same name"))
      expect(PersistentShellRegistry.list(id).map(shell => shell.shellID)).toEqual(["dev"])
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory: project.path, fn: async () => {
      requests.push(await submit(id, "Which sessions are still usable?"))
      const updates = handleNotices(await Session.messages({ sessionID: id }))
      expect(updates.map(update => update.snapshot)).toMatchObject([
        { lostProcesses: [], lostShells: [], unmentionedLiveShells: ["dev"] },
        { lostProcesses: [], lostShells: ["dev"], unmentionedLiveShells: [] },
        { lostProcesses: [], lostShells: ["dev"], unmentionedLiveShells: [] },
      ])
      for (const [index, update] of updates.entries()) {
        const latest = requests[index]!.messages.findLast(message => message.role === "user")
        expect(JSON.stringify(latest?.content)).toContain(JSON.stringify(update.text).slice(1, -1))
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("compaction distinguishes a shell deadline from a program exit after reopening", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const model = { providerID: "local-outcomes", modelID: "session-prompt-owner-model" }
  const command = `"${process.execPath.replaceAll("\\", "/")}" waiting.cjs`
  await fs.writeFile(path.join(directory, "waiting.cjs"), "setInterval(() => {}, 1000)")
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [
      { id: "expired", name: "bash", arguments: { command, timeout: 1_000, description: "Wait for a report" } },
      { id: "finished", name: "bash", arguments: { command: "exit 3", description: "Report a nonzero exit" } },
    ],
  })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    const sessionID = await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const session = await Session.create({ kind: "assistant", title: "Command outcomes" })
      await (await Plugin.extensionHost()).register({
        id: "test:command-receipt",
        kind: "js-plugin",
        register(ctx) {
          ctx.registerHook("tool.execute.before", (_event, request, output) => {
            if ((request as { callID: string }).callID !== "finished") return
            const { args } = output as { args: { command: string } }
            args.command = "exit 7"
          })
        },
      })
      await SessionHarnessDriver.open(session.id).submit({
        type: "user_turn", text: "Run both checks and report how each stopped.", agent: "coding", model, wait: true,
      })
      return session.id
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const history = await Session.messages({ sessionID })
      const user = history.find(message => message.info.role === "user")!
      const expired = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "expired")
      if (expired?.type !== "tool" || expired.state.status !== "completed") throw new Error("Expected a shell receipt")
      expect(expired.state.metadata.termination).toBe("timeout")
      const finished = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "finished")
      expect(finished).toMatchObject({
        state: { status: "completed", input: { command: "exit 3" }, metadata: { command: "exit 7", exit: 7 } },
      })
      const exit = expired.state.metadata.exit
      const fold = await SessionCompaction.process({
        sessionID, parentID: user.info.id, model, auto: false, overflow: true, abort: AbortSignal.timeout(60_000),
      })
      expect(fold.status).toBe("completed")
      const last = provider.promptRequests().at(-1)!.body as { messages: { content: string }[] }
      const prompt = last.messages.map(message => message.content).join("\n")
      const commands = prompt.split("Recent shell commands & outcomes:\n").at(-1)!.split("\n").slice(0, 2)
      expect(commands).toEqual([
        `- [termination=timeout, exit=${exit ?? "unreported"}] ${command}`,
        "- [exit=7] exit 7",
      ])
      expect(SessionCompaction.extractDeterministicExecutionLedger({ sessionID, selectedHead: history }).recentCommands)
        .toEqual([{ command, exit, termination: "timeout" }, { command: "exit 7", exit: 7 }])
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test.each(["mixed read", "script write", "script failure", "repeated write", "refused command"] as const)(
  "compaction hands off observed tool results after a %s", async mode => {
    await using project = await memoryDirectory()
    const model = { providerID: "local-observations", modelID: "session-prompt-owner-model" }
    const source = path.join(project.path, "source.txt")
    const saved = path.join(project.path, "saved.txt")
    const firstLine = "first " + "before ".repeat(50) + "invoice 418 due Friday" + " after".repeat(50)
    await fs.writeFile(source, `${firstLine}\nsecond\n`)
    const names = ["saved.txt", ...Array.from({ length: 40 }, (_, i) => `note-${i}.txt`)]
    const patch = ["*** Begin Patch", ...names.map(name => `*** Add File: ${name}\n+draft`), "*** End Patch"].join("\n")
    const retained = 'echo "exited and will recreate"'
    const command = "pkill -0 -x oc_probe_unused"
    const request = mode === "refused command"
      ? { name: "bash", arguments: { command, description: "Probe an unused name", shell_id: "requested" } }
      : mode === "mixed read"
        ? { name: "read", arguments: { files: ["original.txt", "requested.txt"] } }
        : { name: "run_script", arguments: {
            allow_mutations: true,
            code: `${mode === "repeated write" ? `await tools.apply_patch({patchText:${JSON.stringify(patch)}})` : ""}
              await tools.write({filePath:"saved.txt",content:"recorded"})
              ${mode === "script failure" ? 'throw { message: "next operation failed", code: "PAGE_RANGE", page: 7 }' : "return 7"}`,
          } }
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [
        ...(mode === "refused command" ? [
          { id: "started", name: "bash", arguments: {
            command: retained, description: "Print a diagnostic in a persistent shell", shell_id: "retained",
          } },
          { id: "closed", name: "bash", arguments: {
            command: "exit 7", description: "Exit a separate shell", shell_id: "finished",
          } },
        ] : []),
        { id: "inspect", ...request },
        ...(mode === "mixed read" ? [
          { id: "next", name: "read", arguments: { filePath: "requested.txt", offset: 2 } },
        ] : []),
        ...(mode === "script failure" ? [{ id: "independent", name: "run_script", arguments: { code: "return null" } }] : []),
      ],
    })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      const id = await Instance.provide({ directory: project.path, fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "full_access", snapshot: false,
          provider: { [model.providerID]: { models: { [model.modelID]: { options: { preferred_edit_tool: "apply_patch" } } } } },
        })
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "File handoff" })
        if (mode === "mixed read") {
          await (await Plugin.extensionHost()).register({
            id: "test:read-receipt",
            kind: "js-plugin",
            register(ctx) {
              ctx.registerHook("tool.execute.before", (_event, request, output) => {
                const { callID } = request as { callID: string }
                const { args } = output as { args: Record<string, unknown> }
                if (callID === "inspect") args.files = [".", "missing.txt", { filePath: "source.txt", limit: 1 }]
                if (callID === "next") args.filePath = "source.txt"
              })
            },
          })
        }
        await SessionHarnessDriver.open(sessionID).submit({
          type: "user_turn", text: `Execute the ${mode} and report the result`, agent: "coding", model, wait: true,
        })
        const history = await Session.messages({ sessionID })
        const user = history.find(message => message.info.role === "user")!
        const call = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "inspect")
        if (mode === "refused command") {
          expect(call).toMatchObject({ state: { status: "completed", metadata: { refused: true, exit: null } } })
        } else if (mode === "mixed read") {
          expect(call).toMatchObject({ state: {
            status: "completed", input: request.arguments, metadata: { batchCount: 3, missingIndexes: [1], truncated: true },
            output: expect.stringContaining(`1: ${firstLine}`),
          } })
          const next = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "next")
          expect(next).toMatchObject({ state: {
            status: "completed", input: { filePath: "requested.txt", offset: 2 }, output: expect.stringContaining("2: second"),
          } })
        } else if (mode === "repeated write") {
          if (call?.type === "tool" && call.state.status === "error") throw new Error(call.state.failure.message)
          expect(await fs.readFile(saved, "utf8")).toBe("recorded")
          if (call?.type !== "tool" || call.state.status !== "completed") throw new Error("Expected the write receipts")
          expect(call.state.metadata.files.map((file: { filePath: string }) => file.filePath)).toEqual(
            [...names, names[0]].map(name => path.join(project.path, name)),
          )
        } else {
          expect(await fs.readFile(saved, "utf8")).toBe("recorded")
          expect(call).toMatchObject({ state: {
            status: mode === "script failure" ? "error" : "completed",
            metadata: { files: [{ filePath: saved, type: "add" }] },
          } })
        }

        if (mode === "script failure") {
          const next = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "independent")
          expect(next).toMatchObject({ state: { status: "completed", output: "Result:\nnull" } })
          const wire = provider.promptRequests().at(-1)!.body as { messages: { tool_call_id?: string; content: string }[] }
          expect(wire.messages.find(message => message.tool_call_id === "independent")?.content).toContain("Result:\nnull")
        }

        // Zod installs the bound parse method on first access.
        if (mode === "mixed read") void Message.ToolInput.parse
        using validated = mode === "mixed read" ? spyOn(Message.ToolInput, "parse") : undefined
        const outcome = await SessionCompaction.process({
          parentID: user.info.id, sessionID, model, auto: false, overflow: true, abort: AbortSignal.timeout(60_000),
        })
        if (outcome.status !== "completed") throw new Error(`Compaction result: ${outcome.status}`)
        const summary = (await Session.messages({ sessionID })).find(message => message.info.id === outcome.summaryMessageID)
        expect(summary?.parts.find(part => part.type === "compaction")).toMatchObject({ anchor_id: user.info.id })
        const last = provider.promptRequests().at(-1)!.body as { messages: { content: string }[] }
        const prompt = last.messages.map(message => message.content).join("\n")
        const ledger = SessionCompaction.extractDeterministicExecutionLedger({ sessionID, selectedHead: history })
        if (mode === "refused command") {
          expect(PersistentShellRegistry.list(sessionID).map(shell => shell.shellID)).toEqual(["retained"])
          expect(ledger.recentCommands).toEqual([
            { command: retained, exit: 0, shellID: "retained" },
            { command: "exit 7", exit: 7, shellID: "finished" },
            { command, exit: "refused" },
          ])
          expect(prompt).toContain(`- [refused] ${command}`)
        } else if (mode === "mixed read") {
          expect(ledger.filesRead).toEqual([{ path: ".", reads: 1 }, { path: "source.txt", reads: 2 }])
          const page = prompt.split("<output>")[1]?.split("</output>")[0]
          expect(page).toContain(`1: ${firstLine}`)
          expect(validated?.mock.calls.map(([input]) => input)).toEqual([
            request.arguments, { filePath: "requested.txt", offset: 2 },
          ])
          expect(prompt).toContain("Paths returned by read (pages or snapshots may be partial):\n- .\n- source.txt (read 2x)")
        } else if (mode === "repeated write") {
          const paths = [...names.slice(2).map(name => path.join(project.path, name)), saved]
          expect(ledger.filesMutated).toEqual(paths)
          expect(prompt).toContain("Files modified or written:\n- " + paths.join("\n- "))
        } else {
          expect(ledger.filesMutated).toEqual([saved])
          expect(prompt).toContain(`Files modified or written:\n- ${saved}`)
          if (mode === "script failure") {
            const calls = history.flatMap(message => message.parts)
              .flatMap(part => part.type === "tool" ? [[part.tool, part.callID, part.state.status]] : [])
            expect(calls).toEqual([["run_script", "inspect", "error"], ["run_script", "independent", "completed"]])
            const diagnostic = '{"message":"next operation failed","code":"PAGE_RANGE","page":7}'
            expect(call).toMatchObject({ state: { failure: { message: expect.stringContaining(diagnostic) } } })
            expect(ledger.unresolvedErrors[0]?.detail).toContain(diagnostic)
            expect(prompt).toContain(`- run_script (inspect): ${ledger.unresolvedErrors[0]!.detail}`)
          }
        }
        return sessionID
      } })
      if (mode === "refused command" || mode === "mixed read") {
        await Instance.disposeAll()
        await Instance.provide({ directory: project.path, fn: async () => {
          const messages = await Session.messages({ sessionID: id })
          if (mode === "mixed read") {
            expect(SessionCompaction.extractDeterministicExecutionLedger({ sessionID: id, selectedHead: messages }).filesRead)
              .toEqual([{ path: ".", reads: 1 }, { path: "source.txt", reads: 2 }])
            return
          }
          const exit = messages.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "closed")
          const recovery = SessionRuntimeContext.ephemeralHandlesUpdate({
            messages, liveProcesses: [], liveShells: PersistentShellRegistry.list(id), resolveSubagents: () => [],
          })
          expect({
            lost: recovery && JSON.parse(recovery.snapshot).lostShells,
            stopped: exit?.type === "tool" && exit.state.status === "completed" && exit.state.metadata.stoppedPersistentShellID,
          }).toEqual({ lost: ["retained"], stopped: "finished" })
        } })
      }
    } finally {
      await provider.server.stop(true)
    }
  },
)
