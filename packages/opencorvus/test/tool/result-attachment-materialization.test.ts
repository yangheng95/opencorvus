import { describe, expect, test } from "bun:test"
import sharp from "sharp"
import { tmpdir } from "../fixture/fixture"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { AttachmentStore } from "../../src/storage/attachment-store"
import {
  cloneToolInputForPersistence,
  materializeToolResultInlineAttachments,
} from "../../src/tool/result-attachment-materialization"

describe("tool result attachment materialization", () => {
  test("replaces real inline output bytes with one content-addressed reference", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const bytes = Buffer.from('{"fixture":"real tool output"}')
        const dataUrl = `data:application/json;base64,${bytes.toString("base64")}`
        const result = await materializeToolResultInlineAttachments({
          projectID: Instance.project.id,
          value: { output: `prefix ${dataUrl} suffix`, metadata: { output: dataUrl } },
        })

        const reference = result.metadata.output
        expect(result.output).toBe(`prefix ${reference} suffix`)
        expect(reference).toStartWith(`/attachment/${Instance.project.id}/`)
        const name = reference.slice(reference.lastIndexOf("/") + 1)
        expect(await AttachmentStore.read(Instance.project.id, name)).toEqual(bytes)
      },
    })
  })

  test("user input retains data URL literals while context and metadata require stored references", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant" })
        const { id: messageID } = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
          model: { providerID: "local", modelID: "attachment" }, time: { created: Date.now() },
        })
        const id = Identifier.ascending("part")
        const prefix = "data:text/plain;base64, then "
        const payload = "data:text/plain;base64,SGVsbG8="
        const literal = { type: "text" as const, id: Identifier.ascending("part"), sessionID, messageID, text: prefix + payload }
        await Session.updatePart(literal)
        const command = `Show the source: const sample = "${payload}"`
        await Session.updatePartData({ partID: literal.id, data: {
          type: "text", kind: "user_content", source: "user", text: command,
        } })
        await expect(Session.updatePartData({ partID: literal.id, data: {
          type: "text", kind: "user_content", source: "user", text: command, metadata: { receipt: payload },
        } })).rejects.toMatchObject({ name: "InlineBase64InPartError", partID: literal.id })
        const part = { type: "text" as const, kind: "context" as const, source: "system" as const,
          id, sessionID, messageID, text: prefix + payload }
        await expect(Session.updatePart(part)).rejects.toMatchObject({ name: "InlineBase64InPartError", partID: id })

        const projectID = Instance.project.id
        const { text } = await materializeToolResultInlineAttachments({ projectID, value: part })
        await Session.updatePart({ ...part, text })
        const stored = (await Session.messages({ sessionID }))[0]!.parts
        expect(stored.find(item => item.id === literal.id)).toMatchObject({ source: "user", kind: "user_content", text: command })
        expect(stored.find(item => item.id === id)).toMatchObject({ source: "system", kind: "context", text })
        expect(text).toStartWith(prefix + `/attachment/${projectID}/`)
        const name = AttachmentStore.nameFromUrl(text.slice(prefix.length))!.name
        expect(await AttachmentStore.read(projectID, name)).toEqual(Buffer.from("Hello"))
      },
    })
  })

  test("keeps default text and explicit attachment validation distinct from malformed prose", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      const projectID = Instance.project.id
      const hello = "data:;base64,SGVsbG8="
      const bad = "data:text/plain;base64,AB=="
      const note = "inline_binary_omitted(kind=data_url offset=0 media=text/plain payload_chars=4)"
      const value = await materializeToolResultInlineAttachments({
        projectID,
        value: {
          output: `${bad} after ${hello}`,
          metadata: { diagnostic: [bad] },
          attachments: [{ type: "file", mime: "TEXT/PLAIN", url: hello }],
        },
        owner: { sessionID: Identifier.ascending("session"), messageID: Identifier.ascending("message") },
      })
      const { url } = AttachmentStore.describe(projectID, Buffer.from("Hello"), "text/plain").reference
      expect(value).toEqual({ output: `${note} after ${url}`, metadata: { diagnostic: [note] },
        attachments: [{ type: "file", mime: "text/plain", url }] })
      expect((await AttachmentStore.readVerifiedReference({ projectID, url, mime: value.attachments[0]!.mime })).bytes)
        .toEqual(Buffer.from("Hello"))
      await expect(materializeToolResultInlineAttachments({
        projectID, value: { output: bad, attachments: [{ mime: "text/plain", url: bad }] },
      })).rejects.toThrow("materializeToolResultInlineAttachments: invalid base64 payload")
      await expect(materializeToolResultInlineAttachments({
        projectID, value: { mime: "image/png", url: hello },
      })).rejects.toThrow("Tool result attachment MIME image/png does not match its inline data URL media type")
      await expect(materializeToolResultInlineAttachments({
        projectID: "prj_missing", value: { output: hello },
      })).rejects.toThrow("AttachmentStore.write: unknown project prj_missing")
    } })
  })

  test("a structured attachment requires a single complete data URL", async () => {
    const url = "data:text/plain;base64, then data:text/plain;base64,SGVsbG8="
    await expect(materializeToolResultInlineAttachments({
      projectID: "project-source-text", value: { mime: "text/plain", url },
    })).rejects.toThrow("Tool result attachment URL must be a single complete inline base64 data URL")
  })

  test("preserves ordinary source text that contains an empty data URL header", async () => {
    const source = 'const emptyDataUrlPattern = "data:image/png;base64,"'
    expect(
      await materializeToolResultInlineAttachments({
        projectID: "project-source-text",
        value: { patch: source },
      }),
    ).toEqual({ patch: source })
  })

  test("preserves exact non-empty data URLs in persisted tool source input", () => {
    const source = 'const pixel = "data:image/png;base64,aGVsbG8="'
    expect(cloneToolInputForPersistence({ patch: source })).toEqual({ patch: source })
  })
})


