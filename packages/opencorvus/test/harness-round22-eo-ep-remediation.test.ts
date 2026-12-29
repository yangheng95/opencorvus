import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionSummary } from "@/session/summary"
import { MessageTable, PartTable, SessionEventTable } from "@/session/session.sql"
import { Snapshot } from "@/snapshot"
import { Ripgrep } from "@/file/ripgrep"
import { SystemTerminal } from "@/system-terminal"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { rewindTask, clearRewindCursor } from "@/engine/rewind"
import { projectTaskTurnArtifacts, readTurnArtifactDetails } from "@/conversation/turn-artifacts"
import { tmpdir } from "./fixture/fixture"

describe("Round 22 Slices EO-EP positive behavioral remediation contracts", () => {
  test(
    "EO-01: SessionSummary.diff skips legacy cross-worktree rollout-imported assistants without failing on foreign snapshot hashes",
    async () => {
      await using tmpA = await tmpdir({ git: true })
      await using tmpD = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmpD.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "EO-01 Legacy Rollout Target" })
          const userID = Identifier.ascending("message")
          const assistantID = Identifier.ascending("message")
          const now = Date.now()
          // Persist a legacy rollout-imported assistant (no copySources, no rolloutImportedMessageIDs)
          // whose path.root points to another project worktree and whose patch hash only existed in tmpA.
          Database.transaction((db) => {
            db.insert(MessageTable)
              .values({
                id: userID,
                session_id: session.id,
                time_created: now - 10_000,
                time_updated: now - 10_000,
                data: {
                  role: "user",
                  time: { created: now - 10_000 },
                  agent: "coding",
                  model: { providerID: "mock", modelID: "stream" },
                } as any,
              })
              .run()
            const assistantData = {
              role: "assistant",
              author: "assistant",
              parentID: userID,
              modelID: "stream",
              providerID: "mock",
              mode: "coding",
              agent: "coding",
              path: { cwd: tmpA.path, root: tmpA.path },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: now - 9_000 },
            }
            db.insert(MessageTable)
              .values({
                id: assistantID,
                session_id: session.id,
                time_created: now - 9_000,
                time_updated: now - 9_000,
                data: assistantData as any,
              })
              .run()
            db.insert(PartTable)
              .values([
                {
                  id: Identifier.ascending("part"),
                  message_id: assistantID,
                  time_created: now - 8_900,
                  time_updated: now - 8_900,
                  data: { type: "step-start", snapshot: "1111111111111111111111111111111111111111" } as any,
                },
                {
                  id: Identifier.ascending("part"),
                  message_id: assistantID,
                  time_created: now - 8_500,
                  time_updated: now - 8_500,
                  data: {
                    type: "patch",
                    hash: "1111111111111111111111111111111111111111",
                    files: ["note.txt"],
                  } as any,
                },
                {
                  id: Identifier.ascending("part"),
                  message_id: assistantID,
                  time_created: now - 8_100,
                  time_updated: now - 8_100,
                  data: { type: "step-finish", snapshot: "2222222222222222222222222222222222222222", reason: "stop", cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } as any,
                },
              ])
              .run()
            db.update(MessageTable)
              .set({ data: { ...assistantData, time: { created: now - 9_000, completed: now - 8_000 } } as any })
              .where(eq(MessageTable.id, assistantID))
              .run()
            db.insert(SessionEventTable)
              .values({
                session_id: session.id,
                seq: 1,
                kind: "assistant_turn",
                ref_id: assistantID,
                payload: { message_id: assistantID },
                time_created: now - 9_000,
              })
              .run()
          })

          const ranges = SessionSummary.snapshotRangesForSession(session.id, userID)
          expect(ranges).toEqual([])
          const scopedDiff = await SessionSummary.diff({ sessionID: session.id, messageID: userID })
          expect(scopedDiff).toEqual([])
        },
      })
    },
    30_000,
  )

  test(
    "EO-02: deleting a mutating assistant message recomputes and clears saved session diff and summary counters",
    async () => {
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          await Config.update({ snapshot: true })
          const notePath = path.join(tmp.path, "note.txt")
          await fs.writeFile(notePath, "base\n", "utf8")
          const beforeHash = await Snapshot.track()
          expect(beforeHash).toBeTruthy()
          await fs.writeFile(notePath, "base\nchanged-by-assistant\n", "utf8")
          const afterHash = await Snapshot.track()
          expect(afterHash).toBeTruthy()

          const session = await Session.create({ kind: "assistant", title: "EO-02 Delete Diff Sync" })
          const userID = Identifier.ascending("message")
          const assistantID = Identifier.ascending("message")
          const now = Date.now() + 100
          Database.transaction((db) => {
            db.insert(MessageTable)
              .values({
                id: userID,
                session_id: session.id,
                time_created: now,
                time_updated: now,
                data: {
                  role: "user",
                  time: { created: now },
                  agent: "coding",
                  model: { providerID: "mock", modelID: "stream" },
                } as any,
              })
              .run()
            const assistantData = {
              role: "assistant",
              author: "assistant",
              parentID: userID,
              modelID: "stream",
              providerID: "mock",
              mode: "coding",
              agent: "coding",
              path: { cwd: tmp.path, root: tmp.path },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: now + 10 },
            }
            db.insert(MessageTable)
              .values({
                id: assistantID,
                session_id: session.id,
                time_created: now + 10,
                time_updated: now + 10,
                data: assistantData as any,
              })
              .run()
            db.insert(PartTable)
              .values([
                {
                  id: Identifier.ascending("part"),
                  message_id: assistantID,
                  time_created: now + 15,
                  time_updated: now + 15,
                  data: { type: "step-start", snapshot: beforeHash! } as any,
                },
                {
                  id: Identifier.ascending("part"),
                  message_id: assistantID,
                  time_created: now + 25,
                  time_updated: now + 25,
                  data: { type: "patch", hash: beforeHash!, files: ["note.txt"] } as any,
                },
                {
                  id: Identifier.ascending("part"),
                  message_id: assistantID,
                  time_created: now + 35,
                  time_updated: now + 35,
                  data: {
                    type: "step-finish",
                    snapshot: afterHash!,
                    reason: "stop",
                    cost: 0,
                    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                  } as any,
                },
              ])
              .run()
            db.update(MessageTable)
              .set({ data: { ...assistantData, time: { created: now + 10, completed: now + 50 } } as any })
              .where(eq(MessageTable.id, assistantID))
              .run()
          })

          await SessionSummary.summarize({ sessionID: session.id })
          const initialDiff = await SessionSummary.diff({ sessionID: session.id })
          expect(initialDiff.length).toBe(1)
          expect(initialDiff[0]!.file).toBe("note.txt")
          const beforeSession = await Session.get(session.id)
          expect(beforeSession.summary?.files).toBe(1)

          await Session.removeMessage({ sessionID: session.id, messageID: assistantID })

          const afterDiff = await SessionSummary.diff({ sessionID: session.id })
          expect(afterDiff).toEqual([])
          const afterSession = await Session.get(session.id)
          expect(afterSession.summary).toEqual({ additions: 0, deletions: 0, files: 0 })
        },
      })
    },
    30_000,
  )

  test(
    "EO-03: Task turn-artifacts and turn-artifacts/detail respect active task rewind cursor and restore when cleared",
    async () => {
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const root = await Session.create({ kind: "root", title: "EO-03 Task Root" })
          const taskID = Identifier.ascending("task")
          const sessionID = root.id
          const t0 = Date.now()
          Database.use((db) =>
            db
              .insert(EngineTaskTable)
              .values({
                id: taskID,
                project_id: Instance.project.id,
                session_id: sessionID,
                title: "EO-03 Rewind Artifacts",
                request: "Produce two settled turns",
                product_pillar: "code",
                time_created: t0,
              })
              .run(),
          )
          const u1 = Identifier.ascending("message")
          const a1 = Identifier.ascending("message")
          const u2 = Identifier.ascending("message")
          const a2 = Identifier.ascending("message")
          const insertTurn = (userID: string, assistantID: string, ts: number, label: string) => {
            Database.transaction((db) => {
              const assistantData = {
                role: "assistant",
                author: "assistant",
                parentID: userID,
                modelID: "stream",
                providerID: "mock",
                mode: "coding",
                agent: "coding",
                path: { cwd: tmp.path, root: tmp.path },
                cost: 0,
                tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                time: { created: ts + 10 },
              }
              db.insert(MessageTable)
                .values([
                  {
                    id: userID,
                    session_id: sessionID,
                    time_created: ts,
                    time_updated: ts,
                    data: {
                      role: "user",
                      time: { created: ts },
                      agent: "coding",
                      model: { providerID: "mock", modelID: "stream" },
                    } as any,
                  },
                  {
                    id: assistantID,
                    session_id: sessionID,
                    time_created: ts + 10,
                    time_updated: ts + 10,
                    data: assistantData as any,
                  },
                ])
                .run()
              db.insert(PartTable)
                .values({
                  id: Identifier.ascending("part"),
                  message_id: assistantID,
                  time_created: ts + 15,
                  time_updated: ts + 15,
                  data: { type: "text", text: label } as any,
                })
                .run()
              db.update(MessageTable)
                .set({ data: { ...assistantData, time: { created: ts + 10, completed: ts + 20 } } as any })
                .where(eq(MessageTable.id, assistantID))
                .run()
              EngineProtocol.emitInTransaction(
                Event.TaskSettled,
                {
                  taskID,
                  assistantMessageID: assistantID,
                  ingressID: Identifier.ascending("artifact"),
                  dispositionID: Identifier.ascending("artifact"),
                  summary: label,
                },
                { source: "test.eo03", emittedAt: ts + 25 },
              )
            })
          }
          insertTurn(u1, a1, t0 + 100, "Turn 1 reply")
          insertTurn(u2, a2, t0 + 500, "Turn 2 reply")

          expect(projectTaskTurnArtifacts({ taskID }).map((row) => row.messageID)).toEqual([a1, a2])

          await rewindTask({
            taskID,
            anchor: { kind: "cursorTime", cursorTime: t0 + 50 },
            reason: "rewind to task creation",
          })
          expect(projectTaskTurnArtifacts({ taskID })).toEqual([])
          expect(await readTurnArtifactDetails(taskID, "task")).toEqual([])

          await rewindTask({
            taskID,
            anchor: { kind: "message", sessionID, messageID: a1 },
            reason: "rewind to first settled assistant",
          })
          expect(projectTaskTurnArtifacts({ taskID }).map((row) => row.messageID)).toEqual([a1])

          await clearRewindCursor(taskID)
          expect(projectTaskTurnArtifacts({ taskID }).map((row) => row.messageID)).toEqual([a1, a2])
        },
      })
    },
    30_000,
  )

  test("EP-02: Ripgrep.searchHost validates invalid regex even when glob excludes explicit file path", async () => {
    await using tmp = await tmpdir({ git: true })
    await fs.mkdir(path.join(tmp.path, "src"), { recursive: true })
    await fs.writeFile(path.join(tmp.path, "src", "main.ts"), "export const x = 1\n", "utf8")

    let caught: unknown
    try {
      await Ripgrep.searchHost({
        cwd: tmp.path,
        path: "src/main.ts",
        glob: ["*.xyz"],
        pattern: "[",
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Ripgrep.InvalidQueryError)
    expect((caught as Ripgrep.InvalidQueryError).data.kind).toBe("regex")

    const literalMatches = await Ripgrep.searchHost({
      cwd: tmp.path,
      path: "src/main.ts",
      glob: ["*.xyz"],
      pattern: "[",
      fixedStrings: true,
    })
    expect(literalMatches).toEqual([])
  })

  test("EP-03: SystemTerminal.OpenInput rejects unrecognized fields while accepting valid cwd and profileID", () => {
    const valid = SystemTerminal.OpenInput.safeParse({ cwd: "D:\\project", profileID: "cmd" })
    expect(valid.success).toBe(true)

    const invalid = SystemTerminal.OpenInput.safeParse({ cwd: "D:\\project", profileID: "cmd", extra: true })
    expect(invalid.success).toBe(false)
    if (!invalid.success) {
      expect(invalid.error.issues[0]?.code).toBe("unrecognized_keys")
    }
  })
})
