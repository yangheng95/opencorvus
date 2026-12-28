import { afterEach, expect, spyOn, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Config } from "@/config/config"
import { Event } from "@/engine/model"
import { rewindTask, taskRewindCursor } from "@/engine/rewind"
import { requireTask } from "@/engine/store"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { Identifier } from "@/id/id"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { MemoryInjection } from "@/memory/injection"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionLoop } from "@/session/loop"
import { SessionPrompt } from "@/session/prompt"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionPromptState } from "@/session/prompt/state"
import { SystemPrompt } from "@/session/system"
import { Database, sql } from "@/storage/db"
import { defer } from "@/util/defer"
import { Log } from "@/util/log"
import { CompactionPolicyCase } from "../script/compaction-policy-case"
import { controlledProviderDefinition, startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

const model = { providerID: "local-wave6a", modelID: "session-prompt-owner-model" }

function releasePrompt(sessionID: string, directory: string) {
  return defer(async () => {
    SessionPrompt.cancel(sessionID, directory, createExecutionCancellationOrigin({
      actor: "runtime", source: "process.shutdown", surface: "wave6a-test",
      reason: "End test session", targetSessionID: sessionID,
    }))
    await SessionPrompt.waitForFinish(sessionID, directory)
  })
}

test("F-07 reviews the admitted documents and assistant identity and diagnoses an invalid streamed review", async () => {
  await using project = await memoryDirectory()
  const reviewer = { providerID: "local-review", modelID: "wave6a-review" }
  const reply = "```text\nVerified the change.\n```"
  const provider = startControlledStreamingProvider({
    autoRelease: true, memoryModelID: reviewer.modelID, promptDeltas: [{ content: reply }],
    memoryReply: () => JSON.stringify({ decision: "invalid", detail: "untrusted reviewer output" }),
  })
  await using server = defer(async () => { await provider.server.stop(true) })
  const root = path.join(project.path, ".opencorvus")
  const workspaceFile = path.join(root, "MEMORY.md")
  await mkdir(root, { recursive: true })
  await writeFile(workspaceFile, "Verify changes.\npassword=example")
  await writeFile(path.join(root, "opencorvus.jsonc"), JSON.stringify({
    model: `${model.providerID}/${model.modelID}`, enabled_providers: [model.providerID, reviewer.providerID],
    browser: { enabled: false }, computer: { enabled: false },
    provider: {
      [model.providerID]: controlledProviderDefinition(model.modelID, provider.apiURL),
      [reviewer.providerID]: controlledProviderDefinition(reviewer.modelID, provider.apiURL),
    },
    habit_guard: { model: `${reviewer.providerID}/${reviewer.modelID}` },
  }))
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Review the submitted version" })
    const sessionID = session.id
    await using cleanup = releasePrompt(sessionID, project.path)
    const saved = GlobalUserMemory.readForPrompt()
    const original = GlobalUserMemory.updateContent({ content: "Report exact units.", expectedRevision: saved.revision })
    const note = GlobalUserMemory.addNote({ content: "Use SI units." })
    await (await Plugin.extensionHost()).register({
      id: "test:change-after-request", kind: "js-plugin",
      register(ctx) {
        ctx.registerHook("session.stop", async () => {
          GlobalUserMemory.updateContent({ content: "Later preference.", expectedRevision: original.revision })
          GlobalUserMemory.removeNote(note.id)
          await writeFile(workspaceFile, "Later workspace.")
        })
      },
    })
    using warnings = spyOn(SessionPromptState.log, "warn")
    const delivered = await SessionPrompt.prompt({
      sessionID, author: "user", agent: "chat", model, parts: [{ type: "text", text: "Verify the change." }],
    })
    expect(delivered.info).toMatchObject({ role: "assistant", finish: "stop", ...model })
    const request = z.object({
      stream: z.literal(true), model: z.literal(reviewer.modelID),
      messages: z.array(z.object({ role: z.string(), content: z.string() })),
    }).parse(provider.requests.find(r => r.kind === "memory")?.body)
    const evidence = JSON.parse(request.messages.find(row => row.role === "user")!.content)
    expect(evidence).toMatchObject({
      assistantIdentity: model, reply, sourceRevisions: { global_memory: original.revision },
      habits: [
        { source: "global_memory", text: "Report exact units." },
        { source: "global_note", text: "Use SI units." },
        { source: "workspace_memory", text: "## Workspace .opencorvus/MEMORY.md\n\nVerify changes.\npassword=<redacted>" },
      ],
    })
    expect(warnings.mock.calls.map(call => call[1])).toContainEqual({
      sessionID, messageID: delivered.info.id, reviewer: `${reviewer.providerID}/${reviewer.modelID}`, reason: "ZodError",
    })
  } })
}, 60_000)

