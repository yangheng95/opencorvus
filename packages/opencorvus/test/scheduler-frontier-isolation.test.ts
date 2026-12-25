import { afterEach, expect, spyOn, test } from "bun:test"
import { Instance } from "@/project/instance"
import { AutomationService } from "@/scheduler/automation-service"
import { AutomationDefinitionTombstoneTable } from "@/scheduler/automation.sql"
import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("a malformed due definition reports its own identity while another project settles and logs bounded diagnostics", async () => {
  await using first = await memoryProject("bad-frontier")
  await using second = await memoryProject("healthy-frontier")
  await Log.init({ dev: true, print: false, level: "INFO" })
  const prompt = "inspect the private workbook"
  const create = (directory: string, name: string) =>
    Instance.provide({
      directory,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: name })
        return AutomationService.create({
          target: { scope: "session", sessionId: session.id },
          name,
          prompt,
          recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        })
      },
    })
  const bad = await create(first.path, "bad")
  const good = await create(second.path, "good")
  Database.immediateTransaction((db) => {
    // Simulate a retained frontier whose revision has already been retired.
    db.insert(AutomationDefinitionTombstoneTable)
      .values({
        id: Identifier.ascending("automation"),
        definition_id: bad.id,
        revision: 2,
        time_created: Date.now(),
      })
      .run()
  })
  using wake = AutomationService.TestHooks.installWakeExecutor(async (input) => ({
    sessionID: input.sessionID!,
    messageID: input.messageID!,
    activation: Promise.resolve({ owner: new AbortController().signal }),
    completion: Promise.resolve({ ok: true as const }),
  }))
  using capacity = AutomationService.TestHooks.installExecutionCapacity(1)
  using clock = spyOn(Date, "now").mockImplementation(() => Math.max(bad.nextRun!, good.nextRun!) + 10)
  await expect(AutomationService.TestHooks.runDueWithSignal(AbortSignal.timeout(15_000))).rejects.toThrow(
    "lost its immutable definition revision",
  )
  const runs = AutomationService.listRuns(good.id)
  expect(runs[0]).toMatchObject({ outcome: "succeeded" })
  const projectId = await Instance.provide({ directory: second.path, fn: () => Instance.project.id })
  const query = "payrollpassage"
  const note = Memory.writeFile({ projectId, title: "Private", key: "note", source: "user", content: query })
  expect(Memory.search({ projectId, query })[0].fileId).toBe(note.id)
  await Log.flush()
  const lines = (await Log.read({ lines: 500 })).lines.map((line) => JSON.parse(line))
  const fields = (message: string) => lines.find((row) => row.message === message)?.data
  expect(fields("executing automation")).toEqual({
    jobId: good.id,
    fireID: runs[0].fireId,
    promptLength: prompt.length,
  })
  expect(fields("created memory file")).toEqual({
    id: note.id,
    titleLength: 7,
    source: "user",
    kind: note.kind,
    keyLength: 4,
  })
  expect(fields("full-text search")).toEqual({ queryLength: query.length, projectId, resultUnit: "chunk", found: 1 })
}, 60_000)
