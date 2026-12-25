import { commitBeforeQuery } from "./fixture/peer-commit"
import { Database } from "@/storage/db"
import { DecisionLogTable } from "@/decision-log/schema"
import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"
import { collect, collectFileFrames } from "@/execution-capsule/file-broker"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { AttachmentStore } from "@/storage/attachment-store"
import { Instance } from "@/project/instance"
import { FileTime } from "@/file/time"
import { fileMutations, FileRollbackError } from "@/tool/file-mutations"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("broker receipts and framed data preserve every UTF-8 split position", async () => {
  const bytes = Buffer.from("媒体🦜")
  const frame = bytes.toString("base64") + "\n"
  for (const receipt of [
    JSON.stringify({ ok: true, value: ["中😀.txt", "λ"] }),
    JSON.stringify({ ok: false, error: { message: "目录不存在😀" } }),
  ]) {
    const raw = Buffer.from(receipt)
    for (let pos = 0; pos <= raw.length; pos++) {
      const chunks = [raw.subarray(0, pos), raw.subarray(pos)]
      const parts: Uint8Array[] = []
      expect(await collect(Readable.from(chunks))).toBe(receipt)
      expect(await collectFileFrames(Readable.from([Buffer.from(frame), ...chunks]), (b) => parts.push(b))).toBe(
        receipt,
      )
      expect(Buffer.concat(parts)).toEqual(bytes)
    }
  }
  expect(await collect(Readable.from([Buffer.from([0xe2, 0x82])]))).toBe("\uFFFD")
})

const owner = { sessionID: "ses_wave60", messageID: "msg_wave60", abort: new AbortController().signal }

for (const operation of ["create", "update", "competing edit"] as const) {
  test("a failed first inspection compensates the real publication or reports its owner for " + operation, async () => {
    await using root = await memoryDirectory()
    await Instance.provide({
      directory: root.path,
      fn: async () => {
        const file = path.join(root.path, "publication.txt")
        const failure = new Error("post-publication read")
        let inspect = false
        let injected = false
        const journal = fileMutations(
          {
            ...fs,
            async rename(from, to) {
              await fs.rename(from, to)
              inspect = to === file
            },
            async writeFile(name, data, options) {
              await fs.writeFile(name, data, options)
              inspect = name === file
            },
            readFile: new Proxy(fs.readFile, {
              apply(target, receiver, args) {
                if (injected || !inspect || args[0] !== file) return Reflect.apply(target, receiver, args)
                injected = true
                return (async () => {
                  if (operation === "competing edit") await fs.writeFile(file, "external")
                  throw failure
                })()
              },
            }),
          },
          owner,
        )
        const original = Buffer.from("original")
        const fresh = Buffer.from("replacement")
        if (operation === "create") {
          await expect(journal.create(file, fresh)).rejects.toBe(failure)
          await fs.writeFile(file, original, { flag: "wx" })
        } else {
          await fs.writeFile(file, original, { mode: 0o755 })
          const mode = (await fs.stat(file)).mode
          const result = journal.update(file, await journal.observe(file), fresh)
          if (operation === "competing edit") {
            const error: unknown = await result.catch((error) => error)
            expect(error).toBeInstanceOf(FileRollbackError)
            expect(error).toMatchObject({
              cause: failure,
              receipt: { restored: [], failed: [file], conflicts: [{ path: file }] },
            })
            expect(await fs.readFile(file, "utf8")).toBe("external")
            return
          }
          await expect(result).rejects.toBe(failure)
          expect((await fs.stat(file)).mode).toBe(mode)
          FileTime.assert(owner.sessionID, file, original)
        }
        expect(await fs.readFile(file)).toEqual(original)
        await fileMutations(fs, owner).update(file, original, fresh)
        expect(await fs.readFile(file)).toEqual(fresh)
      },
    })
  })
}

test("a later failure restores formatted bytes, mode and the source of a move", async () => {
  await using root = await memoryDirectory()
  await Instance.provide({
    directory: root.path,
    fn: async () => {
      const [first, source, moved] = ["first", "source", "moved"].map((name) => path.join(root.path, name))
      await fs.writeFile(first, "before", { mode: 0o755 })
      const mode = (await fs.stat(first)).mode
      await fs.writeFile(source, "source")
      const journal = fileMutations(fs, owner)
      await journal.update(first, await journal.observe(first), Buffer.from("after"))
      const result = await journal.format(first, async (candidate) => {
        await fs.writeFile(candidate, "after\n")
        return true
      })
      expect(result.afterBytes.toString()).toBe("after\n")
      await journal.create(moved, Buffer.from("moved"))
      await journal.remove(source, await journal.observe(source))
      const failure = new Error("later file failed")
      await expect(journal.rollback(failure)).rejects.toBe(failure)
      expect((await fs.stat(first)).mode).toBe(mode)
      expect(await fs.readFile(first, "utf8")).toBe("before")
      expect(await fs.readFile(source, "utf8")).toBe("source")
      await fs.writeFile(moved, "successor", { flag: "wx" })
      expect(await fs.readFile(moved, "utf8")).toBe("successor")
    },
  })
})

