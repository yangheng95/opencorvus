import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { runFixtureGit, tmpdir } from "./fixture/fixture"
import { memoryProject } from "./fixture/memory"

describe("memory Project lifecycle", () => {
  test("each copy owns its root commit, local identity and tracked seed", async () => {
    const history = ["log", "--format=%s %an <%ae>"]
    const marker = ["show", "HEAD:.opencorvus-test-project-identity"]
    await using first = await memoryProject("first project")
    await runFixtureGit(first.path, ["config", "user.name", "Local Author"])
    await using second = await memoryProject("second project")
    await using plain = await tmpdir({ git: true })

    expect(await runFixtureGit(first.path, marker)).toBe("first project")
    expect(await runFixtureGit(second.path, marker)).toBe("second project")
    expect(await runFixtureGit(second.path, history)).toBe("root OpenCorvus Test <opencorvus-test@example.invalid>")
    expect(await runFixtureGit(plain.path, history)).toBe("root commit OpenCorvus Test <opencorvus-test@example.invalid>")
    expect(await runFixtureGit(first.path, ["config", "--local", "user.name"])).toBe("Local Author")
    expect(await runFixtureGit(second.path, ["config", "--local", "user.name"])).toBe("OpenCorvus Test")
  }, 60_000)

  test("settles supervised Project processes before removing the fixture directory", async () => {
    const project = await memoryProject("supervised-process-settlement")
    const owner = "test:memory-project-lifecycle"
    let disposed = false
    try {
      const handle = await ProcessSupervisor.spawnHostCommand({
        executable: process.execPath,
        args: ["-e", "setInterval(() => {}, 1_000)"],
        cwd: project.path,
        owner,
      })

      expect(ProcessSupervisor.metricsSnapshot().owners[owner]).toEqual({ count: 1, pids: [handle.pid] })
      await project[Symbol.asyncDispose]()
      disposed = true
      await expect(handle.settled).resolves.toBeUndefined()
      expect(ProcessSupervisor.metricsSnapshot()).toEqual({ live: 0, owners: {} })
      await expect(fs.stat(project.path)).rejects.toMatchObject({ code: "ENOENT", path: project.path })
    } finally {
      if (!disposed) await project[Symbol.asyncDispose]()
    }
  }, 30_000)
})
