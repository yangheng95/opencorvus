import { expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { Instance } from "@/project/instance"
import { Database } from "@/storage/db"
import { ProtocolStore } from "@/protocol/store"
import { EngineEventLog } from "@/engine/event-log"
import { ServeRuntimeMemoryMetrics } from "@/runtime/memory-metrics"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryDirectory } from "./fixture/memory"
import { copyFixtureGit } from "./fixture/fixture"

test("calendar lookup finds the newest visible update after a date boundary", async () => {
  await using directory = await memoryDirectory()
  await copyFixtureGit(directory.path, "unborn")
  await Instance.provide({ directory: directory.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Calendar" })
    expect(Database.allFinalized("PRAGMA cache_size")).toEqual([{ cache_size: -16384 }])
    expect(Database.allFinalized("PRAGMA mmap_size")).toEqual([{ mmap_size: 0 }])
    const created = session.time.created + 48 * 3600_000
    const id = Identifier.ascending("message")
    await Session.persistMessage({
      info: { id, sessionID: session.id, role: "user", author: "user", agent: "chat",
        time: { created }, model: { providerID: "test", modelID: "test" } },
      parts: [{ id: Identifier.ascending("part"), type: "text", text: "Next date", sessionID: session.id, messageID: id }],
    })
    const current = Database.readSnapshot(db =>
      SessionRuntimeContext.latestActiveCalendarInTransaction(db, session.id, session.time.created))
    expect(current).toBe(SessionRuntimeContext.formatCalendar(new Date(created)))
  } })
}, 120_000)

test("a settled Task retires its event log context while another Task remains active", async () => {
  await using directory = await memoryDirectory()
  await copyFixtureGit(directory.path, "unborn")
  await Instance.provide({ directory: directory.path, fn: async () => {
    const create = (title: string) => createEngineGitCheckpointTask({ projectPath: directory.path, title })
    const first = await create("First")
    const second = await create("Second")
    EngineEventLog.init()
    const emit = (taskID: string, type: string) => ProtocolStore.dispatchEphemeral({
      aggregate: "task", taskID, type, orderKey: taskID, source: "task-test", payload: { taskID },
    })
    try {
      emit(first, "task.created")
      emit(second, "task.created")
      await Bun.sleep(0)
      expect((await ServeRuntimeMemoryMetrics.providerSnapshots())["task-event-log"]).toEqual({ activeContexts: 2 })
      emit(first, "task.settled")
      await Bun.sleep(0)
      expect((await ServeRuntimeMemoryMetrics.providerSnapshots())["task-event-log"]).toEqual({ activeContexts: 1 })
    } finally { EngineEventLog.disposeForTest() }
  } })
}, 120_000)
