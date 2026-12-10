import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { Tool } from "@/tool/tool"
import { ToolLiveMetadataSink } from "@/tool/live-metadata-sink"
import { Bus } from "@/bus"
import { FileWatcher } from "@/file/watcher"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { Identifier } from "@/id/id"
import { Database, eq } from "@/storage/db"
import { ToolPartProgressTable } from "@/session/session.sql"
import { EngineTaskTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding, insertTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { projectConversationTransportPart } from "@/conversation/transport"
import {
  conversationToolFileChanges,
  CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
} from "@opencorvus-ai/transport-protocol"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const before = "阶段：准备\n" + "已核对的原始正文。\n".repeat(600)
const after = before.replace("准备", "完成")
const shared = "状态：待复核\n"
const external = shared + "协作者补充：单据已收到。\n"

for (const mode of ["add", "update", "move", "delete"] as const)
  for (const task of [false, true])
    for (const stop of ["conflict", "cancel"] as const)
      test(`${mode} retains its actual completed comparison after ${stop} and reopen (${task ? "Task native" : "conversation"})`, async () => {
        await using project = await memoryProject()
        await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
        await fs.writeFile(path.join(project.path, ".opencorvus/opencorvus.jsonc"), '{"formatter":false}')
        const first = path.join(project.path, "stage.txt"),
          second = path.join(project.path, "shared.txt")
        if (mode !== "add") await fs.writeFile(first, before)
        await fs.writeFile(second, shared)
        const receipt = await Instance.provide({
          directory: project.path,
          fn: async () => {
            const session = await Session.create({ kind: "assistant", title: "Partial patch comparison" })
            const user = await Session.updateMessage({
              id: Identifier.ascending("message"),
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: { providerID: "test", modelID: "tool-facts" },
              time: { created: Date.now() },
            })
            const assistant = await Session.updateMessage({
              id: Identifier.ascending("message"),
              parentID: user.id,
              sessionID: session.id,
              role: "assistant",
              author: "coding",
              agent: "coding",
              providerID: "test",
              modelID: "tool-facts",
              time: { created: Date.now() },
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
            })
            const now = Date.now()
            const prefix =
              mode === "add"
                ? `*** Add File: stage.txt\n${after
                    .trimEnd()
                    .split("\n")
                    .map((line) => `+${line}`)
                    .join("\n")}`
                : mode === "delete"
                  ? "*** Delete File: stage.txt"
                  : `*** Update File: stage.txt\n${mode === "move" ? "*** Move to: completed.txt\n" : ""}@@\n-阶段：准备\n+阶段：完成`
            const patchText = `*** Begin Patch\n${prefix}\n*** Update File: shared.txt\n@@\n-状态：待复核\n+状态：已复核\n*** End Patch`
            const running = await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: assistant.id,
              type: "tool",
              tool: "apply_patch",
              callID: "call_partial_patch",
              state: { status: "running", input: { patchText }, time: { start: now } },
            })
            if (running.type !== "tool") throw new Error("Canonical Tool Part required")
            const updates: Record<string, any>[] = []
            const sink = new ToolLiveMetadataSink<{ metadata?: Record<string, any> }>(async (update) => {
              updates.push(update.metadata!)
              await Session.appendToolProgress({
                sessionID: session.id,
                messageID: assistant.id,
                partID: running.id,
                ...update,
              })
            })
            const controller = new AbortController()
            const ctx: Tool.Context = {
              sessionID: session.id,
              messageID: assistant.id,
              agent: "coding",
              messages: [],
              abort: controller.signal,
              metadata: (value) => sink.update(value),
              executionSurface: Tool.executionSurface(["apply_patch"], []),
              executionAuthority: {
                kind: "conversation",
                sessionID: session.id,
                projectID: Instance.project.id,
                directory: project.path,
              },
            }
            if (task) {
              const taskID = Identifier.ascending("task")
              const binding = await prepareTaskProcessBinding({
                mode: "native",
                taskID,
                projectID: Instance.project.id,
                rootDirectory: project.path,
                packageRevisionSHA256: "a".repeat(64),
                timeCreated: now,
              })
              Database.transaction((db) => {
                db.insert(EngineTaskTable)
                  .values({
                    id: taskID,
                    project_id: Instance.project.id,
                    session_id: session.id,
                    source: "test",
                    product_pillar: "work",
                    title: "Partial patch",
                    request: "Keep completed evidence",
                    priority: "normal",
                    time_created: now,
                    time_updated: now,
                  })
                  .run()
                insertTaskProcessBinding({ db, payload: binding })
              })
              ctx.executionAuthority = {
                kind: "task",
                taskID,
                sessionID: session.id,
                projectID: Instance.project.id,
                directory: project.path,
              }
            }
            const observed: unknown[] = []
            const stopWatching = Bus.subscribe(FileWatcher.Event.Updated, async (event) => {
              observed.push(event.properties)
              if (event.properties.file !== first) return
              if (stop === "cancel")
                controller.abort(new DOMException("Operator stopped after the first section", "AbortError"))
              else await fs.writeFile(second, external)
            })
            let thrown: unknown
            try {
              await (await ApplyPatchTool.init()).execute({ patchText }, ctx)
            } catch (error) {
              thrown = error
            } finally {
              stopWatching()
              await sink.close()
            }
            expect(thrown).toMatchObject({ name: stop === "cancel" ? "AbortError" : "FileWriteConflictError" })
            const failure = toolFailureCauseFromUnknown({
              error: thrown,
              originSite: "partial-patch-contract",
              classification: "tool-execution",
            })
            const expected = {
              filePath: first,
              type: mode,
              before: mode === "add" ? "" : before,
              after: mode === "delete" ? "" : after,
              ...(mode === "move" ? { movePath: path.join(project.path, "completed.txt") } : {}),
            }
            expect(updates.map((update) => update.files.length)).toEqual([1])
            expect(updates[0].files).toMatchObject([expected])
            if (mode !== "delete")
              expect(await fs.readFile(mode === "move" ? expected.movePath! : first, "utf8")).toBe(after)
            else expect(observed).toEqual([{ file: first, event: "unlink" }])
            expect(await fs.readFile(second, "utf8")).toBe(stop === "cancel" ? shared : external)
            // Rollback checkpoints for already-mutated sections are always persisted even when a later section fails or aborts.
            const checkpoints = await FileCheckpoints.list(session.id)
            expect(checkpoints.length).toBe(1)
            expect(checkpoints[0]?.files.map((entry) => entry.filePath)).toEqual(
              mode === "move" ? [path.resolve(first), path.resolve(expected.movePath!)] : [path.resolve(first)],
            )
            const failed = await Session.updatePart({
              ...running,
              state: {
                status: "error",
                input: { patchText },
                failure,
                metadata: { provider: "real-terminal-metadata" },
                time: { start: now, end: Math.max(Date.now(), now + 1) },
              },
            })
            expect(failed).toMatchObject({
              state: { status: "error", failure, metadata: { files: [expected], provider: "real-terminal-metadata" } },
            })
            const facts = Database.use((db) =>
              db
                .select()
                .from(ToolPartProgressTable)
                .where(eq(ToolPartProgressTable.request_part_id, running.id))
                .all(),
            )
            expect(facts.map((fact) => fact.metadata)).toEqual(updates)
            const bounded = projectConversationTransportPart(failed as any) as any
            expect(bounded.state).toMatchObject({ status: "error", failure: { name: failure.name } })
            expect(Buffer.byteLength(JSON.stringify(bounded.state))).toBeLessThanOrEqual(
              CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
            )
            expect(conversationToolFileChanges(bounded.state.metadata)).toMatchObject([
              { fileIndex: 0, filePath: first },
            ])
            return {
              sessionID: session.id,
              messageID: assistant.id,
              partID: running.id,
              expected,
              failure,
              metadata: JSON.parse(JSON.stringify(updates[0])),
            }
          },
        })
        await Instance.disposeAll()
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            const restored = await MessageStore.get({ sessionID: receipt.sessionID, messageID: receipt.messageID })
            expect(restored.parts.find((part) => part.id === receipt.partID)).toMatchObject({
              type: "tool",
              state: {
                status: "error",
                failure: receipt.failure,
                metadata: { ...receipt.metadata, provider: "real-terminal-metadata" },
              },
            })
          },
        })
      }, 30_000)

