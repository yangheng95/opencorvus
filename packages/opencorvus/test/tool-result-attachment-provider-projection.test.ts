import { InteractiveArtifactFilePreview } from "../src/interactive-artifact/schema"
import fs from "node:fs/promises"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { describe, expect, test } from "bun:test"
import { Provider } from "../src/provider/provider"
import { Config } from "../src/config/config"
import { streamText } from "../src/llm/api"
import { ProviderTransform } from "../src/provider/transform"
import { Message } from "../src/session/message"
import { RequestBudget } from "../src/session/request-budget"
import { MODEL_IMAGE_INPUT_PIXEL_BUDGET, prepareModelImageInput, prepareModelToolImage } from "../src/session/model-image-input"
import { createImageProjection, PROJECTION_INPUT_LIMIT } from "../src/session/model-image-projection"
import { MAX_TEXT_DECODE_BYTES } from "../src/session/text-mime"
import { Instance } from "../src/project/instance"
import { AttachmentStore } from "../src/storage/attachment-store"
import { tmpdir } from "./fixture/fixture"
import { memoryProject } from "./fixture/memory"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import sharp from "sharp"
import { Identifier } from "../src/id/id"
import { acquireProcessLock } from "../src/util/process-lock"
import { withTimeout } from "../src/util/await-with-timeout"
import { MAX_PREPARED_IMAGES } from "../src/util/prepared-image-cache"

const openAIModel = {
  id: "gpt-5",
  providerID: "openai",
  api: {
    id: "gpt-5",
    url: "https://api.openai.com/v1",
    npm: "@ai-sdk/openai", protocol: "openai-responses",
  },
  name: "GPT-5",
  family: "gpt-5",
  capabilities: {
    temperature: true,
    reasoning: true,
    attachment: true,
    toolcall: true,
    input: { text: true, image: true, audio: false, video: false, pdf: true },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
    interleaved: false,
  },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 200_000, output: 100_000 },
  status: "active",
  options: {},
  headers: {},
  release_date: "2026-01-01",
} satisfies Provider.Model

