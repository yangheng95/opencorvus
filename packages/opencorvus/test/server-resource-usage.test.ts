import { expect, test } from "bun:test"
import { LruCache } from "@opencorvus-ai/util/lru-cache"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs/promises"
import path from "node:path"
import { startCheckpoint } from "../src/storage/checkpoint-worker"
import { ProtocolStore } from "../src/protocol/store"
import { Log } from "../src/util/log"
import { Hono } from "hono"
import { createSerializedSSEWriter, streamGlobalSSE } from "../src/server/sse"
import { EngineGitProcess } from "../src/engine/git-process"
import { memoryDirectory } from "./fixture/memory"
import { copyFixtureGit, runFixtureGit } from "./fixture/fixture"

function usage() {
  Bun.gc(true)
  const { rss, heapUsed, external } = process.memoryUsage()
  return { rss, heapUsed, external }
}

test("sequential checkpoints return a backfilled real database", async () => {
  const filename = path.join(process.env.OPENCORVUS_TEST_PROCESS_ROOT!, "checkpoint-sample.db")
  const db = new SQLite(filename, { create: true })
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE sample(value INTEGER)")
    const samples: ReturnType<typeof usage>[] = []
    for (let i = 0; i <= 320; i++) {
      if (i % 80 === 0) samples.push(usage())
      if (i === 320) break
      db.run("INSERT INTO sample VALUES (?)", [i])
      const result = await startCheckpoint(filename).exited
      expect(result.checkpointed).toEqual(result.log)
    }
    console.log("checkpoint memory", JSON.stringify(samples))
    expect(db.query("SELECT count(*) AS n FROM sample").get()).toEqual({ n: 320 })
  } finally {
    db.close()
  }
}, 90_000)

test("the shared trace cache keeps the eight most recently accessed entries", () => {
  const cache = new LruCache<number, string>(8)
  for (let i = 0; i < 8; i++) cache.set(i, "trace" + i)
  expect(cache.get(0)).toBe("trace0")
  cache.set(8, "trace8")
  expect([...cache.entries()].map(([id]) => id)).toEqual([2, 3, 4, 5, 6, 7, 0, 8])
})

test("task replay retains the newest ordered payloads within its byte budget", async () => {
  const taskID = "tsk_replay_bytes"
  const start = usage()
  for (let i = 0; i < 96; i++) {
    ProtocolStore.dispatchEphemeral({
      aggregate: "task", taskID, sessionID: "ses_live", type: "message.part.updated",
      source: "resource-test", orderKey: String(i),
      payload: { part: { messageID: "msg_a", id: "part_" + i, text: Buffer.alloc(512 * 1024, 32 + i).toString() } },
    })
  }
  await Bun.sleep(0)
  const replay = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
  if (replay.expired) throw new Error("fresh replay required")
  console.log("replay memory", JSON.stringify({ start, end: usage(), events: replay.events.length }))
  expect(replay.events.map(event => event.liveSequence)).toEqual(Array.from({ length: 15 }, (_, i) => 82 + i))
  const liveEpoch = ProtocolStore.currentTaskLiveEpoch(taskID)
  expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 80, { liveEpoch })).toMatchObject({
    expired: true, event: { type: "task.live_replay_expired" },
  })
  expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 81, { liveEpoch })).toEqual(replay)
  ProtocolStore.expireTaskLiveReplayForPeer(taskID)
})

test("backlogged event streams abort with one capacity failure and reconnect in order", async () => {
  const failures: string[] = []
  const app = new Hono().get("/:mode", c => streamGlobalSSE(c, async stream => {
    const writer = createSerializedSSEWriter(stream, error => failures.push((error as Error).message))
    if (c.req.param("mode") === "burst") {
      for (let i = 0; i < 10; i++) void writer.write("x".repeat(1024 * 1024))
    } else {
      void writer.write("first")
      void writer.write("last")
    }
    await writer.idle()
  }))
  const stalled = await app.request("/burst")
  await stalled.text()
  expect(failures).toEqual(["Server-Sent Events backlog exceeded connection capacity"])
  expect(await (await app.request("/recover")).text()).toBe("data: first\n\ndata: last\n\n")
})

