import path from "node:path"
import { DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { afterEach, expect, spyOn, test } from "bun:test"
import fileSystem from "node:fs"
import fs from "node:fs/promises"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { createInProcessRequest } from "@/server/in-process-client"
import { Server } from "@/server/server"
import { memoryProject } from "./fixture/memory"
import { Instance } from "../src/project/instance"
import { AttachmentStore } from "../src/storage/attachment-store"
import { withAttachmentAdmissions } from "@/storage/attachment-retention"
import { AttachmentUploadReceipt } from "@/engine/upload-schema"
import { tmpdir } from "./fixture/fixture"

const originalPassword = process.env.OPENCORVUS_SERVER_PASSWORD

afterEach(async () => {
  if (originalPassword === undefined) delete process.env.OPENCORVUS_SERVER_PASSWORD
  else process.env.OPENCORVUS_SERVER_PASSWORD = originalPassword
  await Instance.disposeAll()
})

async function publish(directory: string, bytes: Buffer) {
  const target = new URL("http://localhost/attachment")
  target.search = new URLSearchParams({ directory, filename: "original.txt" }).toString()
  const response = await Server.App().fetch(createInProcessRequest(target, {
    method: "POST", headers: { "content-type": "text/plain" }, body: new Uint8Array(bytes),
  }))
  expect(response.status).toBe(200)
  return AttachmentUploadReceipt.parse(await response.json())
}

async function remove(directory: string, url: string) {
  const target = new URL(url, "http://localhost")
  target.searchParams.set("directory", directory)
  const request = createInProcessRequest(target, { method: "DELETE" })
  const response = await Server.App().fetch(request)
  return { status: response.status, body: await response.json() }
}

test("only the authenticated operator in the owning project can delete the original pair", async () => {
  await using first = await memoryProject("owner")
  await using second = await memoryProject("other")
  const bytes = Buffer.from("same content in two projects")
  const original = await publish(first.path, bytes)
  const foreign = await publish(second.path, bytes)
  const { projectID, name } = AttachmentStore.nameFromUrl(original.url)!
  const absolute = AttachmentStore.resolveAbsolute(projectID, name)!
  delete process.env.OPENCORVUS_SERVER_PASSWORD
  expect(await remove(first.path, original.url)).toMatchObject({ status: 403, body: { name: "OperatorAccessForbiddenError" } })
  process.env.OPENCORVUS_SERVER_PASSWORD = crypto.randomUUID()
  expect(await remove(second.path, original.url)).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
  expect(await fs.readFile(absolute)).toEqual(bytes)
  expect(await remove(first.path, original.url)).toEqual({
    status: 200,
    body: { status: "deleted", url: original.url, bytesFreed: bytes.length },
  })
  for (const file of [absolute, absolute + ".metadata.json"]) {
    await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" })
  }
  expect(await remove(first.path, original.url)).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
  const target = AttachmentStore.nameFromUrl(foreign.url)!
  expect(await AttachmentStore.read(target.projectID, target.name)).toEqual(bytes)
})

test("a verified input stays protected through binding and the durable Session part retains the original", async () => {
  await using project = await memoryProject("concurrent-binding")
  const bytes = Buffer.from("submitted user evidence")
  const { url, mime } = await publish(project.path, bytes)
  const { projectID, name } = AttachmentStore.nameFromUrl(url)!
  process.env.OPENCORVUS_SERVER_PASSWORD = crypto.randomUUID()
  const verified = Promise.withResolvers<void>()
  const commit = Promise.withResolvers<void>()
  const binding = Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Bind verified input" })
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user",
        time: { created: Date.now() }, agent: "work", model: { providerID: "test", modelID: "input" },
      })
      const reference = await withAttachmentAdmissions(() => AttachmentStore.userInputReferences()({ projectID, url, mime }))
      verified.resolve()
      await commit.promise
      return Session.updatePart({
        id: Identifier.ascending("part"), sessionID: session.id, messageID: message.id,
        type: "file", mime, url: reference.url, presentation: "attachment-index",
      })
    },
  })
  void binding.catch(verified.reject)
  await verified.promise
  try {
    expect(await remove(project.path, url)).toMatchObject({
      status: 409, body: { name: "AttachmentReferencedError", data: { reason: "binding", url } },
    })
  } finally {
    commit.resolve()
    await binding
  }
  expect(await remove(project.path, url)).toMatchObject({
    status: 409, body: { name: "AttachmentReferencedError", data: { reason: "referenced", url } },
  })
  expect(await AttachmentStore.read(projectID, name)).toEqual(bytes)
})

test("an uncommitted binding releases the original when its owner finishes", async () => {
  await using project = await memoryProject("cancel-binding")
  const bytes = Buffer.from("uncommitted input")
  const { url, mime } = await publish(project.path, bytes)
  const { projectID } = AttachmentStore.nameFromUrl(url)!
  process.env.OPENCORVUS_SERVER_PASSWORD = crypto.randomUUID()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await AttachmentStore.requireReference({ projectID, url, mime })
      expect(await remove(project.path, url)).toMatchObject({
        status: 409, body: { name: "AttachmentReferencedError", data: { reason: "binding", url } },
      })
    },
  })
  expect(await remove(project.path, url)).toEqual({
    status: 200, body: { status: "deleted", url, bytesFreed: bytes.length },
  })
})

