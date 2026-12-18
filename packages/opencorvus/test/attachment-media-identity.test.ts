import { afterEach, expect, spyOn, test } from "bun:test"
import { setImmediate } from "node:timers/promises"
import fs from "node:fs/promises"
import sharp from "sharp"
import { materializeUserUploads } from "@/engine/user-upload-parts"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt"
import { AttachmentStore } from "@/storage/attachment-store"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("an admitted publication completes for a waiting reader when stopped between file renames", async () => {
  await using project = await memoryProject("content-publication")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const bytes = Buffer.alloc(1024 * 1024 + 1, 0x73)
    const content = await AttachmentStore.prepareContent(bytes)
    const { name, reference } = AttachmentStore.describe(projectID, content, "application/octet-stream", "source.dat")
    const target = AttachmentStore.resolveAbsolute(projectID, name)
    const controller = new AbortController(), reason = new Error("Stop after admission")
    let waiting: ReturnType<typeof AttachmentStore.readVerifiedReference> | undefined
    const rename = fs.rename
    const observation = spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await rename(from, to)
      if (to === target) {
        controller.abort(reason)
        waiting = AttachmentStore.readVerifiedReference({ projectID, url: reference.url })
      }
    })
    try {
      const written = await AttachmentStore.write(projectID, content, reference.mime, reference.filename, controller.signal)
      expect(controller.signal.reason).toBe(reason)
      expect(written).toEqual(reference)
      const saved = await waiting!
      expect(saved.reference).toEqual(reference)
      expect(saved.bytes.equals(bytes)).toBe(true)
    } finally {
      observation.mockRestore()
    }
  } })
})

test("a large original yields to cancellation before publication and can be retried immediately", async () => {
  await using project = await memoryProject("content-cancellation")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const bytes = Buffer.alloc(3 * 1024 * 1024 + 13, 0x6a)
    bytes.set([19, 91, 223], bytes.length - 3)
    const original = await AttachmentStore.write(projectID, bytes, "application/octet-stream", "source.dat")
    const controller = new AbortController(), reason = new Error("Withdraw this measurement")
    const started = AttachmentStore.prepareContent(bytes, original, controller.signal)
    await setImmediate()
    controller.abort(reason)
    await expect(started).rejects.toBe(reason)

    const retry = await AttachmentStore.prepareContent(bytes, original)
    const indexed = await AttachmentStore.write(projectID, retry, original.mime, "retry.dat")
    expect(indexed).toEqual({ ...original, filename: "retry.dat" })
    const saved = await AttachmentStore.readVerifiedReference({ projectID, url: indexed.url })
    expect(saved.reference).toEqual(original)
    expect(saved.bytes.equals(bytes)).toBe(true)
    const changed = Buffer.from(bytes)
    changed[changed.length - 1] = 97
    await expect(AttachmentStore.prepareContent(changed, original)).rejects.toThrow(
      `attachment blob digest does not match canonical metadata: ${original.url}`,
    )
  } })
}, 60_000)

test("a prepared original keeps its verified bytes across distinct labels, repair and fresh publication", async () => {
  await using project = await memoryProject("prepared-original")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const bytes = await sharp({ create: { width: 69, height: 27, channels: 4, background: "#4389BE" } }).png().toBuffer()
    const original = await AttachmentStore.prepareContent(bytes)
    const first = await AttachmentStore.write(projectID, original, "image/png", "source.png")
    const alias = await AttachmentStore.write(projectID, original, "image/png", "copy.png")
    expect(alias).toEqual({ ...first, filename: "copy.png" })
    const generic = await AttachmentStore.write(projectID, original, "application/octet-stream", "sample.dat")
    expect(generic).toMatchObject({ sha: first.sha, mime: "application/octet-stream", filename: "sample.dat" })
    expect(AttachmentStore.nameFromUrl(generic.url)?.name).toBe(`${first.sha}.dat`)
    const { name } = AttachmentStore.nameFromUrl(first.url)!
    const damaged = Buffer.from(bytes)
    damaged[0] = 0
    await fs.writeFile(AttachmentStore.resolveAbsolute(projectID, name)!, damaged)
    await expect(AttachmentStore.prepareContent(damaged, first)).rejects.toThrow(
      `attachment blob digest does not match canonical metadata: ${first.url}`,
    )
    expect(await AttachmentStore.write(projectID, original, alias.mime, alias.filename)).toEqual(alias)
    expect(await AttachmentStore.readVerifiedReference({ projectID, url: alias.url })).toEqual({ reference: first, bytes })
    const next = await AttachmentStore.write(projectID, await AttachmentStore.prepareContent(damaged), first.mime, first.filename)
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: next.url })).bytes).toEqual(damaged)

    // Even an incorrectly modified caller buffer must pass the independent staging check.
    const pending = await AttachmentStore.prepareContent(Buffer.from(bytes))
    pending.bytes[0] = 0
    await expect(AttachmentStore.write(projectID, pending, "application/octet-stream", "changed.bin")).rejects.toThrow(
      `AttachmentStore.write: staged pair failed integrity validation for ${projectID}/${first.sha}.bin`,
    )
    const retry = await AttachmentStore.write(projectID, original, "application/octet-stream", "changed.bin")
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: retry.url })).bytes).toEqual(bytes)
  } })
})

