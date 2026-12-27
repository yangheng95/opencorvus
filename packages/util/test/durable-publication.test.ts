import { expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import { appendFileSync, renameSync, truncateSync, writeFileSync } from "node:fs"
import { mkdtemp, open, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { digestFilesystemTree } from "../src/durable-publication"

const boundary = 8 * 1024 * 1024

for (const size of [31, boundary, boundary + 17]) {
  test(`publication reads exactly ${size} file bytes with stable framing`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "publication-"))
    const file = path.join(root, "resource")
    try {
      const bytes = Buffer.alloc(size, 97)
      await writeFile(file, bytes)
      const mode = (await stat(file)).mode & 0o777
      const expected = createHash("sha256").update(["f", "", mode, size, ""].join("\0")).update(bytes).digest("hex")
      expect(await digestFilesystemTree(file)).toBe(expected)
    } finally {
      await rm(root, { recursive: true })
    }
  })
}

for (const change of ["growth", "truncation", "same-size replacement"]) {
  test.serial(`publication detects ${change} after opening the real file`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "publication-change-"))
    const file = path.join(root, "resource")
    await writeFile(file, "original")
    const handle = await open(file)
    await handle.close()
    // Control the interleaving while delegating the actual read to the open file.
    type Read = (buffer: Buffer, offset: number, length: number, position: null) => Promise<{ bytesRead: number }>
    const prototype: { read: Read } = Object.getPrototypeOf(handle)
    const read = prototype.read
    const hook = spyOn(prototype, "read").mockImplementationOnce(function (this: typeof handle, ...args) {
      if (change === "growth") appendFileSync(file, "!")
      else if (change === "truncation") truncateSync(file, 2)
      else {
        renameSync(file, file + ".previous")
        writeFileSync(file, "replaced")
      }
      return read.apply(this, args)
    })
    try {
      const reason = change === "same-size replacement" ? "File changed" : "File size changed"
      await expect(digestFilesystemTree(file)).rejects.toThrow(reason + " while reading " + file)
    } finally {
      hook.mockRestore()
      await rm(root, { recursive: true })
    }
  })
}