test("retrying a blocked metadata unlink settles cleanup using the surviving publication receipt", async () => {
  await using project = await memoryProject("cleanup-retry")
  const bytes = Buffer.from("cleanup")
  const original = await publish(project.path, bytes)
  const { url } = original
  const { projectID, name } = AttachmentStore.nameFromUrl(url)!
  const sidecar = AttachmentStore.resolveAbsolute(projectID, name)! + ".metadata.json"
  process.env.OPENCORVUS_SERVER_PASSWORD = crypto.randomUUID()
  const unlink = fileSystem.unlinkSync
  const blocked = spyOn(fileSystem, "unlinkSync").mockImplementation(file => {
    if (file === sidecar) throw Object.assign(new Error("Busy"), { code: "EBUSY" })
    unlink(file)
  })
  try {
    expect(await remove(project.path, url)).toEqual({
      status: 200, body: { status: "retry", phase: "metadata", code: "EBUSY", url, bytesFreed: bytes.length },
    })
  } finally {
    blocked.mockRestore()
  }
  expect(await AttachmentStore.readReference(projectID, name)).toEqual(original)
  expect(await remove(project.path, url)).toEqual({
    status: 200, body: { status: "deleted", url, bytesFreed: 0 },
  })
})

test("aged canonical originals retain their identity during concurrent read, dedup and collection", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const bytes = Buffer.from("review: 原始附件\n")
      const reference = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "review.txt")
      const absolute = AttachmentStore.resolveAbsolute(Instance.project.id, reference.url.split("/").at(-1)!)!
      const metadata = await fs.readFile(`${absolute}.metadata.json`)
      const aged = new Date(Date.now() - 120_000)
      await fs.utimes(absolute, aged, aged)
      const [read, repeated, collection] = await Promise.all([
        AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: reference.url }),
        AttachmentStore.write(Instance.project.id, bytes, "text/plain", "review.txt"),
        AttachmentStore.sweep(Instance.project.id),
      ])
      expect(read).toEqual({ reference, bytes })
      expect(repeated).toEqual(reference)
      expect(collection.kept).toBe(1)
      expect(await fs.readFile(`${absolute}.metadata.json`)).toEqual(metadata)
      expect((await fs.stat(absolute)).mtimeMs).toBeCloseTo(aged.getTime(), 0)
    },
  })
})

test("collection reclaims an aged unreferenced blob without publication metadata", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const bytes = Buffer.from("Uncommitted publication bytes")
      const reference = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "partial.txt")
      const absolute = AttachmentStore.resolveAbsolute(Instance.project.id, reference.url.split("/").at(-1)!)!
      await fs.unlink(`${absolute}.metadata.json`)
      const aged = new Date(Date.now() - 120_000)
      await fs.utimes(absolute, aged, aged)
      const result = await AttachmentStore.sweep(Instance.project.id)
      expect({ deleted: result.deleted, bytesFreed: result.bytesFreed }).toEqual({
        deleted: 1,
        bytesFreed: bytes.length,
      })
    },
  })
})

test("a retained malformed publication reports its canonical reader error and preserves original bytes", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const bytes = Buffer.from("Diagnostic original")
      const reference = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "diagnostic.txt")
      const name = reference.url.split("/").at(-1)!
      const absolute = AttachmentStore.resolveAbsolute(Instance.project.id, name)!
      await fs.writeFile(`${absolute}.metadata.json`, "null")
      const aged = new Date(Date.now() - 120_000)
      await fs.utimes(absolute, aged, aged)
      expect((await AttachmentStore.sweep(Instance.project.id)).kept).toBe(1)
      await expect(AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: reference.url })).rejects.toThrow(
        `AttachmentStore.readReference: malformed metadata for ${Instance.project.id}/${name}`,
      )
      expect(await fs.readFile(absolute)).toEqual(bytes)
    },
  })
})

test("collection accounts for canonical and staged bytes for every compound attachment suffix", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({ directory: directory.path, fn: async () => {
    const project = Instance.project.id
    const aged = new Date(Date.now() - 120_000)
    let reclaimed = 0
    const completed: { reference: Awaited<ReturnType<typeof AttachmentStore.write>>; bytes: Buffer }[] = []
    for (const [suffix, mime] of [
      ["png", "image/png"],
      ["directory.json", DIRECTORY_REFERENCE_MIME],
      ["work-artifact-receipt.json", "application/vnd.opencorvus.work-artifact-validation-receipt+json"],
    ] as const) {
      const bytes = Buffer.from("published " + suffix)
      const reference = await AttachmentStore.write(project, bytes, mime)
      completed.push({ reference, bytes })
      const name = reference.url.split("/").at(-1)!
      expect(name.slice(65)).toBe(suffix)
      const canonical = AttachmentStore.resolveAbsolute(project, name)!
      await fs.utimes(canonical, aged, aged)
      const partial = await AttachmentStore.write(project, Buffer.from("incomplete " + suffix), mime)
      const orphan = AttachmentStore.resolveAbsolute(project, partial.url.split("/").at(-1)!)!
      await fs.unlink(orphan + ".metadata.json")
      const staged = path.join(path.dirname(canonical), "." + name + ".staging-" + crypto.randomUUID())
      await fs.copyFile(canonical, staged)
      await fs.copyFile(canonical + ".metadata.json", staged + ".metadata.json")
      for (const file of [orphan, staged, staged + ".metadata.json"]) {
        reclaimed += (await fs.stat(file)).size
        await fs.utimes(file, aged, aged)
      }
    }
    expect(await AttachmentStore.sweep(project)).toMatchObject({ kept: 3, deleted: 9, bytesFreed: reclaimed })
    for (const item of completed) {
      expect(await AttachmentStore.readVerifiedReference({ projectID: project, url: item.reference.url })).toEqual(item)
    }
  } })
})