test("each input verifies a stored original once and retains the names and positions of its aliases", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Compare design aliases" })
      const projectID = session.projectID
      const bytes = await sharp({ create: { width: 48, height: 24, channels: 3, background: "red" } }).png().toBuffer()
      const { url, mime } = await AttachmentStore.write(projectID, bytes, "image/png", "original.png")
      const attachments = ["before.png", "compare.png", "before.png"].map(filename => ({ url, mime, filename }))
      const opened: string[] = []
      const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
      AttachmentStore.TestHooks.afterVerifiedBlobStat = file => {
        if (file.projectID === projectID) opened.push(file.name)
      }
      try {
        const original = AttachmentStore.nameFromUrl(url)!.name
        const uploads = await materializeUserUploads({ projectID, attachments, label: "design" })
        expect(uploads.map(({ url, mime, filename }) => ({ url, mime, filename }))).toEqual(attachments)
        expect(opened.splice(0)).toEqual([original])
        for (let turn = 0; turn < 2; turn++) {
          const message = await SessionPrompt.prompt({
            sessionID: session.id, author: "user", agent: "chat", noReply: true,
            model: { providerID: "test", modelID: "design" },
            byteMaterializationProjectID: projectID,
            parts: attachments.map((file, index) => ({
              ...file, type: "file" as const, presentation: index === 1 ? "attachment-index" as const : undefined,
            })),
          })
          const files = message.parts.filter(p => p.type === "file")
          expect(files.map(p => [p.url, p.filename, p.presentation])).toEqual([
            [url, "before.png", undefined], [url, "compare.png", "attachment-index"], [url, "before.png", undefined],
          ])
          expect(new Set(files.map(p => p.id)).size).toBe(3)
          expect(opened.splice(0)).toEqual([original])
        }
        await expect(materializeUserUploads({
          projectID, label: "design", attachments: [attachments[0]!, { url, mime: "image/jpeg" }],
        })).rejects.toThrow(`attachment MIME does not match canonical metadata: ${url}`)
      } finally {
        AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      }
    },
  })
})

test("generated captures distinguish frames and preserve the original name and bytes on repeat reads", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const frames = await Promise.all(["#009966", "#2244cc"].map((background) =>
        sharp({ create: { width: 24, height: 16, channels: 3, background } }).png().toBuffer(),
      ))
      const capture = (bytes: Buffer) =>
        AttachmentStore.write(projectID, bytes, "image/png", { generatedStem: "browser" })
      const receipts = await Promise.all(frames.map(capture))
      expect(new Set(receipts.map((receipt) => receipt.filename)).size).toBe(2)
      for (const [index, receipt] of receipts.entries()) {
        const { name } = AttachmentStore.nameFromUrl(receipt.url)!
        expect(receipt.filename).toMatch(/^browser-[a-f0-9]{8}\.png$/)
        expect(await AttachmentStore.readReference(projectID, name)).toMatchObject(receipt)
        expect(await AttachmentStore.read(projectID, name)).toEqual(frames[index]!)
        expect(await capture(frames[index]!)).toEqual(receipt)
      }
      const upload = await AttachmentStore.write(projectID, frames[0]!, "image/png", "原件.png")
      expect(upload).toMatchObject({ filename: "原件.png", url: receipts[0]!.url })
    },
  })
})

