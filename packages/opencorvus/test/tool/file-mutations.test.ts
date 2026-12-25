import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { fileMutations } from "@/tool/file-mutations"
import { FileWriteConflictError } from "@/file/content-revision"
import { memoryDirectory } from "../fixture/memory"

const owner = { sessionID: "format-owner", messageID: "format-turn", abort: new AbortController().signal }

for (const action of ["create", "update"]) {
  test(`${action} preserves an independent writer across formatter warning and rollback`, async () => {
    await using directory = await memoryDirectory()
    const file = path.join(directory.path, "result.ts")
    const journal = fileMutations(fs, owner)
    const submitted = Buffer.from("submitted")
    if (action === "create") await journal.create(file, submitted)
    else {
      const original = Buffer.from("original")
      await fs.writeFile(file, original)
      await journal.update(file, original, submitted)
    }
    const operation = journal
      .format(file, async (candidate) => {
        expect(await fs.readFile(candidate, "utf8")).toBe("submitted")
        await fs.writeFile(file, "independent")
        await fs.writeFile(candidate, "formatted")
        return { warning: "partial formatter success" }
      })
      .catch((error) => journal.rollback(error))
    await expect(operation).rejects.toBeInstanceOf(FileWriteConflictError)
    expect(await fs.readFile(file, "utf8")).toBe("independent")
    expect(await fs.readdir(directory.path)).toEqual(["result.ts"])
  })
}

test("formatted publication retains its own rollback authority", async () => {
  await using directory = await memoryDirectory()
  const file = path.join(directory.path, "result.ts")
  const journal = fileMutations(fs, owner)
  await journal.create(file, Buffer.from("submitted"))
  const result = await journal.format(file, async (candidate) => {
    await fs.writeFile(candidate, "formatted")
    return true
  })
  expect(result.afterBytes.toString()).toBe("formatted")
  expect(await fs.readFile(file, "utf8")).toBe("formatted")
  await expect(journal.rollback(new Error("later patch failed"))).rejects.toThrow("later patch failed")
  expect(await fs.readdir(directory.path)).toEqual([])
})