test("F-07 restores the exact memory revision and document boundaries from a recorded prompt window", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Read the previous prefix" })
    const input = { projectID: session.projectID, sessionID: session.id, memoryToolAvailable: true }
    const content = "Prefer concise answers.\n\n## Project MEMORY.MD\n\nQuoted header."
    const original = GlobalUserMemory.updateContent({ content, expectedRevision: GlobalUserMemory.readForPrompt().revision })
    const prompt = await SessionLoop.TestHooks.projectMemoryContext(input)
    SystemPrompt.recordActivePrefix(session.id, { ...model, system0: prompt.text, tools: {} }, prompt.source)
    MemoryInjection.clearSession(session.id)
    GlobalUserMemory.updateContent({ content: "Changed later.", expectedRevision: original.revision })
    const reopened = await SessionLoop.TestHooks.projectMemoryContext(input)
    expect(reopened.habitMemory).toEqual({
      habits: [{ source: "global_memory", text: content }], sourceRevisions: { global_memory: original.revision },
    })
    const current = GlobalUserMemory.readForPrompt()
    GlobalUserMemory.updateContent({ content: "An over-budget preference. ".repeat(70), expectedRevision: current.revision })
    const root = path.join(project.path, ".opencorvus")
    await mkdir(root, { recursive: true })
    await writeFile(path.join(root, "MEMORY.md"), "Keep each delivery focused.")
    const limited = await SessionLoop.TestHooks.projectMemoryContext({
      ...input, config: Config.Info.parse({ experimental: { memory: { global_token_limit: 100 } } }),
    })
    expect(limited.habitMemory.habits).toEqual([
      { source: "workspace_memory", text: "## Workspace .opencorvus/MEMORY.md\n\nKeep each delivery focused." },
    ])
  } })
})

async function withTask(run: (taskID: string, sessionID: string) => Promise<void>) {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  await using server = defer(async () => { await provider.server.stop(true) })
  await writeControlledProject(project.path, model, provider.apiURL)
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ compaction: { tail_turns: 0 } })
    const taskID = await createEngineGitCheckpointTask({
      projectPath: project.path, title: "Rewind during maintenance",
    }, prepareDirectoryTaskBinding)
    const { id: sessionID } = await Session.create({
      kind: "assistant", parentID: requireTask(taskID).session_id!, title: "Compaction",
    })
    await using cleanup = releasePrompt(sessionID, project.path)
    await run(taskID, sessionID)
  } })
}

async function seedHistory(sessionID: string) {
  const history = await CompactionPolicyCase.history({ target: model, project: Instance.directory })
  const source = await history.user(sessionID, "Review the shipment.")
  await history.assistant(sessionID, source.id, "Shipment reviewed. ".repeat(500))
  return source
}

const rewind = (taskID: string) => rewindTask({ taskID, anchor: { kind: "cursorTime", cursorTime: 12345 } })
const occurrences = (taskID: string) =>
  ProtocolStore.listTaskScopedEventRowsByType(taskID, Event.TaskRewound.type, { order: "seq_desc" })

test("F-228 validation errors, cancellation and failed preparation retain the Task rewind for another attempt", async () => {
  await withTask(async (taskID, sessionID) => {
    const port = SessionHarnessDriver.open(sessionID)
    await rewind(taskID)
    const admitted = occurrences(taskID)[0]!
    await expect(port.submit({ type: "compact", model, wait: true })).rejects.toMatchObject({ name: "EmptySessionCompactionError" })
    expect(taskRewindCursor(taskID)).toBe(12345)
    await seedHistory(sessionID)
    await expect(port.submit({ type: "compact", model: { ...model, modelID: "missing" } }))
      .rejects.toMatchObject({ name: "ProviderModelNotFoundError" })
    expect(occurrences(taskID)[0]!.id).toBe(admitted.id)
    const cancelled = Identifier.ascending("session_control")
    await port.submit({ type: "compact", controlID: cancelled, model, wait: false })
    await port.submit({ type: "interrupt", expectedControlID: cancelled, reason: "Cancel before execution" })
    expect(SessionControl.get(cancelled)).toMatchObject({
      status: "failed", payload: { error_name: "CompactionCancelledError", rewind_event_id: admitted.id },
    })
    expect(occurrences(taskID)[0]!.id).toBe(admitted.id)
    await (await Plugin.extensionHost()).register({
      id: "test:reject-maintenance", kind: "js-plugin",
      register(ctx) {
        ctx.registerHook("experimental.session.compacting", () => { throw new Error("Review input unavailable") })
      },
    })
    await expect(port.submit({ type: "compact", model, wait: true })).rejects.toThrow("Review input unavailable")
    expect(SessionControl.list(sessionID).at(-1)).toMatchObject({
      status: "failed", payload: { error: "Error: Review input unavailable", rewind_event_id: admitted.id },
    })
    expect(taskRewindCursor(taskID)).toBe(12345)
  })
}, 60_000)