describe("tool-result attachment provider projection", () => {
  test("model switches preserve ordered file occurrences and a file-only last turn", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const sessionID = Identifier.ascending("session")
      const user = (): Message.User => ({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "coding",
        time: { created: Date.now() }, model: { providerID: openAIModel.providerID, modelID: openAIModel.id },
      })
      const first = user(), last = user()
      const png = await sharp({ create: { width: 64, height: 32, channels: 3, background: "#162740" } }).png().toBuffer()
      const image = await AttachmentStore.write(Instance.project.id, png, "image/png", "design.png")
      const pdf = await AttachmentStore.write(Instance.project.id, Buffer.from("%PDF-1.7\n%%EOF"), "application/pdf", "spec.pdf")
      const file = (messageID: string, ref: typeof image, filename: string): Message.FilePart => ({
        id: Identifier.ascending("part"), messageID, sessionID, type: "file", mime: ref.mime, url: ref.url, filename,
      })
      const draft = file(first.id, image, "draft.png")
      const spec = file(first.id, pdf, "spec.pdf")
      const revision = file(last.id, image, "final.png")
      const rows: Message.WithParts[] = [
        { info: first, parts: [
          draft,
          { type: "text", id: Identifier.ascending("part"), sessionID, messageID: first.id, text: "Check with" },
          spec,
        ] },
        { info: last, parts: [revision] },
      ]
      const capabilities = { ...openAIModel.capabilities, input: { ...openAIModel.capabilities.input, image: false, pdf: false } }
      const projection = await Message.toModelProjection(rows, { ...openAIModel, capabilities })
      expect(projection.lastUserID).toBe(last.id)
      const content = (messages: typeof projection.messages) =>
        messages.flatMap(m => m.role === "user" && Array.isArray(m.content) ? m.content : [])
      expect(content(projection.messages)).toEqual([
        { type: "text", text: `[model-image-input] Image "draft.png"; read/write: attachment:${draft.id}/file/0 (original reference only; this model does not support image input)` },
        { type: "text", text: "Check with" },
        { type: "text", text: `[Attached application/pdf] "spec.pdf"; read/write: attachment:${spec.id}/file/0 (original reference only; this model does not support pdf input)` },
        { type: "text", text: `[model-image-input] Image "final.png"; read/write: attachment:${revision.id}/file/0 (original reference only; this model does not support image input)` },
      ])
      const restored = await Message.toModelProjection(rows, openAIModel)
      expect(restored.lastUserID).toBe(last.id)
      expect(content(restored.messages)).toMatchObject([
        { type: "file", filename: "draft.png", mediaType: "image/png" },
        { type: "text", text: expect.stringContaining(`attachment:${draft.id}/file/0`) },
        { type: "text", text: "Check with" },
        { type: "file", filename: "spec.pdf", mediaType: "application/pdf" },
        { type: "text", text: expect.stringContaining(`attachment:${spec.id}/file/0`) },
        { type: "file", filename: "final.png", mediaType: "image/png" },
        { type: "text", text: expect.stringContaining(`attachment:${revision.id}/file/0`) },
      ])
    } })
  })

  test("user replay, tool results and direct model input verify the same project, media and original bytes", async () => {
    await using owner = await memoryProject("file-owner")
    await using other = await memoryProject("file-neighbor")
    const png = (background: string) =>
      sharp({ create: { width: 32, height: 32, channels: 3, background } }).png({ compressionLevel: 0 }).toBuffer()
    const red = await png("#ff0000")
    const blue = await png("#0000ff")
    expect(red.length).toBe(blue.length)
    const foreign = await Instance.provide({
      directory: other.path,
      fn: () => AttachmentStore.write(Instance.project.id, blue, "image/png", "source.png"),
    })
    await Instance.provide({ directory: owner.path, fn: async () => {
      const projectID = Instance.project.id
      const session = await Session.create({ kind: "assistant", title: "Verified media" })
      const info = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user",
        agent: "coding", model: { providerID: openAIModel.providerID, modelID: openAIModel.id },
        time: { created: Date.now() },
      })
      const file = await AttachmentStore.write(projectID, red, "image/png", "source.png")
      const part = {
        id: Identifier.ascending("part"), messageID: info.id, sessionID: session.id, type: "file" as const,
        url: file.url, mime: file.mime, filename: file.filename,
      }
      await Session.updatePart(part)
      const location = AttachmentStore.nameFromUrl(file.url)!
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      try {
        for (const route of ["history", "provider"] as const) {
          const owner = new AbortController()
          const reason = new Error(`Stopped ${route} file preparation`)
          AttachmentStore.TestHooks.afterVerifiedBlobStat = () => owner.abort(reason)
          const read = route === "history"
            ? Message.toModelMessages([{ info, parts: [part] }], openAIModel, { signal: owner.signal })
            : ProviderTransform.message([{ role: "user", content: [
                { type: "file", data: part.url, mediaType: part.mime },
              ] }], openAIModel, owner.signal)
          await expect(read).rejects.toBe(reason)
        }
      } finally {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      }
      const verifyError = async (item: typeof part, reason: string) => {
        await expect(Message.toModelMessages([{ info, parts: [item] }], openAIModel)).rejects.toThrow(reason)
        await expect(Message.toolResultToModelOutput({ attachments: [item] }, openAIModel)).rejects.toThrow(reason)
        await expect(ProviderTransform.message([{ role: "user", content: [
          { type: "file", data: item.url, mediaType: item.mime },
        ] }], openAIModel)).rejects.toThrow(reason)
      }
      await verifyError({ ...part, url: foreign.url }, "attachment belongs to project")
      await verifyError({ ...part, mime: "image/jpeg" }, "attachment MIME does not match canonical metadata")
      await fs.writeFile(AttachmentStore.resolveAbsolute(projectID, location.name)!, blue)
      Database.close()
      const [stored] = (await Session.messages({ sessionID: session.id }))[0]!.parts
      if (stored?.type !== "file") throw new Error("Expected stored image")
      const mismatch = "attachment blob digest does not match canonical metadata"
      await verifyError({ ...part, url: stored.url, mime: stored.mime }, mismatch)
      await expect(AttachmentStore.read(projectID, location.name)).rejects.toThrow(mismatch)
      await AttachmentStore.write(projectID, red, file.mime, file.filename)
      const [projected] = await ProviderTransform.message([{ role: "user", content: [
        { type: "file", data: stored.url, mediaType: stored.mime },
      ] }], openAIModel)
      expect(projected?.content).toEqual([{ type: "file", data: red.toString("base64"), mediaType: file.mime }])
    } })
  })

  test("same-name images with identical trimmed pixels keep distinct placements in replay and direct input", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const sessionID = Identifier.ascending("session"), messageID = Identifier.ascending("message")
      const filename = "design.png", mime = "image/png"
      const parts = await Promise.all([3, 42].map(async left => {
        const bytes = await sharp({ create: { width: 20, height: 15, channels: 3, background: "#124d87" } })
          .extend({ left, right: 60 - left, top: 7, bottom: 8, background: "white" }).png().toBuffer()
        const { url } = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
        return { id: Identifier.ascending("part"), messageID, sessionID, type: "file" as const, url, mime, filename }
      }))
      const [history] = await Message.toModelMessages([{ info: {
        id: messageID, sessionID, role: "user", author: "user", time: { created: Date.now() }, agent: "coding",
        model: { providerID: openAIModel.providerID, modelID: openAIModel.id },
      }, parts }], openAIModel)
      const [direct] = await ProviderTransform.message([{ role: "user", content: parts.map(part => ({
        type: "file" as const, data: part.url, mediaType: mime, filename,
      })) }], openAIModel)
      if (history?.role !== "user" || !Array.isArray(history.content)) throw new Error("Expected typed image replay")
      const notes = history.content.flatMap(p => p.type === "text" ? [p.text] : [])
      expect(notes.map(text => text.split("read/write: ").at(-1))).toEqual(parts.map(part => `attachment:${part.id}/file/0`))
      for (const message of [history, direct]) {
        expect(message?.content).toMatchObject([
          { type: "file", filename, mediaType: mime },
          { type: "text", text: expect.stringContaining("x[3,23) y[7,22) -> 20x15") },
          { type: "file", filename, mediaType: mime },
          { type: "text", text: expect.stringContaining("x[42,62) y[7,22) -> 20x15") },
        ])
      }
    } })
  })

  test("verified aliases share the single view while panel mode and a different size limit retain their own geometry", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const projectID = Instance.project.id
      const original = await sharp({ create: { width: 100, height: 1000, channels: 3, background: "#105684" } })
        .extend({ left: 7, right: 5, top: 13, bottom: 9, background: "white" }).png().toBuffer()
      const ref = await AttachmentStore.write(projectID, original, "image/png", "long.png")
      const input = async (source: string) => {
        const { reference, bytes } = await AttachmentStore.readVerifiedReference({ projectID, url: ref.url, mime: ref.mime })
        return { source, bytes, mime: reference.mime, verifiedURL: reference.url, maxPixels: 16_000 }
      }
      const first = await prepareModelImageInput(await input("draft.png"))
      const panels = await prepareModelToolImage(await input("panels.png"))
      const selected = await prepareModelToolImage({ ...await input("selection.png"), preserveFrame: true })
      expect(selected[0]?.note).toContain("x[0,112) y[0,")
      expect(selected[0]?.note).toContain(",1022) ->")
      const smaller = await prepareModelImageInput({ ...await input("small.png"), maxPixels: 4_000 })
      const alias = await prepareModelImageInput(await input("final.png"))
      expect(alias.bytes).toBe(first.bytes)
      expect(first.note).toContain("draft.png; upright 112x1022 px")
      expect(alias.note).toContain("final.png; upright 112x1022 px")
      expect(alias.note).toContain("x[7,107) y[13,1013) -> 40x400")
      expect(smaller.dimensions).toMatchObject({ width: 20, height: 200 })
      expect(panels).toHaveLength(4)
      expect(panels[0]?.note).toContain("x[7,107) y[13,268) -> 79x201")
    } })
  })

  test("keeps ordered healthy pixels and attributes each decode failure to its original file", async () => {
    const make = (background: string) => sharp({ create: { width: 48, height: 36, channels: 3, background } }).png().toBuffer()
    const orange = await make("#db620e"), blue = await make("#2264b9")
    const files = [
      { filename: "east.png", mime: "image/png", bytes: orange },
      { filename: "export.png", mime: "image/png", bytes: orange.subarray(0, 42) },
      { filename: "label.png", mime: "image/png", bytes: Buffer.from("invalid image payload") },
      { filename: "map.jpg", mime: "image/jpeg", bytes: blue },
    ]
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      const sessionID = Identifier.ascending("session"), messageID = Identifier.ascending("message")
      const attachments = await Promise.all(files.map(async ({ filename, mime, bytes }) => {
        const ref = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
        return { id: Identifier.ascending("part"), type: "file" as const, sessionID, messageID, filename, mime, url: ref.url }
      }))
      for (const attempt of ["initial", "replay"]) {
        const output = await Message.toolResultToModelOutput({ output: attempt, attachments }, openAIModel)
        if (output.type !== "content") throw new Error("Expected mixed image result")
        expect(output.value.map((part) => part.type)).toEqual(["text", "file", "file"])
        const text = output.value[0]
        if (text?.type !== "text") throw new Error("Expected the tool result with image diagnostics")
        expect(text.text).toContain(attempt)
        expect(text.text).toMatch(/Image unavailable.*export\.png/)
        expect(text.text).toMatch(/Image unavailable.*label\.png/)
        expect(text.text).toContain('Tool attachment 4 "map.jpg" -> image 2')
        expect(output.value.flatMap((part) =>
          part.type === "file" && part.data.type === "data" && typeof part.data.data === "string"
            ? [[part.mediaType, Buffer.from(part.data.data, "base64")]]
            : [],
        ))
          .toEqual([["image/png", orange], ["image/png", blue]])
      }
      const [user] = await Message.toModelMessages([{ info: {
        id: messageID, sessionID, role: "user", author: "user", time: { created: Date.now() }, agent: "coding",
        model: { providerID: openAIModel.providerID, modelID: openAIModel.id },
      }, parts: attachments }], openAIModel)
      if (user?.role !== "user" || !Array.isArray(user.content)) throw new Error("Expected typed user message")
      const access = attachments.map(part => `read/write: attachment:${part.id}/file/0`)
      expect(user.content).toMatchObject([
        { type: "file", filename: "east.png", mediaType: "image/png" },
        { type: "text", text: expect.stringContaining(`Image "east.png"; ${access[0]}`) },
        { type: "text", text: expect.stringContaining(access[1]!) },
        { type: "text", text: expect.stringContaining(access[2]!) },
        { type: "file", filename: "map.jpg", mediaType: "image/png" },
        { type: "text", text: expect.stringContaining(`Image "map.jpg"; ${access[3]}`) },
      ])
      const [inline] = await ProviderTransform.message([{ role: "user", content: [
        { type: "file", mediaType: "image/jpeg", data: attachments[3]!.url, filename: "map.jpg" },
        { type: "file", mediaType: "image/png", data: attachments[2]!.url, filename: "label.png" },
        { type: "file", mediaType: "image/png", data: orange.toString("base64"), filename: "east.png" },
      ] }], openAIModel)
      expect(inline?.content).toEqual([
        { type: "file", mediaType: "image/png", data: blue.toString("base64"), filename: "map.jpg" },
        { type: "text", text: expect.stringMatching(/Image unavailable.*label\.png/) },
        { type: "file", mediaType: "image/png", data: orange.toString("base64"), filename: "east.png" },
      ])
    } })
  })

  test("provides explicit image diagnostics and continues through inline provider file data", async () => {
    const broken = Buffer.from("not an image").toString("base64")
    const rows = await ProviderTransform.message([{ role: "user", content: [
      { type: "file", mediaType: "image/png", data: `data:image/png;base64,${broken}`, filename: "damaged.png" },
      { type: "text", text: "Continue with the remaining evidence" },
    ] }], openAIModel)
    expect(rows[0]?.content).toEqual([
      { type: "text", text: expect.stringMatching(/Image unavailable.*damaged\.png/) },
      { type: "text", text: "Continue with the remaining evidence" },
    ])
  })

  test("duplicate names retain original tool positions across text, missing pixels and a reordered replay", async () => {
    const photo = async (background: string) => {
      const bytes = await sharp({ create: { width: 16, height: 16, channels: 3, background } }).png().toBuffer()
      return { mime: "image/png", filename: "ticket.png", url: `data:image/png;base64,${bytes.toString("base64")}` }
    }
    const blue = await photo("#0000ff")
    const orange = await photo("#ff8000")
    const broken = { ...blue, url: "data:image/png;base64,YnJva2Vu" }
    const note = { mime: "text/plain", filename: "memo.txt", url: "data:text/plain;base64,bWVtbw==" }
    for (const [first, second] of [[blue, orange], [orange, blue]] as const) {
      const result = await Message.toolResultToModelOutput({ attachments: [
        first, broken, note, second, { ...broken, filename: "failed.png" }, first, second,
      ] }, openAIModel)
      if (result.type !== "content") throw new Error("Expected the original tool images")
      const [text, ...images] = result.value
      if (text?.type !== "text") throw new Error("Expected an image order map")
      expect(text.text).toContain('Tool attachment 1 "ticket.png" -> image 1')
      expect(text.text).toContain('Tool attachment 2 "ticket.png" -> unavailable')
      expect(text.text).toContain('Tool attachment 4 "ticket.png" -> image 2')
      expect(text.text).toContain('Tool attachment 5 "failed.png" -> unavailable')
      expect(text.text).toContain('Image unavailable: "ticket.png" (image/png)')
      expect(text.text).toContain('Image unavailable: "failed.png" (image/png)')
      expect(text.text).toContain('Tool attachment 6 "ticket.png" -> image 1')
      expect(text.text).toContain('Tool attachment 7 "ticket.png" -> image 2')
      expect(images.map((part) => part.type === "file" && part.data.type === "data" && part.data.data))
        .toEqual([first, second].map((item) => item.url.split(",")[1]))
    }
  })

  test.each([true, false])("long images preserve ordered overlapping regions and the following attachment (vertical=%s)", async (vertical) => {
    const width = vertical ? 768 : 6144
    const height = vertical ? 6144 : 768
    const bars = [40, 90, 140, 190].map((red, index) =>
      `<rect x="${vertical ? 0 : index * 1536}" y="${vertical ? index * 1536 : 0}" width="1536" height="1536" fill="rgb(${red},30,20)"/>`,
    )
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${bars.join("")}<rect width="12" height="12" fill="white"/></svg>`
    const bytes = await sharp(Buffer.from(svg)).png().toBuffer()
    const marker = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#101010" } }).png().toBuffer()
    const output = await Message.toolResultToModelOutput({
      attachments: [bytes, bytes, marker, bytes].map((image) => ({
        mime: "image/png", filename: "report.png", url: `data:image/png;base64,${image.toString("base64")}`,
      })),
    }, openAIModel)
    if (output.type !== "content") throw new Error("Expected tool media")
    const budget = RequestBudget.estimateModelMessagePayload([{
      role: "tool", content: [{ type: "tool-result", toolCallId: "call_long_image", toolName: "read", output }],
    }])
    expect(budget.mediaCounts.image).toBe(5)
    const [note, ...images] = output.value
    if (note?.type !== "text") throw new Error("Expected presentation note")
    expect(note.text).toContain(vertical ? "top to bottom" : "left to right")
    expect(note.text).toContain('Tool attachment 1 "report.png" -> images 1-4')
    expect(note.text).toContain('Tool attachment 2 "report.png" -> images 1-4')
    expect(note.text).toContain('Tool attachment 3 "report.png" -> image 5')
    expect(note.text).toContain('Tool attachment 4 "report.png" -> images 1-4')
    const colors = await Promise.all(images.map(async (image) => {
      if (image.type !== "file" || image.data.type !== "data" || typeof image.data.data !== "string") {
        throw new Error("Expected image data")
      }
      const { data, info } = await sharp(Buffer.from(image.data.data, "base64")).raw().toBuffer({ resolveWithObject: true })
      expect(info.width * info.height).toBeLessThanOrEqual(MODEL_IMAGE_INPUT_PIXEL_BUDGET)
      return [0, 0.5, 1].map((position) => {
        const x = Math.floor((info.width - 1) * (vertical ? 0.5 : position))
        const y = Math.floor((info.height - 1) * (vertical ? position : 0.5))
        return data[(y * info.width + x) * info.channels]
      })
    }))
    expect(colors).toEqual([[40, 40, 90], [40, 90, 140], [90, 140, 190], [140, 190, 190], [16, 16, 16]])
  }, 30_000)

  test("a single tool image retains its verified original locator on replay and relabeling", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      const bytes = await sharp({ create: { width: 12, height: 12, channels: 3, background: "#1950ab" } }).png().toBuffer()
      const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "cover.png")
      for (const filename of ["cover.png", "封面.png", "cover.png"]) {
        const result = await Message.toolResultToModelOutput({
          output: "Image read successfully", attachments: [{ ...ref, filename }],
        }, openAIModel)
        expect(result).toMatchObject({
          type: "content",
          value: [
            { type: "text", text: `Image read successfully\n\n[model-image-input] Tool attachment 1 "${filename}" -> image 1; ref=${ref.url}; upright 12x12 px` },
            { type: "file", mediaType: "image/png", data: { type: "data", data: bytes.toString("base64") } },
          ],
        })
      }
    } })
  })

  test("each projection verifies a shared original and maps every name to the same transmitted pixels", async () => {
    await using project = await memoryProject("verified-alias-batch")
    await Instance.provide({ directory: project.path, fn: async () => {
      const bytes = await sharp({ create: { width: 24, height: 16, channels: 3, background: "#316194" } }).png().toBuffer()
      const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "source.png")
      const checked: string[] = []
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      AttachmentStore.TestHooks.afterVerifiedBlobStat = ({ name }) => { checked.push(name) }
      try {
        const names = ["第一稿.png", "第二稿.png"]
        for (const order of [names, names.toReversed()]) {
          const attachments = order.map(filename => ({ ...ref, filename }))
          const inline = { filename: "inline.png", mime: ref.mime, url: `data:image/png;base64,${bytes.toString("base64")}` }
          const result = await Message.toolResultToModelOutput({ attachments: [...attachments, inline] }, openAIModel)
          if (result.type !== "content") throw new Error("Expected a projected image")
          const [note, ...images] = result.value
          if (note?.type !== "text") throw new Error("Expected image positions")
          for (const [index, name] of order.entries()) {
            expect(note.text).toContain(`Tool attachment ${index + 1} "${name}" -> image 1; ref=${ref.url}`)
          }
          expect(note.text).toContain('Tool attachment 3 "inline.png" -> image 1; upright 24x16 px')
          expect(images).toEqual([{ type: "file", mediaType: ref.mime, data: { type: "data", data: bytes.toString("base64") } }])
        }
        const name = AttachmentStore.nameFromUrl(ref.url)!.name
        expect(checked).toEqual([name, name])
      } finally {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      }
      await expect(Message.toolResultToModelOutput({
        attachments: [ref, { ...ref, filename: "wrong.jpg", mime: "image/jpeg" }],
      }, openAIModel)).rejects.toThrow("attachment MIME does not match canonical metadata")
    } })
  }, 30_000)

  function imageHistory(entries: Array<{ filename: string; ref: AttachmentStore.Reference }>) {
    const sessionID = Identifier.ascending("session")
    const parentID = Identifier.ascending("message")
    return entries.map(({ filename, ref }, index) => {
      const messageID = Identifier.ascending("message")
      return Message.WithParts.parse({
        info: {
          id: messageID, sessionID, parentID, role: "assistant", author: "chat", agent: "chat", time: { created: 1 },
          modelID: openAIModel.id, providerID: openAIModel.providerID,
          path: { cwd: Instance.directory, root: Instance.worktree }, cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        },
        parts: [{
          id: Identifier.ascending("part"), messageID, sessionID, type: "tool", callID: "read-" + index, tool: "read",
          state: {
            status: "completed", input: { filePath: filename }, output: "read", title: filename, metadata: {},
            time: { start: 1, end: 2 },
            attachments: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "file", ...ref, filename }],
          },
        }],
      })
    })
  }

  test("selected frames keep white features through live, mixed and replayed reads of shared bytes", async () => {
    await using project = await memoryProject("selection-frame")
    await Instance.provide({ directory: project.path, fn: async () => {
      const projectID = Instance.project.id
      const bytes = await sharp({ create: { width: 42, height: 19, channels: 4, background: "#182B4E" } })
        .extend({ left: 22, right: 22, top: 0, bottom: 0, background: "white" }).png().toBuffer()
      const original = await sharp(bytes).extend({ left: 5, top: 1, bottom: 0, right: 0, background: "black" }).png().toBuffer()
      const source = await AttachmentStore.write(projectID, original, "image/png", "sheet.png")
      const ref = await AttachmentStore.write(projectID, bytes, "image/png", "selected.png")
      const imageRegion = {
        sourceWidth: 91, sourceHeight: 20, left: 5, top: 1, width: 86, height: 19,
        outputWidth: 86, outputHeight: 19, detail: ref,
      }
      const prepare = async (metadata: unknown, attachments = [ref]) => {
        const out = await Message.toolResultToModelOutput({ attachments, metadata }, openAIModel, "read")
        if (out.type !== "content") throw new Error("Expected read content")
        return out.value.flatMap(item =>
          item.type === "file" && item.data.type === "data" && typeof item.data.data === "string"
            ? [Buffer.from(item.data.data, "base64")]
            : [],
        )
      }
      const [ordinary] = await prepare({ source: ref })
      expect(await sharp(ordinary!).metadata()).toMatchObject({ width: 42, height: 19 })
      expect(await prepare({ source, imageRegion })).toEqual([bytes])
      expect(await prepare({ snapshots: [
        { index: 0, source: ref }, { index: 1, source, imageRegion },
      ] }, [ref, ref])).toEqual([bytes])
      expect(await prepare({ source: ref })).toEqual([ordinary!])
      const history = imageHistory([{ filename: "selected.png", ref }])
      const part = history[0]!.parts[0]!
      if (part.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed read")
      part.state.metadata = { source, imageRegion }
      const projected = await Message.toModelProjection(history, openAIModel)
      const out = projected.toolResults.get(part.id)!.result.output
      if (out.type !== "content") throw new Error("Expected projected content")
      expect(out.value.map(item => item.type)).toEqual(["text", "file"])
      expect(out.value[1]).toMatchObject({ data: { type: "data", data: bytes.toString("base64") } })
    } })
  }, 30_000)

  test("diagnostics keep their canvas in direct calls and script replay when a normal read shares the pixels", async () => {
    await using project = await memoryProject("diagnostic-frame")
    await Instance.provide({ directory: project.path, fn: async () => {
      const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } })
        .extend({ left: 79, right: 10, top: 50, bottom: 12, background: "white" }).png().toBuffer()
      const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "mark.png")
      const raw = { attachments: [ref] }
      const normal = await Message.toolResultToModelOutput(raw, openAIModel, "read")
      if (normal.type !== "content") throw new Error("Expected ordinary image")
      const mark = normal.value.find(part => part.type === "file")
      if (mark?.type !== "file" || mark.data.type !== "data" || typeof mark.data.data !== "string") {
        throw new Error("Expected prepared file image")
      }
      expect(await sharp(Buffer.from(mark.data.data, "base64")).metadata()).toMatchObject({ width: 1, height: 1 })
      const diagnostic = await Message.toolResultToModelOutput(raw, openAIModel, "vision_inspect")
      const b64 = bytes.toString("base64")
      const image = { type: "file", data: { type: "data", data: b64 } }
      expect(diagnostic).toMatchObject({ type: "content", value: [{ type: "text" }, image] })
      const history = imageHistory([{ filename: "mark.png", ref }])
      const part = history[0]!.parts[0]!
      if (part.type !== "tool" || part.state.status !== "completed") throw new Error("Expected completed tool")
      part.tool = "run_script"
      part.state.metadata = { visionAttachmentIndexes: [1] }
      const files = part.state.attachments!
      files.push({ ...files[0]!, id: Identifier.ascending("part"), filename: "heatmap.png" })
      const projected = await Message.toModelProjection(history, openAIModel)
      expect(projected.toolResults.get(part.id)!.result.output).toMatchObject({
        type: "content", value: [{ type: "text", text: expect.stringContaining('2 "heatmap.png" -> image 1') }, image],
      })
      const inline = { filename: "draft.png", url: `data:image/png;base64,${b64}`, mime: ref.mime }
      const mixed = await Message.toolResultToModelOutput({
        attachments: [inline, ref], metadata: { visionAttachmentIndexes: [1] },
      }, openAIModel, "run_script")
      expect(mixed).toMatchObject({
        type: "content", value: [{ type: "text", text: expect.stringContaining('1 "draft.png" -> image 1') }, image],
      })
      expect(await Message.toolResultToModelOutput(raw, openAIModel, "read")).toEqual(normal)
    } })
  }, 30_000)

  test("identical pixels retain both crop and original positions after a text read", async () => {
    await using project = await memoryProject("image-regions")
    await Instance.provide({ directory: project.path, fn: async () => {
      const original = sharp({ create: { width: 48, height: 16, channels: 3, background: "#316194" } })
      const bytes = await original.clone().extract({ left: 0, top: 0, width: 24, height: 16 }).png().toBuffer()
      const source = await AttachmentStore.write(Instance.project.id, await original.png().toBuffer(), "image/png", "strip.png")
      const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "left.png")
      const history = imageHistory([{ filename: "left.png", ref }])
      const part = history[0]!.parts[0]!
      if (part.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed read")
      const attachments = part.state.attachments!
      attachments.push({ ...attachments[0]!, id: Identifier.ascending("part"), filename: "right.png" })
      part.state.metadata.snapshots = [0, 1].map(i => ({
        index: i + 1, attachmentIndex: i, source,
        imageRegion: {
          sourceWidth: 48, sourceHeight: 16, left: i * 24, top: 0, width: 24, height: 16,
          outputWidth: 24, outputHeight: 16, detail: { ...ref, filename: attachments[i]!.filename },
        },
      }))
      const projection = await Message.toModelProjection(history, openAIModel)
      const output = projection.toolResults.get(part.id)!.result.output
      if (output.type !== "content") throw new Error("Expected image content")
      const [note] = output.value
      if (note?.type !== "text") throw new Error("Expected image positions")
      expect(output.value.map(item => item.type)).toEqual(["text", "file"])
      for (const [i, name] of ["left.png", "right.png"].entries()) {
        const line = note.text.split("\n").find(row => row.includes(name))
        expect(line).toContain(`Tool attachment ${i + 1} "${name}" -> image 1`)
        expect(line).toContain(`read/write: attachment:${part.id}/region/${i + 1}`)
        expect(line).toContain(`original: attachment:${part.id}/original/${i + 1}`)
      }
    } })
  }, 30_000)

  test("a queued original keeps its preparation priority through admission and verification", async () => {
    await using project = await memoryProject("queued-image")
    await Instance.provide({ directory: project.path, fn: async () => {
      const bytes = await sharp({ create: { width: 14, height: 12, channels: 3, background: "#387799" } }).png().toBuffer()
      const file = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "swatch.png")
      const projection = createImageProjection()
      projection.observe(file)
      const queued = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const pending = projection.readOriginal(file, {
        tryAcquire: () => false,
        acquire: () => {
          queued.resolve()
          return release.promise
        },
      })
      try {
        await withTimeout(queued.promise, 5_000, "image read admission")
        expect(projection.needsImage(file.url)).toBe(true)
      } finally {
        release.resolve()
      }
      expect((await pending).bytes).toEqual(bytes)
    } })
  })

  test("a long replay reuses the resident image window after reading its cold prefix", async () => {
    await using project = await memoryProject("image-scan")
    await Instance.provide({ directory: project.path, fn: async () => {
      const projectID = Instance.project.id
      const prefix = 6
      const entries: Parameters<typeof imageHistory>[0] = []
      for (let i = 0; i < MAX_PREPARED_IMAGES.tool + prefix; i++) {
        const filename = `card-${i}.png`
        const bytes = await sharp({ create: { width: 12, height: 12, channels: 3, background: { r: i, g: 49, b: 115 } } }).png().toBuffer()
        const ref = await AttachmentStore.write(projectID, bytes, "image/png", filename)
        entries.push({ filename, ref })
      }
      const prepared = async (entry: (typeof entries)[number]) => {
        const { url, mime } = entry.ref
        const { bytes } = await AttachmentStore.readVerifiedReference({ projectID, url, mime })
        const [image] = await prepareModelToolImage({ verifiedURL: url, bytes, mime, source: entry.filename })
        return image!.bytes
      }
      const window = entries.slice(prefix)
      const resident = await Promise.all(window.map(prepared))
      const projection = await Message.toModelProjection(imageHistory(entries), openAIModel)
      expect(projection.toolResults.size).toBe(entries.length)
      const replayed = await Promise.all(window.map(prepared))
      expect(replayed.filter((bytes, i) => bytes === resident[i])).toHaveLength(window.length)
    } })
  }, 90_000)

  test("script crops bind original coordinates and measured color to each alias in live and replayed output", async () => {
    await using project = await memoryProject("script-crop-mapping")
    await Instance.provide({ directory: project.path, fn: async () => {
      const store = async (width: number, height: number) => {
        const bytes = await sharp({ create: {
          width, height, channels: 4, background: { r: 33, g: 82, b: 163, alpha: 173 / 255 },
        } }).png().toBuffer()
        return AttachmentStore.write(Instance.project.id, bytes, "image/png", "guide.png")
      }
      const detail = await store(3, 3)
      const sources = [await store(80, 410), await store(160, 720)]
      const history = imageHistory([{ filename: "guide.png", ref: detail }])
      const part = history[0]!.parts[0]!
      if (part.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed read")
      part.tool = "run_script"
      part.state.output = "Measured two markers"
      const attachments = part.state.attachments!
      attachments.push({ ...attachments[0]!, id: Identifier.ascending("part") })
      part.state.metadata.snapshots = sources.map((source, i) => ({
        tool: "read", index: i + 1, attachmentIndex: i, source,
        imageRegion: {
          sourceWidth: i ? 160 : 80, sourceHeight: i ? 720 : 410, left: 13, top: 305,
          width: 1, height: 1, outputWidth: 3, outputHeight: 3, pixelRGBA: "#2152A3AD", detail,
        },
      }))
      const capabilities = { ...openAIModel.capabilities, input: { ...openAIModel.capabilities.input, image: false } }
      const api = { ...openAIModel.api, npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" as const }
      for (const [model, reason] of [
        [{ ...openAIModel, capabilities }, "model gpt-5 does not declare image input capability"],
        [{ ...openAIModel, api }, "provider adapter @ai-sdk/openai-compatible has no verified typed image tool-result transport"],
        [openAIModel, undefined],
      ] as const) {
        const live = await Message.toolResultToModelOutput(part.state, model, part.tool)
        const replay = (await Message.toModelProjection(history, model)).toolResults.get(part.id)!.result.output
        for (const [output, persisted] of [[live, false], [replay, true]] as const) {
          expect(output.type).toBe(reason ? "text" : "content")
          if (output.type === "content") expect(output.value.map(item => item.type)).toEqual(["text", "file"])
          const first = output.type === "content" ? output.value[0] : undefined
          const text = output.type === "text" ? output.value : first?.type === "text" ? first.text : undefined
          if (!text) throw new Error("Expected the script result and image positions")
          const lines = text.split("\n")
          expect(lines[0]).toBe("Measured two markers")
          for (const [i, size] of ["80x410", "160x720"].entries()) {
            const line = lines.find(row => row.includes(`Tool attachment ${i + 1} `))
            expect(line).toContain(`"guide.png" -> ${reason ? "reference only" : "image 1"}`)
            if (reason) expect(line).toContain(`ref=${detail.url}; bytes=${detail.size}; reason=${reason}`)
            if (persisted) expect(line).toContain(`read/write: attachment:${part.id}/region/${i + 1}`)
            expect(line).toContain(`Image region (13,305) 1x1 of ${size} oriented pixels, returned 3x3. RGBA #2152A3AD.`)
            const original = persisted ? `attachment:${part.id}/original/${i + 1}` : sources[i]!.url
            expect(line).toContain(`original: ${original}`)
          }
        }
      }
    } })
  }, 30_000)

  test("inline image references match the stored original on a text-only model", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const bytes = await sharp({ create: { width: 7, height: 3, channels: 3, background: "#e69d32" } }).png().toBuffer()
      const original = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "marker.png")
      const capabilities = { ...openAIModel.capabilities, input: { ...openAIModel.capabilities.input, image: false } }
      const url = `data:image/png;base64,${bytes.toString("base64")}`
      const output = await Message.toolResultToModelOutput({ attachments: [{ mime: "image/png", url }] }, { ...openAIModel, capabilities })
      if (output.type !== "text") throw new Error("Expected a text reference")
      expect(output.value).toContain(`Tool attachment 1 -> reference only; image/png; ref=inline attachment (image/png); sha256=${original.sha}; bytes=${original.size}`)
    } })
  })

  test("one projection verifies shared user and tool images together, preserving each occurrence", async () => {
    await using project = await memoryProject("image-occurrences")
    await Instance.provide({ directory: project.path, fn: async () => {
      const image = async (background: string) => {
        const bytes = await sharp({ create: { width: 36, height: 24, channels: 3, background } }).png().toBuffer()
        return AttachmentStore.write(Instance.project.id, bytes, "image/png", "layer.png")
      }
      const draft = await image("#162740"), shared = await image("#813721")
      const [tool] = imageHistory([{ filename: "read.png", ref: shared }])
      if (tool?.info.role !== "assistant") throw new Error("Expected the stored image read")
      const { sessionID, parentID: messageID } = tool.info
      const files = [draft, shared, draft].map(({ url, mime }, index) => ({
        type: "file" as const, id: Identifier.ascending("part"), messageID, sessionID,
        url, mime, filename: `layer-${index}.png`,
      }))
      const input: Message.WithParts = {
        info: { id: messageID, sessionID, role: "user", author: "user", agent: "coding", time: { created: 1 },
          model: { providerID: openAIModel.providerID, modelID: openAIModel.id } },
        parts: files,
      }
      const checks: string[] = []
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      AttachmentStore.TestHooks.afterVerifiedBlobStat = ({ name }) => { checks.push(name) }
      try {
        for (const history of [[input, tool], [tool, input]]) {
          checks.length = 0
          const result = await Message.toModelProjection(history, openAIModel)
          const user = result.messages.find(m => m.role === "user")
          expect(user?.content).toMatchObject(files.flatMap(p => [
            { type: "file", filename: p.filename, mediaType: p.mime },
            { type: "text", text: expect.stringContaining(`Image "${p.filename}"; read/write: attachment:${p.id}/file/0`) },
          ]))
          const id = tool.parts[0]!.id
          expect(result.toolResults.get(id)?.result.output).toMatchObject({
            type: "content", value: [
              { type: "text", text: expect.stringContaining(`Tool attachment 1 "read.png" -> image 1; ref=${shared.url}`) },
              { type: "file", mediaType: shared.mime },
            ],
          })
          expect(checks.toSorted()).toEqual([draft, shared].map(ref => AttachmentStore.nameFromUrl(ref.url)!.name).sort())
        }
        const conflict = { ...files[2]!, mime: "image/jpeg" }
        await expect(Message.toModelProjection([{ ...input, parts: [files[0]!, conflict] }], openAIModel))
          .rejects.toThrow("attachment MIME does not match canonical metadata")
      } finally {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      }
    } })
  })

  test("history verifies a repeated tool image once per projection and binds each result to its own name", async () => {
    await using project = await memoryProject("image-history")
    await Instance.provide({ directory: project.path, fn: async () => {
      const bytes = await sharp({ create: { width: 24, height: 16, channels: 3, background: "#316194" } }).png().toBuffer()
      const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "source.png")
      const names = ["原稿.png", "copy.png"]
      const history = imageHistory(names.map(filename => ({ filename, ref })))
      const name = AttachmentStore.nameFromUrl(ref.url)!.name
      const checks: string[] = []
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      AttachmentStore.TestHooks.afterVerifiedBlobStat = ({ name }) => { checks.push(name) }
      try {
        for (const messages of [history, history.toReversed()]) {
          const projection = await Message.toModelProjection(messages, openAIModel)
          for (const [index, message] of history.entries()) {
            const id = message.parts[0]!.id
            const output = projection.toolResults.get(id)?.result.output
            if (output?.type !== "content" || output.value[0]?.type !== "text") throw new Error("Expected image receipt")
            expect(output.value).toHaveLength(2)
            expect(output.value[0].text).toContain(`Tool attachment 1 "${names[index]}" -> image 1; ref=${ref.url}`)
            expect(output.value[0].text).toContain(`read/write: attachment:${id}/result/0`)
            expect(output.value[1]).toMatchObject({
              type: "file", mediaType: ref.mime, data: { type: "data", data: bytes.toString("base64") },
            })
          }
        }
        expect(checks).toEqual([name, name])
        const direct = names.map(filename => ({
          role: "user" as const, content: [{ type: "file" as const, filename, mediaType: ref.mime, data: ref.url }],
        }))
        for (const messages of [direct, direct.toReversed()]) {
          checks.length = 0
          const projected = await ProviderTransform.message(messages, openAIModel)
          expect(projected.map(m => m.content)).toEqual(messages.map(m => [
            { ...m.content[0]!, data: bytes.toString("base64") },
          ]))
          expect(checks).toEqual([name])
        }
        await expect(ProviderTransform.message([...direct, {
          role: "user", content: [{ ...direct[0]!.content[0]!, mediaType: "image/jpeg" }],
        }], openAIModel)).rejects.toThrow("attachment MIME does not match canonical metadata")
        const damaged = Buffer.from(bytes)
        damaged[0] = 0
        await fs.writeFile(AttachmentStore.resolveAbsolute(Instance.project.id, name)!, damaged)
        await expect(Message.toModelProjection(history, openAIModel)).rejects.toThrow("attachment blob digest does not match canonical metadata")
        await expect(ProviderTransform.message(direct, openAIModel)).rejects.toThrow("attachment blob digest does not match canonical metadata")
      } finally {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      }
    } })
  }, 30_000)

  test("independent historical images overlap while output and validation failures retain input order", async () => {
    await using project = await memoryProject("concurrent-image-history")
    await Instance.provide({ directory: project.path, fn: async () => {
      const entries = await Promise.all(["#316194", "#c13d78", "#286128"].map(async (background, index) => {
        const bytes = await sharp({ create: { width: 24, height: 16, channels: 3, background } }).png().toBuffer()
        const filename = `asset-${index}.png`
        const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", filename)
        return { bytes, filename, ref, name: AttachmentStore.nameFromUrl(ref.url)!.name }
      }))
      const history = imageHistory(entries)
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      try {
        for (const fail of [false, true]) {
          const release = Promise.withResolvers<void>()
          const order: number[] = []
          const timer = setTimeout(() => release.reject(new Error("The independent reader was not admitted")), 10_000)
          try {
            AttachmentStore.TestHooks.afterVerifiedBlobStat = async ({ name }) => {
              const index = entries.findIndex(entry => entry.name === name)
              if (index === 0) await release.promise
              order.push(index)
              if (index === 1) release.resolve()
              if (fail && index < 2) throw new Error(`fault in ${entries[index]!.filename}`)
            }
            const projection = Message.toModelProjection(history, openAIModel)
            if (fail) {
              await expect(projection).rejects.toThrow("fault in asset-0.png")
            } else {
              const { toolResults } = await projection
              expect([...toolResults.values()].map(({ result }) => result.output)).toMatchObject(entries.map(entry => ({
                type: "content",
                value: [
                  { type: "text", text: expect.stringContaining(entry.filename) },
                  { type: "file", data: { type: "data", data: entry.bytes.toString("base64") } },
                ],
              })))
            }
            expect(order.filter(i => i < 2)).toEqual([1, 0])
            expect(order.toSorted()).toEqual([0, 1, 2])
          } finally {
            clearTimeout(timer)
          }
        }
      } finally {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      }
    } })
  }, 60_000)

  test("typed user files finish out of order and keep interleaved text, image notes and their tail", async () => {
    await using project = await memoryProject("interleaved-user-files")
    await Instance.provide({ directory: project.path, fn: async () => {
      const sessionID = Identifier.ascending("session"), messageID = Identifier.ascending("message")
      const text = (value: string) => ({
        type: "text" as const, id: Identifier.ascending("part"), sessionID, messageID, text: value,
      })
      const files = await Promise.all(["#1a438e", "#133451", "#633409"].map(async (background, i) => {
        const bytes = await sharp({ create: { width: 42, height: 13, channels: 3, background } }).png().toBuffer()
        const filename = "section-" + i + ".png"
        const { url, mime } = await AttachmentStore.write(Instance.project.id, bytes, "image/png", filename)
        return { type: "file" as const, id: Identifier.ascending("part"), messageID, sessionID, url, mime, filename }
      }))
      const input: Message.WithParts = {
        info: { id: messageID, sessionID, role: "user", author: "user", agent: "coding", time: { created: 1 },
          model: { providerID: openAIModel.providerID, modelID: openAIModel.id } },
        parts: [...files.flatMap((part, i) => [text("section " + i), part]), text("finish")],
      }
      const names = files.map(f => AttachmentStore.nameFromUrl(f.url)!.name)
      const release = Promise.withResolvers<void>()
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      const completed: string[] = []
      try {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = async ({ name }) => {
          if (name === names[0]) await withTimeout(release.promise, 10000, "concurrent user files")
          completed.push(name)
          if (name === names[2]) release.resolve()
        }
        const projection = await Message.toModelProjection([input], openAIModel)
        expect(completed.filter(name => name !== names[1])).toEqual([names[2], names[0]])
        expect(projection.lastUserID).toBe(messageID)
        expect(projection.messages[0]?.content).toMatchObject([
          ...files.flatMap((file, i) => [
            { type: "text", text: "section " + i },
            { type: "file", mediaType: file.mime, filename: file.filename },
            { type: "text", text: expect.stringContaining("attachment:" + file.id + "/file/0") },
          ]),
          { type: "text", text: "finish" },
        ])
      } finally {
        release.resolve()
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      }
    } })
  }, 30_000)

  test("wide results bound active originals and keep queued files accessible to independent readers", async () => {
    await using project = await memoryProject("wide-tool-images")
    await Instance.provide({ directory: project.path, fn: async () => {
      const projectID = Instance.project.id
      const entries = await Promise.all(Array.from({ length: PROJECTION_INPUT_LIMIT + 3 }, async (_, i) => {
        const bytes = await sharp({ create: {
          width: 24, height: 16, channels: 3, background: { r: 32 + i, g: 66, b: 139 },
        } }).png().toBuffer()
        const ref = await AttachmentStore.write(projectID, bytes, "image/png", `art-${i}.png`)
        return { ref, name: AttachmentStore.nameFromUrl(ref.url)!.name, data: bytes.toString("base64") }
      }))
      const refs = entries.map(entry => entry.ref)
      const expected = entries.map(entry => entry.data)
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      for (const mode of ["live", "direct"] as const) {
        const entered = new Set<string>()
        const full = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        AttachmentStore.TestHooks.afterVerifiedBlobStat = async ({ name }) => {
          entered.add(name)
          if (entered.size === PROJECTION_INPUT_LIMIT) full.resolve()
          await resume.promise
        }
        const pending = mode === "live"
          ? Message.toolResultToModelOutput({ attachments: refs }, openAIModel)
          : ProviderTransform.message([{ role: "user", content: refs.map(ref => ({
              type: "file" as const, data: ref.url, mediaType: ref.mime,
            })) }], openAIModel)
        try {
          await withTimeout(full.promise, 5_000, "active image reads")
          for (const { name, ref } of entries) {
            if (entered.has(name)) continue
            const observed = await AttachmentStore.readReference(projectID, name, AbortSignal.timeout(5_000))
            expect(observed.url).toBe(ref.url)
          }
          expect(entered.size).toBe(PROJECTION_INPUT_LIMIT)
        } finally {
          resume.resolve()
          await pending.finally(() => { AttachmentStore.TestHooks.afterVerifiedBlobStat = previous })
        }
        const output = await pending
        if (Array.isArray(output)) {
          expect(output[0]?.content).toMatchObject(expected.map(data => ({ type: "file", data })))
        } else {
          expect(output).toMatchObject({ type: "content", value: [
            { type: "text" }, ...expected.map(data => ({ type: "file", data: { type: "data", data } })),
          ] })
        }
      }
    } })
  }, 30_000)

  test("corrupt original ends sibling lock waits across repeated history, live results and direct files", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const projectID = Instance.project.id
      const bytes = await sharp({ create: { width: 32, height: 24, channels: 3, background: "#226699" } }).png().toBuffer()
      const locked = await AttachmentStore.write(projectID, bytes, "image/png", "locked.png")
      const original = await sharp({ create: { width: 32, height: 24, channels: 3, background: "#338855" } }).png().toBuffer()
      const other = await AttachmentStore.write(projectID, original, "image/png", "second.png")
      const pathOf = (ref: AttachmentStore.Reference) =>
        AttachmentStore.resolveAbsolute(projectID, AttachmentStore.nameFromUrl(ref.url)!.name)!
      const damaged = Buffer.from(original)
      damaged[0] = 0
      await fs.writeFile(pathOf(other), damaged)
      const owner = new AbortController()
      const history = imageHistory([locked, other, locked].map(ref => ({ ref, filename: ref.filename! })))
      const replay = () => Message.toModelProjection(history, openAIModel, { signal: owner.signal })
      const blocked = [locked]
      while (blocked.length < PROJECTION_INPUT_LIMIT) {
        const data = await sharp({ create: {
          width: 32 + blocked.length, height: 24, channels: 3, background: "#226699",
        } }).png().toBuffer()
        blocked.push(await AttachmentStore.write(projectID, data, "image/png", `busy-${blocked.length}.png`))
      }
      const releases: Array<() => Promise<void>> = []
      try {
        for (const ref of blocked) releases.push(await acquireProcessLock(pathOf(ref), { realpath: false }))
        const refs = [...blocked, other]
        const failure = `attachment blob digest does not match canonical metadata: ${other.url}`
        await expect(withTimeout(replay(), 5_000, "historical images")).rejects.toThrow(failure)
        const sessionID = Identifier.ascending("session"), messageID = Identifier.ascending("message")
        const user = Message.toModelMessages([{
          info: { id: messageID, sessionID, role: "user", author: "user", agent: "coding", time: { created: 1 },
            model: { providerID: openAIModel.providerID, modelID: openAIModel.id } },
          parts: [locked, other].map(({ url, mime, filename }) => ({
            type: "file" as const, id: Identifier.ascending("part"), sessionID, messageID, url, mime, filename,
          })),
        }], openAIModel)
        await expect(withTimeout(user, 5_000, "typed user images")).rejects.toThrow(failure)
        await expect(withTimeout(Message.toolResultToModelOutput({ attachments: refs }, openAIModel),
          5_000, "live images")).rejects.toThrow(failure)
        const direct = ProviderTransform.message([{ role: "user", content: refs.map(ref => ({
          type: "file" as const, data: ref.url, mediaType: ref.mime,
        })) }], openAIModel, owner.signal)
        await expect(withTimeout(direct, 5_000, "direct images")).rejects.toThrow(failure)
      } finally {
        await Promise.all(releases.map(release => release()))
      }
      await AttachmentStore.write(projectID, original, other.mime, other.filename)
      const { toolResults } = await replay()
      expect([...toolResults.values()].map(({ result }) => result.output)).toMatchObject(
        [bytes, original, bytes].map(image => ({ type: "content", value: [
          { type: "text" }, { type: "file", data: { type: "data", data: image.toString("base64") } },
        ] })),
      )
    } })
  }, 30_000)

  test("stopping an image replay withdraws a blocked reader and permits an independent retry", async () => {
    await using project = await memoryProject("cancel-image-history")
    await Instance.provide({ directory: project.path, fn: async () => {
      const entries = await Promise.all(["#428063", "#842285"].map(async (background, index) => {
        const bytes = await sharp({ create: { width: 24, height: 16, channels: 3, background } }).png().toBuffer()
        const filename = `frame-${index}.png`
        const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", filename)
        return { filename, ref, bytes, name: AttachmentStore.nameFromUrl(ref.url)!.name }
      }))
      const history = imageHistory(entries)
      const owner = new AbortController()
      const reason = { source: "stop one replay" }
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      const release = await acquireProcessLock(AttachmentStore.resolveAbsolute(Instance.project.id, entries[0]!.name)!, { realpath: false })
      // A sibling reaches its own reader while the first file is locked.
      // The projection must settle under the owner's reason before unlock.
      const deadline = Promise.withResolvers<never>()
      const timeout = setTimeout(() => deadline.reject(new Error("Replay still waiting for the held lock")), 10_000)
      try {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = ({ name }) => {
          if (name === entries[1]!.name) owner.abort(reason)
        }
        const projection = Message.toModelProjection(history, openAIModel, { signal: owner.signal })
        await expect(Promise.race([projection, deadline.promise])).rejects.toBe(reason)
        const { toolResults } = await Message.toModelProjection(history.slice(1), openAIModel)
        expect([...toolResults.keys()]).toEqual([history[1]!.parts[0]!.id])
      } finally {
        clearTimeout(timeout)
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
        await release()
      }
      const { toolResults } = await Message.toModelProjection(history, openAIModel)
      expect([...toolResults.values()].map(({ result }) => result.output)).toMatchObject(entries.map(entry => ({
        type: "content",
        value: [
          { type: "text", text: expect.stringContaining(entry.filename) },
          { type: "file", data: { type: "data", data: entry.bytes.toString("base64") } },
        ],
      })))
    } })
  }, 60_000)

  test("binds shared decode failures to each current attachment name", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      const ref = await AttachmentStore.write(Instance.project.id, Buffer.from("broken"), "image/png", "broken.png")
      const names = ["left.png", "right.png"]
      const result = await Message.toolResultToModelOutput({
        attachments: names.map((filename) => ({ ...ref, filename })),
      }, openAIModel)
      if (result.type !== "text") throw new Error("Expected text-only diagnostics for all-invalid images")
      const diagnostics: string[] | null = result.value.match(/Image unavailable: "[^"]+"/g)
      expect(diagnostics).toEqual(names.map((name) => `Image unavailable: "${name}"`))
    } })
  })

  test("replays ordered image pixels and current labels, then verifies a damaged and repaired original", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      const project = Instance.project.id
      const publish = async (background: string) => {
        const bytes = await sharp({ create: { width: 1800, height: 900, channels: 3, background } }).png().toBuffer()
        const ref = await AttachmentStore.write(project, bytes, "image/png", "ticket.png")
        return { ref, bytes }
      }
      const first = await publish("#1950ab")
      const second = await publish("#c41054")
      const projectImages = async (filename: string) => {
        const output = await Message.toolResultToModelOutput({
          attachments: [{ ...first.ref, filename }, second.ref, { ...first.ref, filename }],
        }, openAIModel)
        if (output.type !== "content") throw new Error("Expected tool media")
        const [note, ...images] = output.value
        if (note?.type !== "text") throw new Error("Expected image resize notes")
        expect(note.text).toContain(`Tool attachment 1 "${filename}" -> image 1; ref=${first.ref.url}; upright 1800x900 px; sent 1448x724`)
        expect(note.text).toContain(`Tool attachment 2 "ticket.png" -> image 2; ref=${second.ref.url}; upright 1800x900 px; sent 1448x724`)
        expect(note.text).toContain(`Tool attachment 3 "${filename}" -> image 1; ref=${first.ref.url}; upright 1800x900 px; sent 1448x724`)
        const pixels = await Promise.all(images.map(async (image) => {
          if (image.type !== "file" || image.data.type !== "data" || typeof image.data.data !== "string") {
            throw new Error("Expected file image")
          }
          const pixel = await sharp(Buffer.from(image.data.data, "base64")).resize(1, 1).removeAlpha().raw().toBuffer()
          return [...pixel]
        }))
        expect(pixels).toHaveLength(2)
        return Array.from(note.text.matchAll(/-> image (\d+);/g), match => pixels[Number(match[1]) - 1])
      }
      const expected = [[25, 80, 171], [196, 16, 84], [25, 80, 171]]
      expect(await Promise.all([projectImages("ticket.png"), projectImages("ticket.png")])).toEqual([expected, expected])
      expect(await projectImages("renamed.png")).toEqual(expected)
      const located = AttachmentStore.nameFromUrl(first.ref.url)!
      const path = AttachmentStore.resolveAbsolute(project, located.name)!
      const damaged = Buffer.from(first.bytes)
      damaged[0] = 0
      await fs.writeFile(path, damaged)
      await expect(projectImages("ticket.png")).rejects.toThrow("attachment blob digest does not match canonical metadata")
      await AttachmentStore.write(project, first.bytes, first.ref.mime, "ticket.png")
      expect(await projectImages("ticket.png")).toEqual(expected)
    } })
  }, 30_000)

  test.each([
    ["application/octet-stream", "日志 #14 [原件]+%20.jsonl"],
    ["application/octet-stream", "记录 #15 [对照]+%20.NDJSON"],
    ["application/jsonl", "records.data"],
    ["APPLICATION/X-NDJSON; charset=UTF-8", "records.data"],
  ])("projects original JSON Lines %s/%s as tool text and canonical user references", async (mime, filename) => {
    const text = '{"id":"9007199254746001","note":"CAFÉ-Ω 中文 # [] + %20"}\r\n{"phase":"READY","amount":"6.60"}\r\n'
    const bytes = Buffer.from(text)
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      const reference = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
      for (const url of [reference.url, `data:${mime.trim()};base64,${bytes.toString("base64")}`]) {
        const output = await Message.toolResultToModelOutput({ attachments: [{ mime, filename, url }] }, openAIModel)
        expect(output.type).toBe("text")
        if (output.type !== "text") throw new Error(`Expected original text output, received ${output.type}`)
        expect(output.value.slice(output.value.indexOf("\n") + 1)).toBe(text)
      }
      expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: reference.url, mime })).toEqual({ reference, bytes })
      const sessionID = Identifier.ascending("session"), messageID = Identifier.ascending("message")
      const messages = await Message.toModelMessages([{ info: {
        id: messageID, sessionID, role: "user", author: "user", time: { created: Date.now() }, agent: "coding",
        model: { providerID: openAIModel.providerID, modelID: openAIModel.id },
      }, parts: [{ id: Identifier.ascending("part"), messageID, sessionID, type: "file", mime, filename, url: reference.url }] }], openAIModel)
      expect(messages[0]).toEqual({ role: "user", content: [{ type: "text", text: `[Attached ${mime}: ${filename} (${reference.url})]` }] })
    } })
  })

  test("projects declared image resources as prepared user and tool image pixels", async () => {
    const vector = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="#1f61b7"/></svg>')
    const png = await sharp(vector).png().toBuffer()
    const mimes = ["image/png", "IMAGE/PNG", "image/png; profile=srgb", "image/svg+xml", "Image/SVG+XML; charset=utf-8"]
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      const sessionID = Identifier.ascending("session"), messageID = Identifier.ascending("message")
      const parts: Message.FilePart[] = []
      for (let index = 0; index < mimes.length; index++) {
        const mime = mimes[index], bytes = index < 3 ? png : vector, filename = `declared.image${index}`
        const reference = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
        parts.push({ id: Identifier.ascending("part"), sessionID, messageID, type: "file", mime, filename, url: reference.url })
        const output = await Message.toolResultToModelOutput({ attachments: [{ mime, filename, url: reference.url }] }, openAIModel)
        expect(output.type).toBe("content")
        if (output.type !== "content") throw new Error(`Expected typed tool content, received ${output.type}`)
        const image = output.value.find((part) => part.type === "file")
        expect(image).toMatchObject({ type: "file", mediaType: "image/png" })
        if (image?.type !== "file" || image.data.type !== "data" || typeof image.data.data !== "string") {
          throw new Error("Expected prepared tool image")
        }
        expect(await sharp(Buffer.from(image.data.data, "base64")).removeAlpha().raw().toBuffer()).toEqual(Buffer.from([31,97,183,31,97,183,31,97,183,31,97,183]))
        expect((await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: reference.url, mime })).bytes).toEqual(bytes)
      }
      const input = await Message.toModelMessages([{ info: {
        id: messageID, sessionID, role: "user", author: "user", time: { created: Date.now() }, agent: "coding",
        model: { providerID: openAIModel.providerID, modelID: openAIModel.id },
      }, parts }], openAIModel)
      expect(input[0].role).toBe("user")
      if (typeof input[0].content === "string") throw new Error("Expected typed user content")
      const files = input[0].content.filter((part) => part.type === "file")
      expect(files.map((file) => ({ mediaType: file.mediaType, filename: file.filename }))).toEqual(
        parts.map((part) => ({ mediaType: "image/png", filename: part.filename })),
      )
      for (const file of files) {
        const dataUrl = String((file.data as { type: "url"; url: URL }).url)
        expect(file.data).toMatchObject({ type: "url" })
        expect(dataUrl.slice(0, dataUrl.indexOf(","))).toBe("data:image/png;base64")
        const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64")
        expect(await sharp(bytes).removeAlpha().raw().toBuffer()).toEqual(Buffer.from([31,97,183,31,97,183,31,97,183,31,97,183]))
      }
    } })
  })

  test.each([
    ["IMAGE/PNG; profile=srgb", "declared.png", "image"],
    ["APPLICATION/PDF; version=1.7", "declared.pdf", "pdf"],
    ["Audio/WAV; codecs=1", "declared.wav", "audio"],
    ["VIDEO/MP4; codecs=avc1", "declared.mp4", "video"],
  ])("projects unsupported %s input as the explicit capability error", async (mediaType, filename, modality) => {
    const model = { ...openAIModel, capabilities: { ...openAIModel.capabilities, input: { text: true, image: false, pdf: false, audio: false, video: false } } }
    const output = await ProviderTransform.message([{ role: "user", content: [{ type: "file", mediaType, data: Buffer.from([1]), filename }] }], model)
    expect(output).toEqual([{ role: "user", content: [{ type: "text", text: `ERROR: Cannot read "${filename}" (this model does not support ${modality} input). Inform the user.` }] }])
  })

  test.each(["text/plain; charset=x-owned-unsupported", "application/x-ndjson; charset=x-owned-unsupported"])("reports %s as the explicit decoding error", async (mime) => {
    const url = `data:${mime};base64,${Buffer.from("Original source").toString("base64")}`
    await expect(Message.toolResultToModelOutput({ attachments: [{ mime, url }] }, openAIModel))
      .rejects.toMatchObject({ name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "x-owned-unsupported" })
  })

  test.each(["inline", "persisted"])("projects declared encodings from %s original tool resources", async (storage) => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      for (const [mime, bytes, expected] of [
        ['text/plain; charset="windows-1252"', Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80]), "Café €"],
        ["text/plain; charset=gb18030", Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), "中文"],
        ["application/schema+json; charset=utf-16be", Buffer.from('{"note":"中文"}', "utf16le").swap16(), '{"note":"中文"}'],
      ] as const) {
        const filename = "declared.txt"
        const url = storage === "persisted"
          ? (await AttachmentStore.write(Instance.project.id, bytes, mime, filename)).url
          : `data:${mime};base64,${bytes.toString("base64")}`
        const output = await Message.toolResultToModelOutput({ attachments: [{ mime, filename, url }] }, openAIModel)
        expect(output.type).toBe("text")
        if (output.type !== "text") throw new Error(`Expected text output, received ${output.type}`)
        expect(output.value.slice(output.value.indexOf("\n") + 1)).toBe(expected)
      }
    } })
  })

  test.each(["inline", "persisted"])(
    "projects the complete UTF-8 prefix of a large %s text attachment",
    async (storage) => {
      const body = "x" + "文".repeat(MAX_TEXT_DECODE_BYTES)
      const bytes = Buffer.from(body)
      const expected =
        "x" +
        "文".repeat(Math.floor((MAX_TEXT_DECODE_BYTES - 1) / 3)) +
        `\n\n[... truncated — file exceeds ${MAX_TEXT_DECODE_BYTES / 1024}KB limit ...]`
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const url =
            storage === "persisted"
              ? (await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "long.txt")).url
              : `data:text/plain;base64,${bytes.toString("base64")}`
          const output = await Message.toolResultToModelOutput(
            { attachments: [{ mime: "text/plain", filename: "long.txt", url }] },
            openAIModel,
          )
          expect(output.type).toBe("text")
          if (output.type !== "text") throw new Error(`Expected text output, received ${output.type}`)
          const decoded = output.value.slice(output.value.indexOf("\n") + 1)
          console.log(
            "Attachment prefix observation",
            JSON.stringify({ storage, tail: decoded.slice(-90), bytes: Buffer.byteLength(decoded) }),
          )
          expect(Buffer.compare(Buffer.from(decoded), Buffer.from(expected))).toBe(0)
        },
      })
    },
  )

  test.each([
    ["application/schema+json", "schema.json"],
    ["application/problem+json; charset=utf-8", "problem.json"],
    ["application/atom+xml", "feed.xml"],
  ])("classifies structured text MIME %s as decodable", (mime, filename) => {
    expect(isDecodableText(mime, filename)).toBe(true)
  })

  test("replays a persisted structured JSON attachment as readable text", async () => {
    const schema = JSON.stringify({ type: "object", required: ["label"] })
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const reference = await AttachmentStore.write(
          Instance.project.id,
          Buffer.from(schema),
          "application/schema+json",
          "schema.json",
        )
        const output = await Message.toolResultToModelOutput(
          {
            toolCallId: "call_schema",
            output: {
              text: "Data audit completed.",
              attachments: [
                {
                  mime: "application/schema+json",
                  filename: "schema.json",
                  url: reference.url,
                },
              ],
            },
          },
          openAIModel,
        )

        expect(output.type).toBe("text")
        if (output.type !== "text") throw new Error(`Expected text output, received ${output.type}`)
        expect(output.value).toContain("Tool-result text attachment: schema.json")
        expect(output.value).toContain("mime=application/schema+json")
        expect(output.value).toContain(`ref=${reference.url}`)
        expect(output.value).toContain(`sha256=${reference.sha}`)
        expect(output.value).toContain(schema)
      },
    })
  })

  test.each(["application/csv", "application/x-iif", "application/vnd.google-apps.spreadsheet"])(
    "retains documented OpenAI typed-file transport for %s",
    (mime) => {
      expect(ProviderTransform.toolResultAttachmentTransport(openAIModel, mime)).toEqual({
        contentType: "file-data",
        adapter: "openai-responses",
      })
    },
  )

  test.each(["application/pdf", "APPLICATION/PDF; version=1.7"])("projects %s bytes through the typed-file transport", async (mime) => {
    const bytes = Buffer.from("%PDF-1.7\nfixture")
    const output = await Message.toolResultToModelOutput(
      {
        text: "Report generated.",
        attachments: [
          {
            mime,
            filename: "report.pdf",
            url: `data:${mime};base64,${bytes.toString("base64")}`,
          },
        ],
      },
      openAIModel,
    )

    expect(output).toEqual({
      type: "content",
      value: [
        { type: "text", text: "Report generated." },
        {
          type: "file",
          mediaType: "application/pdf",
          data: { type: "data", data: bytes.toString("base64") },
          filename: "report.pdf",
        },
      ],
    })
    expect(ProviderTransform.toolResultAttachmentTransport(openAIModel, mime)).toEqual({
      contentType: "file-data",
      adapter: "openai-responses",
    })
  })

  test.each([
    ["slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["table.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["brief.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ])("budgets %s as a native document while preserving delivered bytes and ordinary tool data", async (filename, mime) => {
    const data = Buffer.alloc(768_000, 42).toString("base64")
    const output = await Message.toolResultToModelOutput({
      text: "Original ready",
      attachments: [{ mime, filename, url: `data:${mime};base64,${data}` }],
    }, openAIModel)
    if (output.type !== "content") throw new Error("Expected typed document content")
    const file = { type: "file", mediaType: mime, filename, data: { type: "data", data } } as const
    expect(output.value[1]).toEqual(file)
    const budget = RequestBudget.estimate({ messages: [{
      role: "tool", content: [{ type: "tool-result", toolCallId: "delivered", toolName: "work_artifact_deliver", output }],
    }] })
    expect(budget.mediaCounts.file).toBe(1)
    expect(budget.mediaTokensEst).toBe(3_200)
    expect(budget.totalTokensEst).toBeLessThan(4_000)
    const literal = RequestBudget.estimateModelMessagePayload([{
      role: "assistant", content: [{ type: "tool-call", toolCallId: "save", toolName: "write", input: file }],
    }])
    expect(literal.messagePayloadChars).toBeGreaterThan(data.length)
  })

  test("projects a real zero-byte CSV attachment with its exact byte count and original result", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const reference = await AttachmentStore.write(Instance.project.id, Buffer.alloc(0), "text/csv", "empty.csv")
        const output = await Message.toolResultToModelOutput(
          { text: "Zero-row export completed.", attachments: [reference] },
          openAIModel,
        )
        expect(output).toEqual({
          type: "text",
          value: `Zero-row export completed.\n\n[Tool-result text attachment: empty.csv; mime=text/csv; ref=${reference.url}; sha256=${reference.sha}; bytes=0]\n`,
        })
      },
    })
  })

  test("projects a stored audio reference and the explicit Provider transport limitation", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const bytes = Buffer.from(
          "UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YRAAAAAAAAAAAAAAAAAAAAAAAAAA",
          "base64",
        )
        const reference = await AttachmentStore.write(Instance.project.id, bytes, "audio/wav", "public.wav")
        const audioModel = {
          ...openAIModel,
          capabilities: { ...openAIModel.capabilities, input: { ...openAIModel.capabilities.input, audio: true } },
        }
        const reason = "provider openai adapter @ai-sdk/openai has no verified file-data transport for MIME audio/wav"
        expect(ProviderTransform.toolResultAttachmentTransport(audioModel, "audio/wav")).toEqual({
          contentType: "unsupported",
          reason,
        })
        expect(
          await Message.toolResultToModelOutput(
            { text: "Public audio generated.", attachments: [reference] },
            audioModel,
          ),
        ).toEqual({
          type: "text",
          value: `Public audio generated.\n\nAttachments remain tool-owned evidence because this provider transport cannot send them as typed tool results:\n- audio/wav; ref=${reference.url}; sha256=${reference.sha}; bytes=60; reason=${reason}`,
        })
      },
    })
  })
})


