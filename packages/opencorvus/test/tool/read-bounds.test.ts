import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { readDirectoryPage } from "@/tool/read"
import { nativeToolFiles } from "@/tool/execution-files"
import { readBoundedFile } from "@/work-artifact/office-runtime-base"
import { readRegularFile } from "@/task-artifact/verified-window"
import { memoryDirectory } from "../fixture/memory"

test("bounded reads admit the exact byte extent and reject a larger regular file", async () => {
  await using dir = await memoryDirectory()
  const file = path.join(dir.path, "data")
  await fs.writeFile(file, "four")
  expect(await readBoundedFile(file, 4, "sample")).toEqual(Buffer.from("four"))
  await expect(readBoundedFile(file, 3, "sample")).rejects.toThrow("sample exceeds 3 bytes")
  await expect(readRegularFile(file, "sample", undefined, undefined, 3)).rejects.toThrow("sample exceeds 3 bytes")
  await expect(nativeToolFiles.readBounded(dir.path, 4, "sample")).rejects.toThrow("sample is not a regular file")
})

test("directory pages follow only selected links under bounded concurrency", async () => {
  await using dir = await memoryDirectory()
  const folder = path.join(dir.path, "target")
  await fs.mkdir(folder)
  const links = Array.from({ length: 32 }, (_, i) => "link" + String(i).padStart(2, "0"))
  for (const name of links) await fs.symlink(folder, path.join(dir.path, name), "junction")
  let active = 0,
    peak = 0,
    calls = 0
  const files = {
    ...nativeToolFiles,
    stat: async (name: string) => {
      calls++
      peak = Math.max(peak, ++active)
      try {
        await Bun.sleep(1)
        return await fs.stat(name)
      } finally {
        active--
      }
    },
  }
  const page = await readDirectoryPage(files, dir.path, 3, 1)
  expect({ names: page.sliced, total: page.total, calls }).toEqual({ names: ["link02/"], total: 33, calls: 1 })
  const all = await readDirectoryPage(files, dir.path, 1, 32)
  expect(all.sliced).toEqual(links.map((name) => name + "/"))
  expect(peak).toBe(8)
})