for (const [mime, filename] of [
  ["image/png", "单据 #17 [原件]+%20.png"],
  ["application/octet-stream", "明细 #18 [原件]+%20.jsonl"],
] as const) {
  test(`a structured ${mime} result publishes its known original filename`, async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({ directory: tmp.path, fn: async () => {
      const bytes = mime === "image/png"
        ? await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 12, g: 34, b: 56 } } }).png().toBuffer()
        : Buffer.from('{"id":"9007199254749101","note":"CAFÉ-Ω 中文"}\n')
      const dataUrl = `data:${mime};base64,${bytes.toString("base64")}`
      const input = { attachments: [{ type: "file", mime, filename, url: dataUrl }] }
      const result = await materializeToolResultInlineAttachments({ projectID: Instance.project.id, value: input })
      const located = AttachmentStore.nameFromUrl(result.attachments[0]!.url)!
      const reference = await AttachmentStore.readReference(located.projectID, located.name)
      expect(result).toEqual({ attachments: [{ type: "file", mime, filename, url: reference.url }] })
      expect({ filename: reference.filename, mime: reference.mime, size: reference.size }).toEqual({ filename, mime, size: bytes.length })
      expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: reference.url, mime }))
        .toEqual({ reference, bytes })
      expect(input).toEqual({ attachments: [{ type: "file", mime, filename, url: dataUrl }] })
    } })
  })
}

