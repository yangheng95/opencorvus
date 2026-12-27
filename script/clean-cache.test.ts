import { expect, test } from "bun:test"
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

async function isolatedCache(run: (root: string, script: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "clean-cache-"))
  try {
    const script = path.join(root, "script", "clean-cache.ts")
    await mkdir(path.dirname(script))
    await copyFile(path.join(import.meta.dir, "clean-cache.ts"), script)
    await writeFile(path.join(root, "build.tsbuildinfo"), "cache")
    await run(root, script)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function clean(script: string) {
  const child = Bun.spawn([process.execPath, script], { stdout: "pipe", stderr: "pipe" })
  const [status, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  return { status, stdout, stderr }
}

test("cache cleanup counts completed removals and recognizes an empty second pass", () =>
  isolatedCache(async (root, script) => {
    await mkdir(path.join(root, "packages", "example", ".turbo"), { recursive: true })
    const result = await clean(script)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("2 cache path(s) cleared.")
    expect((await clean(script)).stdout).toContain("0 cache path(s) cleared.")
  }))

test("cache inventory reports an unreadable package directory", () =>
  isolatedCache(async (root, script) => {
    const packages = path.join(root, "packages")
    await writeFile(packages, "file")
    const result = await clean(script)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(packages)
    expect(result.stderr).toContain("ENOTDIR")
  }))

test.skipIf(process.platform !== "win32")("a locked cache reports its path and leaves the success count accurate", () =>
  isolatedCache(async (root, script) => {
    const cache = path.join(root, ".turbo")
    await mkdir(cache)
    const lock = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
      "$f=[IO.File]::Open($env:LOCK_FILE,'Create','ReadWrite','None'); [Console]::WriteLine('locked'); [Console]::ReadLine(); $f.Dispose()",
    ], { env: { ...process.env, LOCK_FILE: path.join(cache, "locked") }, stdin: "pipe", stdout: "pipe" })
    try {
      const ready = await lock.stdout.getReader().read()
      expect(new TextDecoder().decode(ready.value).trim()).toBe("locked")
      const result = await clean(script)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(cache)
      expect(result.stderr).toMatch(/EPERM|EACCES|EBUSY/)
      expect(result.stdout).toContain("1 cache path(s) cleared.")
    } finally {
      lock.stdin.end()
      await lock.exited
    }
  }), 15000)