test("F-228 retries keep the original occurrence, then a reusable checkpoint clears the newer same-time rewind", async () => {
  await withTask(async (taskID, sessionID) => {
    const source = await seedHistory(sessionID)
    const port = SessionHarnessDriver.open(sessionID)
    await rewind(taskID)
    const first = occurrences(taskID)[0]!
    const controlID = Identifier.ascending("session_control")
    const request = { type: "compact" as const, model, controlID, wait: false, auto: true }
    await port.submit(request)
    expect(taskRewindCursor(taskID)).toBe(12345)
    await rewind(taskID)
    const second = occurrences(taskID)[0]!
    await port.submit(request)
    expect(SessionControl.get(controlID)).toMatchObject({ status: "pending", payload: { rewind_event_id: first.id } })
    const summary = await SessionLoop.loop({
      sessionID, result_mode: "summary", summary_source_message_id: source.id, summary_control_id: controlID,
    })
    expect(occurrences(taskID).map(row => row.id)).toEqual([second.id, first.id])
    const reuseID = Identifier.ascending("session_control")
    Database.use(db => db.run(sql`CREATE TEMP TRIGGER reject_wave6a_clear BEFORE INSERT ON protocol_event
      WHEN NEW.type = 'task.rewound' AND json_extract(NEW.payload, '$.cursorTime') = 0
      BEGIN SELECT RAISE(ABORT, 'wave6a clear rollback'); END`))
    await expect(port.submit({ type: "compact", model, controlID: reuseID, wait: true }))
      .rejects.toThrow("wave6a clear rollback")
    expect(SessionControl.get(reuseID)).toMatchObject({ status: "pending", payload: { rewind_event_id: second.id } })
    expect(occurrences(taskID)[0]!.id).toBe(second.id)
    Database.use(db => db.run(sql`DROP TRIGGER reject_wave6a_clear`))
    const reuse = await SessionLoop.loop({
      sessionID, result_mode: "summary", summary_source_message_id: source.id, summary_control_id: reuseID,
    })
    expect(reuse.info.id).toBe(summary.info.id)
    expect(SessionControl.get(reuseID)).toMatchObject({
      status: "consumed", payload: { result_summary_message_id: summary.info.id },
    })
    expect(occurrences(taskID).map(row => row.payload?.cursorTime)).toEqual([0, 12345, 12345])
  })
}, 60_000)

test("F-228 publication and cursor clear survive a rolled-back receipt and recovery preserves the next rewind", async () => {
  await withTask(async (taskID, sessionID) => {
    const source = await seedHistory(sessionID)
    await rewind(taskID)
    const controlID = Identifier.ascending("session_control")
    Database.use(db => db.run(sql`CREATE TEMP TRIGGER reject_wave6a_receipt BEFORE INSERT ON session_control_event
      WHEN NEW.kind = 'consumed' BEGIN SELECT RAISE(ABORT, 'wave6a receipt rollback'); END`))
    await expect(SessionHarnessDriver.open(sessionID).submit({ type: "compact", controlID, model, wait: true }))
      .rejects.toThrow("wave6a receipt rollback")
    await Database.awaitEffectIdle(10_000)
    Database.close()
    expect(SessionControl.get(controlID)?.status).toBe("pending")
    expect(occurrences(taskID).map(row => row.payload?.cursorTime)).toEqual([0, 12345])
    const checkpoint = (await Session.messages({ sessionID })).at(-1)!
    expect(checkpoint.info).toMatchObject({ role: "assistant", summary: true, finish: "stop" })
    await rewind(taskID)
    const recovered = await SessionLoop.loop({
      sessionID, result_mode: "summary", summary_source_message_id: source.id, summary_control_id: controlID,
    })
    expect(recovered.info.id).toBe(checkpoint.info.id)
    expect(taskRewindCursor(taskID)).toBe(12345)
  })
}, 60_000)

test("F-266 mounted and detached dispatch report the target project's skipped sources once per event", async () => {
  await using mounted = await memoryDirectory()
  await using detached = await memoryDirectory()
  const hooks = { Notification: [{ name: "project", command: "echo project" }] }
  const file = (dir: string) => path.join(dir, ".opencorvus", "hooks.json")
  for (const project of [mounted, detached]) {
    await mkdir(path.dirname(file(project.path)), { recursive: true })
    await writeFile(file(project.path), JSON.stringify({ hooks }))
  }
  await writeFile(path.join(mounted.path, ".opencorvus", "opencorvus.jsonc"), JSON.stringify({ hooks }))
  using warnings = spyOn(Log.Default, "warn")
  const notify = (projectDir: string) => dispatchLifecycleHook({
    name: "notification", projectDir, input: { message: "Delivery" }, output: { feedback: [] },
  })
  await Instance.provide({ directory: mounted.path, fn: async () => {
    await Plugin.extensionHost()
    await notify(mounted.path)
    await notify(detached.path)
  } })
  const events = warnings.mock.calls.map(call => call[1]).filter(item => item && "skippedUntrustedSources" in item)
  expect(events).toEqual([
    { event: "notification", projectDir: mounted.path, skippedUntrustedSources: [file(mounted.path), "project:config.hooks"] },
    { event: "notification", projectDir: detached.path, skippedUntrustedSources: [file(detached.path)] },
  ])
}, 60_000)