test("structured aliases and an inline textual citation share their first named original receipt", async () => {
  await using tmp = await tmpdir({ git: true })
  await Instance.provide({ directory: tmp.path, fn: async () => {
    const bytes = Buffer.from("Named original bytes 中文\n"), mime = "text/plain"
    const url = `data:${mime};base64,${bytes.toString("base64")}`
    const filenames = ["首发 #19 [原件]+%20.txt", "另一显示名称 #20.txt"]
    const owner = { sessionID: Identifier.ascending("session"), messageID: Identifier.ascending("message") }
    const result = await materializeToolResultInlineAttachments({ projectID: Instance.project.id, owner, value: {
      attachments: filenames.map((filename) => ({ mime, filename, url })), output: `原件 ${url} 完整引用`,
    } })
    const located = AttachmentStore.nameFromUrl(result.attachments[0]!.url)!
    const canonical = await AttachmentStore.readReference(located.projectID, located.name)
    expect(result).toEqual({ attachments: filenames.map((filename) => ({ mime, filename, url: canonical.url })), output: `原件 ${canonical.url} 完整引用` })
    expect({ filename: canonical.filename, mime: canonical.mime, size: canonical.size }).toEqual({ filename: filenames[0], mime, size: bytes.length })
    expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: canonical.url, mime }))
      .toEqual({ reference: canonical, bytes })
  } })
})

test("a named result keeps an earlier anonymous publication and its own display annotation", async () => {
  await using tmp = await tmpdir({ git: true })
  await Instance.provide({ directory: tmp.path, fn: async () => {
    const bytes = Buffer.from("Earlier anonymous original\n"), mime = "text/plain"
    const original = await AttachmentStore.write(Instance.project.id, bytes, mime)
    const filename = "后续调用者 #21.txt"
    const result = await materializeToolResultInlineAttachments({ projectID: Instance.project.id, value: {
      mime, filename, url: `data:${mime};base64,${bytes.toString("base64")}`,
    } })
    expect(result).toEqual({ mime, filename, url: original.url })
    const located = AttachmentStore.nameFromUrl(original.url)!
    const reference = { sha: original.sha, url: original.url, mime, size: bytes.length }
    expect(await AttachmentStore.readVerifiedReference({ projectID: located.projectID, url: original.url, mime }))
      .toEqual({ reference, bytes })
  } })
})

test("parallel named and anonymous result materialization retains an existing named receipt", async () => {
  await using tmp = await tmpdir({ git: true })
  await Instance.provide({ directory: tmp.path, fn: async () => {
    const bytes = Buffer.from("Parallel original receipt\n"), mime = "text/plain"
    const original = await AttachmentStore.write(Instance.project.id, bytes, mime, "首次来源 #22.txt")
    const filename = "后续别名 #23.txt", url = `data:${mime};base64,${bytes.toString("base64")}`
    const [named, textual, verified] = await Promise.all([
      materializeToolResultInlineAttachments({ projectID: Instance.project.id, value: { mime, filename, url } }),
      materializeToolResultInlineAttachments({ projectID: Instance.project.id, value: url }),
      AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: original.url, mime }),
    ])
    expect({ named, textual, verified }).toEqual({ named: { mime, filename, url: original.url }, textual: original.url, verified: { reference: original, bytes } })
  } })
})

test("each project retains its structured filename for identical original result bytes", async () => {
  await using first = await tmpdir({ git: true })
  await using second = await tmpdir({ git: true })
  const bytes = Buffer.from("Isolated named original bytes\n"), mime = "text/plain"
  const rows = await Promise.all([first, second].map((tmp, index) => Instance.provide({ directory: tmp.path, fn: async () => {
    const filename = `项目 ${index + 1} 原件.txt`
    const result = await materializeToolResultInlineAttachments({ projectID: Instance.project.id, value: {
      mime, filename, url: `data:${mime};base64,${bytes.toString("base64")}`,
    } })
    return { projectID: Instance.project.id, filename, result }
  } })))
  for (const { projectID, filename, result } of rows) {
    const located = AttachmentStore.nameFromUrl(result.url)!
    const reference = await AttachmentStore.readReference(projectID, located.name)
    expect({ projectID: located.projectID, filename: reference.filename, mime: reference.mime, size: reference.size })
      .toEqual({ projectID, filename, mime, size: bytes.length })
    expect(await AttachmentStore.readVerifiedReference({ projectID, url: result.url, mime })).toEqual({ reference, bytes })
  }
})