for (const state of ["intact", "missing", "damaged"] as const) {
  test(`a published ${state} original retains its media receipt through conflict and byte repair`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const bytes = Buffer.from("Published original bytes.\n")
        const original = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "original.dat")
        const located = AttachmentStore.nameFromUrl(original.url)!
        const absolute = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
        if (state === "missing") await fs.unlink(absolute)
        if (state === "damaged") await fs.writeFile(absolute, "Damaged bytes")
        const conflict = await AttachmentStore.write(
          Instance.project.id, bytes, "application/octet-stream", "different label.dat",
        ).catch((error: unknown) => error)
        expect(conflict).toBeInstanceOf(AttachmentStore.MediaTypeConflictError)
        expect((conflict as InstanceType<typeof AttachmentStore.MediaTypeConflictError>).toObject()).toEqual({
          name: "AttachmentMediaTypeConflictError",
          data: {
            url: original.url, publishedMime: "text/plain", requestedMime: "application/octet-stream",
            message: `Attachment ${original.url} is already published as text/plain; requested application/octet-stream.`,
          },
        })
        expect(await AttachmentStore.readReference(located.projectID, located.name)).toEqual(original)
        const repaired = await AttachmentStore.write(Instance.project.id, bytes, original.mime, "display alias.dat")
        expect(repaired).toEqual({ ...original, filename: "display alias.dat" })
        expect(await AttachmentStore.readVerifiedReference({
          projectID: Instance.project.id, url: original.url, mime: original.mime,
        })).toEqual({ reference: original, bytes })
      },
    })
  })
}

test("zero-byte originals keep their published media identity and deduplicate", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const bytes = Buffer.alloc(0)
      const original = await AttachmentStore.write(Instance.project.id, bytes, "application/octet-stream", "empty.dat")
      const conflict = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "empty.dat")
        .catch((error: unknown) => error)
      expect(conflict).toBeInstanceOf(AttachmentStore.MediaTypeConflictError)
      expect((conflict as InstanceType<typeof AttachmentStore.MediaTypeConflictError>).data).toMatchObject({
        url: original.url, publishedMime: original.mime, requestedMime: "text/plain",
      })
      expect(await AttachmentStore.write(Instance.project.id, bytes, original.mime, "empty.dat")).toEqual(original)
      expect(await AttachmentStore.readVerifiedReference({
        projectID: Instance.project.id, url: original.url, mime: original.mime,
      })).toEqual({ reference: original, bytes })
    },
  })
})

test("parallel deduplication, conflicting publication and verified reading share the original receipt", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const bytes = Buffer.from("Parallel original bytes.\n")
      const original = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "parallel.dat")
      const [repeat, conflict, read] = await Promise.all([
        AttachmentStore.write(Instance.project.id, bytes, original.mime, "parallel.dat"),
        AttachmentStore.write(Instance.project.id, bytes, "application/octet-stream", "parallel.dat")
          .catch((error: unknown) => error),
        AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: original.url, mime: original.mime }),
      ])
      expect(repeat).toEqual(original)
      expect(conflict).toBeInstanceOf(AttachmentStore.MediaTypeConflictError)
      expect((conflict as InstanceType<typeof AttachmentStore.MediaTypeConflictError>).data).toMatchObject({
        url: original.url, publishedMime: original.mime, requestedMime: "application/octet-stream",
      })
      expect(read).toEqual({ reference: original, bytes })
    },
  })
})

test("each Project publishes and reads its own media identity for identical original bytes", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  const bytes = Buffer.from("Project-scoped original bytes.\n")
  const rows = await Promise.all([
    { project: first, mime: "text/plain" },
    { project: second, mime: "application/octet-stream" },
  ].map(({ project, mime }) => Instance.provide({
    directory: project.path,
    fn: async () => ({
      projectID: Instance.project.id,
      reference: await AttachmentStore.write(Instance.project.id, bytes, mime, "shared.dat"),
    }),
  })))
  for (const [index, { projectID, reference }] of rows.entries()) {
    expect(reference.mime).toBe(["text/plain", "application/octet-stream"][index])
    expect(AttachmentStore.nameFromUrl(reference.url)).toMatchObject({ projectID })
    expect(await AttachmentStore.readVerifiedReference({ projectID, url: reference.url, mime: reference.mime }))
      .toEqual({ reference, bytes })
  }
})