test("generic TSV originals project as full tool text and an admitted text artifact source", async () => {
  await using tmp = await tmpdir({ git: true })
  await Instance.provide({ directory: tmp.path, fn: async () => {
    const text = 'id\tamount\tnote\r\n9007199254751301\t39.90\t"CAFÉ-Ω 中文\t原件"\r\n'
    const bytes = Buffer.from(text), mime = "application/octet-stream", filename = "明细 #27 [原件]+%20.TSV"
    const source = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
    const output = await Message.toolResultToModelOutput({ attachments: [{ mime, filename, url: source.url }] }, openAIModel)
    expect(output.type).toBe("text")
    if (output.type !== "text") throw new Error(`Expected full text output, received ${output.type}`)
    expect(output.value.slice(output.value.indexOf("\n") + 1)).toBe(text)
    const artifact = { schemaVersion: "1", title: "TSV原件", renderer: "file-preview@1", kind: "text", source } as const
    expect(InteractiveArtifactFilePreview.parse(artifact)).toEqual(artifact)
    expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: source.url, mime })).toEqual({ reference: source, bytes })
  } })
})

describe("DeepSeek OpenAI-compatible multipart tool-result image transport", () => {
  const deepseekFlashModel = {
    ...openAIModel,
    id: "deepseek-flash",
    providerID: "deepseek",
    api: {
      id: "deepseek-flash",
      url: "https://api.deepseek.com",
      npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" as const,
    },
    name: "DeepSeek V4.1 Flash",
    family: "deepseek",
    capabilities: {
      ...openAIModel.capabilities,
      interleaved: true,
      input: { text: true, image: true, audio: false, video: false, pdf: false },
    },
  } satisfies Provider.Model

  test("projects PNG tool screenshots as image-data for official DeepSeek Flash and preserves unsupported contracts for text-only or custom-proxy routes", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        expect(ProviderTransform.toolResultAttachmentTransport(deepseekFlashModel, "image/png")).toEqual({
          contentType: "image-data",
          adapter: "native",
        })

        const png = await sharp({ create: { width: 12, height: 8, channels: 3, background: "#1e3a8a" } }).png().toBuffer()
        const ref = await AttachmentStore.write(Instance.project.id, png, "image/png", "canvas.png")
        const output = await Message.toolResultToModelOutput(
          { text: "Viewport captured.", attachments: [ref] },
          deepseekFlashModel,
          "browser_observe",
        )
        expect(output.type).toBe("content")
        if (output.type !== "content") throw new Error(`Expected content output, received ${output.type}`)
        expect(output.value.map((part) => part.type)).toEqual(["text", "file"])
        const img = output.value[1]
        if (img?.type !== "file" || img.data.type !== "data" || typeof img.data.data !== "string") {
          throw new Error("Expected file image part")
        }
        expect(img.mediaType).toBe("image/png")
        expect(img.data.data).toBe(png.toString("base64"))

        const deepseekProModel = {
          ...deepseekFlashModel,
          id: "deepseek-v4-pro",
          api: { ...deepseekFlashModel.api, id: "deepseek-v4-pro" },
          capabilities: {
            ...deepseekFlashModel.capabilities,
            input: { ...deepseekFlashModel.capabilities.input, image: false },
          },
        } satisfies Provider.Model
        expect(ProviderTransform.toolResultAttachmentTransport(deepseekProModel, "image/png")).toEqual({
          contentType: "unsupported",
          reason: "model deepseek-v4-pro does not declare image input capability",
        })

        const customProxyModel = {
          ...deepseekFlashModel,
          api: { ...deepseekFlashModel.api, url: "https://proxy.example.invalid/v1" },
        } satisfies Provider.Model
        expect(ProviderTransform.toolResultAttachmentTransport(customProxyModel, "image/png")).toEqual({
          contentType: "unsupported",
          reason: "provider adapter @ai-sdk/openai-compatible has no verified typed image tool-result transport",
        })
      },
    })
  })

  test("serializes role=tool image_url parts via @ai-sdk/openai-compatible supportsMultiPartToolContent for official DeepSeek Flash", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        let capturedBody = ""
        const sse = [
          `data: ${JSON.stringify({ id: "chatcmpl-test", object: "chat.completion.chunk", created: 1, model: "deepseek-flash", choices: [{ index: 0, delta: { role: "assistant", content: "DS-41F" }, finish_reason: "stop" }] })}`,
          "data: [DONE]",
          "",
        ].join("\n\n")

        const config = Config.Info.parse({
          provider: {
            deepseek: {
              api: "https://api.deepseek.com",
              npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" as const,
              options: {
                apiKey: "test-deepseek-key",
                fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
                  capturedBody = typeof init?.body === "string" ? init.body : ""
                  return new Response(sse, {
                    status: 200,
                    headers: { "content-type": "text/event-stream" },
                  })
                },
              },
              models: {
                "deepseek-flash": {
                  id: "deepseek-flash",
                  name: "DeepSeek V4.1 Flash",
                  attachment: true,
                  tool_call: true,
                  reasoning: true,
                  interleaved: true,
                  modalities: { input: ["text", "image"], output: ["text"] },
                  limit: { context: 1_000_000, output: 393_216 },
                },
              },
            },
          },
        })

        const model = await Provider.getModel("deepseek", "deepseek-flash", { config })
        expect(ProviderTransform.toolResultAttachmentTransport(model, "image/png")).toEqual({
          contentType: "image-data",
          adapter: "native",
        })

        const language = await Provider.getLanguage(model, { config })
        const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#2563eb" } }).png().toBuffer()
        const b64 = png.toString("base64")
        const stream = streamText({
          model: language,
          abortSignal: new AbortController().signal,
          messages: [
            { role: "user", content: "Read the code in the screenshot." },
            {
              role: "assistant",
              content: [{ type: "tool-call", toolCallId: "call_1", toolName: "browser_observe", input: {} }],
              providerOptions: { openaiCompatible: { reasoning_content: "Observing screenshot." } },
            },
            {
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: "call_1",
                  toolName: "browser_observe",
                  output: {
                    type: "content",
                    value: [
                      { type: "text", text: "Snapshot captured." },
                      { type: "file", mediaType: "image/png", data: { type: "data", data: b64 } },
                    ],
                  },
                },
              ],
            },
          ],
        })
        let reply = ""
        for await (const part of stream.fullStream) {
          if (part.type === "text-delta") reply += part.text
        }
        expect(reply).toBe("DS-41F")

        const wire = JSON.parse(capturedBody) as {
          messages: Array<{ role: string; content: unknown }>
        }
        const toolMessage = wire.messages.find((msg) => msg.role === "tool")
        expect(Array.isArray(toolMessage?.content)).toBe(true)
        const parts = toolMessage?.content as Array<Record<string, unknown>>
        expect(parts.map((part) => part.type)).toEqual(["text", "image_url"])
        expect(parts[1]).toEqual({
          type: "image_url",
          image_url: { url: `data:image/png;base64,${b64}` },
        })

        const proxyConfig = Config.Info.parse({
          provider: {
            deepseek: {
              ...config.provider?.deepseek,
              options: {
                apiKey: "test-deepseek-key",
                baseURL: "https://proxy.example.invalid/v1",
              },
            },
          },
        })
        const proxyModel = await Provider.getModel("deepseek", "deepseek-flash", { config: proxyConfig })
        expect(proxyModel.api.url).toBe("https://proxy.example.invalid/v1")
        expect(ProviderTransform.toolResultAttachmentTransport(proxyModel, "image/png")).toEqual({
          contentType: "unsupported",
          reason: "provider adapter @ai-sdk/openai-compatible has no verified typed image tool-result transport",
        })
      },
    })
  })
})
