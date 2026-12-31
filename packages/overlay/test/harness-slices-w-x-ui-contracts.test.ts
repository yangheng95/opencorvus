import { describe, expect, test } from "bun:test"
import { BlobReader, BlobWriter, ZipWriter } from "@zip.js/zip.js"
import { resolveTablePostCommitTarget } from "../src/utils/table-navigation"
import { readZipDirectory } from "@opencorvus-ai/util/zip-archive"

describe("Slices W-X overlay pure-logic contracts (X-05, X-06)", () => {
  test("X-05: resolveTablePostCommitTarget advances on Tab, reverses on Shift+Tab, and retains record on Enter/Escape", () => {
    const cells = [
      { sourceRecord: "1", column: "1" },
      { sourceRecord: "1", column: "2" },
      { sourceRecord: "1", column: "3" },
      { sourceRecord: "2", column: "1" },
    ]
    const middle = { sourceRecord: "1", column: "2" }
    expect(resolveTablePostCommitTarget(cells, middle, "tab")).toEqual({ sourceRecord: "1", column: "3" })
    expect(resolveTablePostCommitTarget(cells, middle, "shift_tab")).toEqual({ sourceRecord: "1", column: "1" })
    expect(resolveTablePostCommitTarget(cells, middle, "enter")).toEqual(middle)
    expect(resolveTablePostCommitTarget(cells, middle, "escape")).toEqual(middle)
    // Clamped at table boundaries
    expect(resolveTablePostCommitTarget(cells, cells[0]!, "shift_tab")).toEqual(cells[0])
    expect(resolveTablePostCommitTarget(cells, cells[3]!, "tab")).toEqual(cells[3])
  })

  test("X-06: readZipDirectory aligns declared directory count with entries while tracking inferred folder paths", async () => {
    const writer = new ZipWriter(new BlobWriter(), { level: 0 })
    await writer.add("records/notes.txt", new BlobReader(new Blob(["hello"])), { useWebWorkers: false })
    await writer.add("records/data/results.json", new BlobReader(new Blob(["{}"])), { useWebWorkers: false })
    await writer.add("records/data/diagram.png", new BlobReader(new Blob([new Uint8Array([1, 2, 3])])), {
      useWebWorkers: false,
    })
    await writer.add("empty/", new BlobReader(new Blob([])), { directory: true, useWebWorkers: false })
    const dir = await readZipDirectory(await writer.close(), new AbortController().signal)
    expect(dir.files).toBe(3)
    expect(dir.directories).toBe(1)
    expect(dir.files + dir.directories).toBe(dir.entries.length)
    expect(dir.logicalDirectories).toBe(3)
  })
})
