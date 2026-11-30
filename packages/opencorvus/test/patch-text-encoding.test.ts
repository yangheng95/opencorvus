import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Patch } from "@/patch"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("public patch byte readers return the strict UTF-8 source error contract", async () => {
  await using project = await memoryProject("patch-source-encoding")
  const le = Buffer.from("\ufeffA\r\n", "utf16le")
  for (const [index, bytes] of [le, Buffer.from(le).swap16(), Buffer.from([0xff, 10])].entries()) {
    const source = path.join(project.path, `原件 ${index}.txt`)
    await fs.writeFile(source, bytes)
    let failure: unknown
    try {
      Patch.deriveNewContentsFromChunks(source, [{ old_lines: [], new_lines: ["追加"] }])
    } catch (error) { failure = error }
    expect(failure).toMatchObject({ name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8" })
    const result = await Patch.applyPatch(`*** Begin Patch\n*** Update File: ${source}\n@@\n+追加\n*** End Patch`).catch((error) => error)
    expect(result).toMatchObject({ name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8" })
    const verified = await Patch.maybeParseApplyPatchVerified(["apply_patch", `*** Begin Patch\n*** Update File: ${source}\n@@\n+追加\n*** End Patch`], project.path)
    expect(verified).toMatchObject({ type: Patch.MaybeApplyPatchVerified.CorrectnessError,
      error: { name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8" } })
    expect(await fs.readFile(source)).toEqual(bytes)
  }
})

test("public patch preparation validates complete text sources before committing their updates", async () => {
  await using project = await memoryProject("patch-source-encoding-batch")
  const valid = path.join(project.path, "valid.txt"), invalid = path.join(project.path, "invalid.txt")
  const original = Buffer.from("\ufeffA�😀\r\n"), malformed = Buffer.from([0xe4, 0xb8])
  await fs.writeFile(valid, original)
  await fs.writeFile(invalid, malformed)
  const result = await Patch.applyPatch(`*** Begin Patch\n*** Update File: ${valid}\n@@\n+追加\n*** Update File: ${invalid}\n@@\n+追加\n*** End Patch`).catch((error) => error)
  expect(result).toMatchObject({ name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8" })
  expect([await fs.readFile(valid), await fs.readFile(invalid)]).toEqual([original, malformed])
  const committed = await Patch.applyPatch(`*** Begin Patch\n*** Update File: ${valid}\n@@\n+追加\n*** End Patch`)
  expect(committed).toEqual({ added: [], modified: [valid], deleted: [] })
  expect(await fs.readFile(valid)).toEqual(Buffer.from("\ufeffA�😀\r\n追加\n"))
})