test("MCP cancellation drains a committed pair before the caller receives its reason", async () => {
  await using root = await memoryDirectory()
  await Instance.provide({
    directory: root.path,
    fn: async () => {
      const projectID = Instance.project.id
      const bytes = Buffer.from("first resource")
      const { name, reference } = AttachmentStore.describe(projectID, bytes, "text/plain")
      const target = AttachmentStore.resolveAbsolute(projectID, name)!
      const controller = new AbortController()
      const reason = new Error("cancel between blob and metadata")
      const rename = fs.rename
      const observation = spyOn(fs, "rename").mockImplementation(async (from, to) => {
        await rename(from, to)
        if (to === target) controller.abort(reason)
      })
      const result = {
        content: [bytes, Buffer.from("second resource")].map((content, index) => ({
          type: "resource" as const,
          resource: { uri: "file:///item" + index + ".txt", mimeType: "text/plain", blob: content.toString("base64") },
        })),
      }
      try {
        await expect(materializeMcpToolResult({ projectID, result, signal: controller.signal })).rejects.toBe(reason)
        expect((await AttachmentStore.readVerifiedReference({ projectID, url: reference.url })).bytes).toEqual(bytes)
      } finally {
        observation.mockRestore()
      }
      const retry = await materializeMcpToolResult({ projectID, result })
      expect(retry.attachments.map((item) => item.filename)).toEqual(["file:///item0.txt", "file:///item1.txt"])
    },
  })
})

test("pair preparation joins a delayed metadata removal before cleanup and repair", async () => {
  await using root = await memoryDirectory()
  await Instance.provide({
    directory: root.path,
    fn: async () => {
      const projectID = Instance.project.id
      const bytes = Buffer.from("repair")
      const { name, reference } = AttachmentStore.describe(projectID, bytes, "text/plain")
      const blob = AttachmentStore.resolveAbsolute(projectID, name)!
      const metadata = blob + ".metadata.json"
      const interrupted = Object.assign(new Error("busy"), { code: "EBUSY" })
      const order: string[] = []
      const remove = fs.rm
      const observation = spyOn(fs, "rm").mockImplementation(async (file, options) => {
        if (file === blob && !order.length) {
          order.push("blob rejected")
          throw interrupted
        }
        if (file === metadata && order.length === 1) {
          await Bun.sleep(25)
          order.push("metadata settled")
        }
        if (String(file).includes("." + name + ".staging-") && !String(file).endsWith(".metadata.json"))
          order.push("compensating")
        return remove(file, options)
      })
      try {
        await expect(AttachmentStore.write(projectID, bytes, reference.mime)).rejects.toBe(interrupted)
        expect(order).toEqual(["blob rejected", "metadata settled", "compensating"])
      } finally {
        observation.mockRestore()
      }
      expect(await AttachmentStore.write(projectID, bytes, reference.mime)).toEqual(reference)
      expect((await AttachmentStore.readVerifiedReference({ projectID, url: reference.url })).bytes).toEqual(bytes)
    },
  })
})

test("one retention inventory spans the peer transition between durable reads", async () => {
  await using root = await memoryDirectory()
  await Instance.provide({
    directory: root.path,
    fn: async () => {
      const projectID = Instance.project.id
      const before = await AttachmentStore.write(projectID, Buffer.from("before"), "text/plain")
      const after = await AttachmentStore.write(projectID, Buffer.from("after"), "text/plain")
      const id = crypto.randomUUID()
      Database.immediateTransaction((db) =>
        db
          .insert(DecisionLogTable)
          .values({
            id,
            task_id: "wave60",
            phase: "plan",
            key: "reference",
            value: before.url,
            reason: "retention",
            time_created: Date.now(),
          })
          .run(),
      )
      const change = commitBeforeQuery('from "decision_log"', (peer) => {
        peer.run("UPDATE decision_log SET value = ? WHERE id = ?", [after.url, id])
      })
      const inventory = () => [...(AttachmentStore.collectReferencedShas().get(projectID) ?? [])]
      try {
        expect([inventory(), inventory()]).toEqual([[before.sha], [after.sha]])
      } finally {
        change.mockRestore()
      }
    },
  })
})
