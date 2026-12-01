import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { globSync } from "glob"

test("glob reads a literal brace directory and applies its relative ignore rule", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-glob-"))
  try {
    const cwd = path.join(root, "root{7,8}")
    await fs.mkdir(cwd)
    await fs.writeFile(path.join(cwd, "keep.log"), "retained original")
    await fs.writeFile(path.join(cwd, "skip.log"), "ignored original")
    expect(globSync("*.log", { cwd, ignore: ["skip.log"] })).toEqual(["keep.log"])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("glob reports its expansion limit for an amplified ignore rule", () => {
  const ignore = Array.from({ length: 14 }, (_, index) => `**/../x${index}/y${index}`).join("/")
  expect(() => globSync("*", { ignore: [ignore], platform: "posix" })).toThrow(
    "optimizationLevel 2: too many patterns from '**/..'",
  )
})
