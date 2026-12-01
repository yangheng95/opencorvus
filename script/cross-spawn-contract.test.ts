import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"

const packageRequire = createRequire(new URL("../packages/opencorvus/package.json", import.meta.url))
const crossSpawn = createRequire(packageRequire.resolve("@modelcontextprotocol/sdk/client/index.js"))("cross-spawn")

test("cross-spawn retains exact original arguments through an executable", () => {
  const values = ["", "a b", '"quoted"', "中文 \\ original", "%UNCHANGED%", "!UNCHANGED!"]
  const result = crossSpawn.sync(
    process.execPath,
    ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", ...values],
    { encoding: "utf8" },
  )
  expect({ status: result.status, values: JSON.parse(result.stdout) }).toEqual({ status: 0, values })
})

test.skipIf(process.platform !== "win32")("cross-spawn preserves forwarded batch arguments and reports an unencodable line break", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-spawn-"))
  try {
    const script = path.join(root, "capture.cjs")
    const batch = path.join(root, "capture.cmd")
    await fs.writeFile(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)))")
    await fs.writeFile(batch, `@echo off\r\n@"${process.execPath}" "${script}" %*\r\n`)
    const values = ['" & echo owned-marker & "', "%OWNED_VALUE%", "!OWNED_VALUE!", "中文 原件"]
    const result = crossSpawn.sync(batch, values, {
      encoding: "utf8",
      env: { ...process.env, OWNED_VALUE: "expanded", "OWNED_VALUE^": "expanded" },
    })
    expect({ status: result.status, values: JSON.parse(result.stdout) }).toEqual({ status: 0, values })
    expect(() => crossSpawn.sync(batch, ["first\nsecond"])).toThrow(TypeError)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
