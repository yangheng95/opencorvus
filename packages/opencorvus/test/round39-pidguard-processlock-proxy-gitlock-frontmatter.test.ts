import { describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PidGuard } from "@/shell/pid-guard"
import { prepareGitIndexLock } from "@/util/git-index-lock"
import { authenticatedProxyUrl } from "@/util/network-proxy"
import { withSharedJsonFactLock } from "@/util/process-lock"
import { tmpdir } from "./fixture/fixture"

describe("Round 39: PidGuard lazy recovery and non-POSIX shell fast path", () => {
  test("skips guard script creation for cmd/powershell and recovers after a transient filesystem write failure", async () => {
    const mkdirSpy = spyOn(fs, "mkdir")
    try {
      const cmdEnv = await PidGuard.env("C:\\Windows\\System32\\cmd.exe")
      const pwshEnv = await PidGuard.env("pwsh.exe")
      expect(Object.keys(cmdEnv)).toEqual(["OPENCORVUS_PROTECTED_PIDS"])
      expect(Object.keys(pwshEnv)).toEqual(["OPENCORVUS_PROTECTED_PIDS"])
      expect(mkdirSpy).toHaveBeenCalledTimes(0)

      mkdirSpy.mockRejectedValueOnce(new Error("transient guard mkdir fault"))
      await expect(PidGuard.env("/bin/bash")).rejects.toThrow("transient guard mkdir fault")
    } finally {
      mkdirSpy.mockRestore()
    }

    const recovered = await PidGuard.env("/bin/bash")
    expect(recovered.OPENCORVUS_PROTECTED_PIDS).toBe(PidGuard.protectedPids())
    expect(recovered.BASH_ENV).toContain("pid-guard.sh")
  })
})

describe("Round 39: withSharedJsonFactLock normalized in-process key", () => {
  test("serializes path-variant callers through a single normalized in-process lock key", async () => {
    await using root = await tmpdir()
    const canonicalFile = path.join(root.path, "FactStore.json")
    const variantFile =
      process.platform === "win32"
        ? canonicalFile.replaceAll("\\", "/").toLowerCase()
        : path.join(root.path, ".", "FactStore.json")
    const locks = new Map<string, Promise<unknown>>()
    const events: string[] = []
    const firstEntered = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()

    const first = withSharedJsonFactLock({
      locks,
      filepath: canonicalFile,
      empty: "{}",
      run: async () => {
        events.push("first:start")
        firstEntered.resolve()
        await releaseFirst.promise
        events.push("first:end")
        return "first"
      },
    })

    await firstEntered.promise
    const second = withSharedJsonFactLock({
      locks,
      filepath: variantFile,
      empty: "{}",
      run: async () => {
        events.push("second:start")
        events.push("second:end")
        return "second"
      },
    })

    await Bun.sleep(20)
    expect(locks.size).toBe(1)
    expect(events).toEqual(["first:start"])
    releaseFirst.resolve()
    expect(await Promise.all([first, second])).toEqual(["first", "second"])
    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"])
  })
})

describe("Round 39: authenticatedProxyUrl scheme and control-char validation", () => {
  test("accepts http/https proxy URLs while rejecting non-HTTP schemes and ASCII control characters", () => {
    expect(authenticatedProxyUrl("http://127.0.0.1:7890", "user", "p@ss")).toBe("http://user:p%40ss@127.0.0.1:7890/")
    expect(authenticatedProxyUrl("https://proxy.example.test:8443")).toBe("https://proxy.example.test:8443/")

    for (const badScheme of ["file:///etc/passwd", "data:text/plain,hello", "ftp://proxy.example.test:21"]) {
      expect(() => authenticatedProxyUrl(badScheme)).toThrow("Unsupported network proxy URL scheme:")
    }
    for (const controlUrl of [
      "http://127.0.0.1\r\n:7890",
      "http://127.0.0.1\n:7890",
      "http://127.0.0.1\t:7890",
      "http://127.0.0.1\0:7890",
    ]) {
      expect(() => authenticatedProxyUrl(controlUrl)).toThrow("Network proxy URL cannot contain control characters")
    }
  })
})

describe("Round 39: prepareGitIndexLock causal failure preservation", () => {
  test("combines primary preparation error and post-close verification error into AggregateError", async () => {
    await using root = await tmpdir()
    const indexPath = path.join(root.path, "index")
    const preparedIndex = path.join(root.path, "prepared-index")
    await fs.writeFile(indexPath, "current-index-bytes")
    await fs.writeFile(preparedIndex, "next-index-bytes")

    const lstatSpy = spyOn(fs, "lstat").mockRejectedValueOnce(new Error("simulated lstat failure"))
    let caught: unknown
    try {
      await prepareGitIndexLock({
        indexPath,
        predecessor: Buffer.from("stale-predecessor-bytes"),
        preparedIndex,
        label: "round39-test",
      })
    } catch (error) {
      caught = error
    } finally {
      lstatSpy.mockRestore()
    }

    expect(caught).toBeInstanceOf(AggregateError)
    const aggregate = caught as AggregateError
    expect(aggregate.errors.map((err) => (err instanceof Error ? err.message : String(err)))).toEqual([
      "Canonical Git index changed during checkpoint preparation: round39-test",
      "simulated lstat failure",
    ])
  })
})
