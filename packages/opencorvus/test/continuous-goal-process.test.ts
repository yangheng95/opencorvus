import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { createManagedTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { memoryProject } from "./fixture/memory"
import { beforeQuery } from "./fixture/peer-commit"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { createContinuousGoal, readContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"

const worker = path.join(import.meta.dir, "fixture", "continuous-goal-process-worker.ts")
const config = "--config=" + path.join(import.meta.dir, "empty-bunfig.toml")

function goalResult(stdout: string) {
  const line = stdout.split(/\r?\n/).findLast(line => line.startsWith("[goal-result]"))
  if (!line) throw new Error("Goal worker did not return its fact result.")
  return JSON.parse(line.slice("[goal-result]".length))
}

test("a goal read concurrent with archiving yields the revision that owns its status", async () => {
  await using project = await memoryProject("goal-revision")
  const directory = project.path
  const archived = await Instance.provide({ directory, fn: async () => {
    const session = await Session.create({ kind: "assistant" })
    const owner = resolveGoalOwner({ kind: "chat", id: session.id })
    const original = createContinuousGoal(owner, {
      objective: "Keep the accepted status tied to its own revision", requestID: "create",
    }, "user")
    await Database.awaitEffectIdle(30_000)
    let committed: string | undefined
    using observe = beforeQuery("FROM provider_usage_event", () => {
      const archived = execFileSync(process.execPath, [config, worker, "archive", directory, session.id], {
        cwd: path.join(import.meta.dir, ".."), windowsHide: true, timeout: 90_000, encoding: "utf8",
      })
      committed = goalResult(archived).revision
    })
    const during = Database.use(() => readContinuousGoal(owner))
    const after = readContinuousGoal(owner)!
    expect(committed).toEqual(expect.any(String))
    expect(after).toMatchObject({ id: original.id, revision: committed, status: "paused", reason: "owner_archived" })
    expect(during).toEqual(original)
    return { owner, after }
  } })
  await Instance.disposeAll()
  await Instance.provide({ directory, fn: async () => {
    expect(readContinuousGoal(archived.owner)).toEqual(archived.after)
  } })
}, 120_000)

test("independent processes converge on one goal reservation and restore the paused revision", async () => {
  await using project = await memoryProject()
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Goal process test requires isolated repository runner.")
  const runtime = await createManagedTemporaryDirectory(root, "goal-facts-")
  const run = async (mode: string, sessionID?: string) => {
    const child = Bun.spawn(
      [
        process.execPath,
        config,
        worker,
        mode,
        project.path,
        ...(sessionID ? [sessionID] : []),
      ],
      {
        cwd: path.join(import.meta.dir, ".."),
        env: { ...process.env, OPENCORVUS_HOME: runtime },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if (code !== 0) throw new Error("Goal worker failed: " + stderr + stdout)
    return goalResult(stdout)
  }
  try {
    const created = await run("create")
    const race = await Promise.all([run("admit", created.sessionID), run("admit", created.sessionID)])
    expect(race.map((entry) => entry.request.id)).toEqual([race[0].request.id, race[0].request.id])
    expect(race.map((entry) => entry.goal.turnsAccepted)).toEqual([1, 1])
    const paused = await run("pause", created.sessionID)
    const restored = await run("read", created.sessionID)
    expect(restored).toEqual(paused)
    expect(restored).toMatchObject({ id: created.goal.id, turnsAccepted: 1, status: "paused", turnBudget: 2 })
  } finally {
    await removeManagedDirectoryTree(runtime)
  }
}, 120_000)