test("successful sections publish immutable cumulative snapshots and return the same completed comparisons", async () => {
  await using project = await memoryProject()
  await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
  await fs.writeFile(path.join(project.path, ".opencorvus/opencorvus.jsonc"), '{"formatter":false}')
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Completed patch snapshots" })
      const updates: unknown[] = []
      const result = await (
        await ApplyPatchTool.init()
      ).execute(
        {
          patchText:
            "*** Begin Patch\n*** Add File: first.txt\n+first\n*** Add File: second.txt\n+second\n*** End Patch",
        },
        {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "coding",
          messages: [],
          abort: new AbortController().signal,
          metadata: (value) => updates.push(value.metadata),
          executionSurface: Tool.executionSurface(["apply_patch"], []),
          executionAuthority: {
            kind: "conversation",
            sessionID: session.id,
            projectID: Instance.project.id,
            directory: project.path,
          },
        },
      )
      expect(updates).toMatchObject([
        { files: [{ after: "first\n" }] },
        { files: [{ after: "first\n" }, { after: "second\n" }] },
      ])
      expect((updates[0] as any).files.length).toBe(1)
      expect(updates[1]).toEqual({ files: result.metadata.files, diff: result.metadata.diff })
      expect(await fs.readFile(path.join(project.path, "second.txt"), "utf8")).toBe("second\n")
    },
  })
})