test("development log retains complete structured records across byte boundaries", async () => {
  await Log.close()
  await Log.init({ dev: true, print: false })
  expect(Log.Default.enabled("INFO")).toBe(true)
  const activeName = path.basename(Log.file())
  const stem = activeName.slice(0, -4)
  const logger = Log.create({ service: "rotation" })
  const payload = "源".repeat(4096)
  for (let i = 0; i < 3000; i++) logger.info("sample", { i, payload })
  logger.error("final failure", { i: 3000 })
  await Log.flush()
  const files = (await Log.files()).filter(file => file.name === activeName || file.name.startsWith(`${stem}.`))
  console.log("log sizes", JSON.stringify(files.map(file => [file.name, file.size])))
  expect(files.map(file => file.name).sort()).toEqual([`${stem}.1.log`, `${stem}.2.log`, activeName].sort())
  const retained: number[] = []
  for (const file of [`${stem}.2.log`, `${stem}.1.log`, activeName]) {
    const segment = files.find(entry => entry.name === file)!
    expect(segment.size).toBeLessThanOrEqual(8 * 1024 * 1024)
    const records = (await fs.readFile(segment.path, "utf8")).trimEnd().split("\n").map(line => JSON.parse(line))
    expect(records[0].data.payload).toBe(payload)
    retained.push(...records.map(record => record.data.i))
  }
  expect(retained).toEqual(Array.from({ length: retained.length }, (_, i) => 3001 - retained.length + i))
  expect(JSON.parse((await Log.read({ lines: 1 })).lines[0]!)).toMatchObject({ level: "error", data: { i: 3000 } })
}, 30_000)

test("oversized error diagnostics retain their subject and fit a single production segment", async () => {
  await Log.init({ print: false })
  Log.create({ service: "large-report" }).error("report failed", { error: "file unavailable", detail: "x".repeat(9 * 1024 * 1024) })
  await Log.flush()
  const current = (await Log.files()).find(file => file.current)!
  expect(current.size).toBeLessThanOrEqual(8 * 1024 * 1024)
  expect(JSON.parse((await Log.read({ lines: 1 })).lines[0]!)).toMatchObject({
    service: "large-report", level: "error", message: "report failed",
    data: { truncated: true, error: "file unavailable", originalBytes: expect.any(Number) },
  })
}, 30_000)

test("checkpoint enumeration and raw import honor project and generated file rules", async () => {
  await using directory = await memoryDirectory()
  const workTree = directory.path
  await copyFixtureGit(workTree, "unborn")
  const gitDir = path.join(workTree, ".git")
  const target = { gitDir, workTree }
  const files = {
    ".gitignore": "private/\n!example.npz\n",
    "src/main.py": "print(42)\n",
    "results/notes.md": "experiment\n",
    "example.npz": "explicit",
    "tracked.zip": "tracked",
    ".venv/Lib/python.py": Buffer.alloc(4 * 1024 * 1024, 1),
    "results/study.npz": Buffer.alloc(8 * 1024 * 1024, 2),
    "large.zip": Buffer.alloc(4 * 1024 * 1024, 3),
    "private/ignored": "private",
  }
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(workTree, name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
  await runFixtureGit(workTree, ["add", "tracked.zip"])
  const selected = await EngineGitProcess.snapshotPaths(target)
  const sources = await Promise.all(selected.map(async (name, i) => {
    const absolutePath = path.join(workTree, name)
    const stat = await fs.stat(absolutePath)
    return { mark: i + 1, content: { kind: "file" as const, absolutePath, fingerprint: {
      device: stat.dev, inode: stat.ino, mode: stat.mode, size: stat.size,
      modifiedMilliseconds: stat.mtimeMs, changedMilliseconds: stat.ctimeMs,
    } } }
  }))
  const start = performance.now()
  const imported = await EngineGitProcess.importRawBlobs(target, sources, path.join(gitDir, "marks"), "sha1")
  console.log("import", JSON.stringify({ paths: selected, bytes: sources.reduce((n, s) => n + s.content.fingerprint.size, 0), ms: performance.now() - start }))
  expect(selected).toEqual([".gitignore", "example.npz", "results/notes.md", "src/main.py", "tracked.zip"])
  expect(imported.objectIDs.size).toBe(5)
  expect(sources.reduce((n, s) => n + s.content.fingerprint.size, 0)).toBe(58)
  expect(await EngineGitProcess.sourceSnapshotPaths(workTree)).toEqual(
    [".gitignore", ".venv/Lib/python.py", "example.npz", "large.zip", "results/notes.md",
      "results/study.npz", "src/main.py", "tracked.zip"],
  )
}, 30_000)
