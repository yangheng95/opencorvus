import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  CAPABILITY_REVEAL_RECEIPT_METADATA_KEY,
  createCapabilityRevealReceipt,
  providerToolDefinitionChars,
  providerToolDefinitionDigest,
  providerToolDefinitionTokens,
} from "../../src/capability/reveal-receipt"
import { persistedPriorSessionRevealedCapabilities } from "../../src/capability/reveal-owner"
import { createRightSidebarConversationSession } from "../../src/chat/session"
import { Identifier } from "../../src/id/id"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { SessionEventLog } from "../../src/session/event-log"
import { SessionLoop } from "../../src/session/loop"
import { SessionPromptOwner } from "../../src/session/prompt/owner"
import { SessionHarnessDriver } from "../../src/session/harness-driver"
import { SESSION_FORKED_CONTROL_KIND } from "../../src/session/fork-lineage"
import { Message } from "../../src/session/message"
import { SessionObservationMicroCompactor } from "../../src/session/observation-micro-compaction"
import { SessionRewind } from "../../src/session/rewind"
import { SessionSummary } from "../../src/session/summary"
import { SessionRuntimeContext } from "../../src/session/runtime-context"
import { SystemPrompt } from "../../src/session/system"
import { SessionTable } from "../../src/session/session.sql"
import { TodoStore } from "../../src/session/todo-store"
import { ToolContextPruning } from "../../src/session/tool-context-pruning"
import { Snapshot } from "../../src/snapshot"
import { FileCheckpoints } from "../../src/snapshot/checkpoint"
import { Global } from "../../src/global"
import { snapshotStep } from "../fixture/snapshot-step"
import { Database, eq } from "../../src/storage/db"
import { EngineService } from "../../src/task-api"
import { PanelTool } from "../../src/tool/panel"
import { Tool } from "../../src/tool/tool"
import { Truncate } from "../../src/tool/truncation"
import { listWorkLedger, readWorkLedgerSelection } from "../../src/work-ledger/projection"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { historicalObservationPolicy } from "../fixture/observation-pruning"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const SAMPLE_HASH = "a".repeat(64)

function recordBaselines(sessionID: string, name: string) {
  const memory = SessionRuntimeContext.projectMemoryUpdate(sessionID, Instance.project.id, [])
  if (memory.kind !== "baseline") throw new Error("Expected a new memory baseline")
  Database.immediateTransaction(db => {
    SessionRuntimeContext.commitSkillSurfaceBaseline(db, {
      sessionID, agent: "coding", toolID: "skill", stableSection: name,
      baselineEntries: [{ name, description: "Guide" }],
    })
    memory.commit(db)
    // Imported histories may have later, conflicting attempts in the same window.
    SessionEventLog.appendInTransaction(db, {
      sessionID, kind: "session_control", refID: "coding:skill",
      payload: {
        control_kind: SessionRuntimeContext.SKILL_BASELINE_CONTROL_KIND, agent: "coding", tool_id: "skill",
        baseline_entries: [{ name: "later", description: "" }], stable_section: "later",
      },
    })
    SessionEventLog.appendInTransaction(db, {
      sessionID, kind: "session_control", refID: SessionRuntimeContext.MEMORY_BASELINE,
      payload: { control_kind: SessionRuntimeContext.MEMORY_BASELINE, snapshot: "later" },
    })
  })
}

function makeUserMessage(
  sessionID: string,
  text: string,
  created = Date.now(),
  explicitID?: string,
): { info: Message.Info; parts: Message.Part[] } {
  const id = explicitID ?? Identifier.ascending("message")
  return {
    info: {
      id,
      sessionID,
      role: "user",
      author: "user",
      agent: "coding",
      model: { providerID: "openai", modelID: "gpt-5.4" },
      time: { created },
    } as Message.Info,
    parts: [
      {
        type: "text",
        id: Identifier.ascending("part"),
        messageID: id,
        sessionID,
        text,
      } as Message.Part,
    ],
  }
}

function makeAssistantMessage(
  sessionID: string,
  parentID: string,
  text: string,
  options?: {
    created?: number
    completed?: number
    finish?: string
    acceptedInputMessageIDs?: string[]
    extraParts?: (messageID: string) => Message.Part[]
  },
): { info: Message.Info; parts: Message.Part[] } {
  const id = Identifier.ascending("message")
  const created = options?.created ?? Date.now()
  const completed = options?.completed ?? (options?.finish === "unknown" ? undefined : created + 10)
  return {
    info: {
      id,
      sessionID,
      role: "assistant",
      author: "coding",
      agent: "coding",
      parentID,
      ...(options?.acceptedInputMessageIDs ? { acceptedInputMessageIDs: options.acceptedInputMessageIDs } : {}),
      cost: 0,
      path: { cwd: ".", root: "." },
      tokens: { total: 10, input: 6, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: "gpt-5.4",
      providerID: "openai",
      finish: options?.finish ?? "stop",
      time: { created, ...(completed !== undefined ? { completed } : {}) },
    } as Message.Info,
    parts: [
      {
        type: "text",
        id: Identifier.ascending("part"),
        messageID: id,
        sessionID,
        text,
      } as Message.Part,
      ...(options?.extraParts ? options.extraParts(id) : []),
    ],
  }
}

describe("SOTA Session Fork contracts", () => {
  test("a completed snapshot with an unknown finish remains available before the next live step", async () => {
    await using project = await memoryProject("fork-finish-reason")
    await Instance.provide({ directory: project.path, fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "Recovered conversation" })
      const sessionID = source.id
      const user = makeUserMessage(sessionID, "Recover my notes.", 100)
      const reply = makeAssistantMessage(sessionID, user.info.id, "Partial notes.", {
        created: 110, completed: 120, finish: "unknown",
      })
      await Session.importSnapshot({ info: source, messages: [user, reply] })
      const next = makeUserMessage(sessionID, "Fork these notes.", 130)
      const pending = makeAssistantMessage(sessionID, next.info.id, "Starting a fork.", {
        created: 140, finish: "unknown",
      })
      next.info.agent = "control"
      pending.info.agent = "control"
      pending.info.author = "control"
      await Session.persistMessage(next)
      await Session.persistMessage(pending)
      await Database.awaitEffectIdle(10_000)
      Database.close()
      expect(SessionPromptOwner.unfinishedAssistantMessageIDs(sessionID)).toEqual([pending.info.id])
      const texts = async (id: string) => (await Session.messages({ sessionID: id }))
        .map(row => row.parts[0]?.type === "text" && row.parts[0].text)
      const panel = await PanelTool.init({ agentID: "control" })
      const result = await panel.execute({ action: "fork_session", sessionID }, {
        sessionID, messageID: pending.info.id, agent: "control", abort: new AbortController().signal,
        messages: [], executionSurface: Tool.executionSurface(["panel_fork_session"], []),
        extra: { controlPromptContext: { surface: "panel", allowCreate: false } }, metadata() {},
      })
      const settled = ["Recover my notes.", "Partial notes."]
      const current = [...settled, "Fork these notes."]
      expect(await texts(JSON.parse(result.output).session_id)).toEqual(current)
      const through = await Session.fork({ sessionID, throughMessageID: reply.info.id })
      expect({
        through: await texts(through.id),
        settled: await texts((await Session.fork({ sessionID, settledOnly: true })).id),
        side: await texts((await Session.fork({ sessionID, purpose: "side-chat" })).id),
        child: await texts((await Session.fork({ sessionID, purpose: "subagent" })).id),
      }).toEqual({ through: settled, settled, side: settled, child: current })
      await expect(Session.fork({ sessionID, throughMessageID: pending.info.id })).rejects.toMatchObject({
        name: "IncompleteSessionForkError", data: { sessionID, messageID: pending.info.id },
      })
    } })
  })

  test.each(["running tool", "empty assistant"])("a full fork retains its source snapshot through local recovery (%s)", async mode => {
    await using project = await memoryProject("fork-incomplete-history")
    await Instance.provide({ directory: project.path, fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "Source" })
      const user = makeUserMessage(source.id, "Review the latest changes.")
      await Session.persistMessage(user)
      const pending = makeAssistantMessage(source.id, user.info.id, "Inspecting the changes.", {
        finish: "unknown", acceptedInputMessageIDs: [user.info.id],
        extraParts: messageID => [{
          type: "tool", id: Identifier.ascending("part"), messageID, sessionID: source.id,
          tool: "read", callID: Identifier.ascending("tool"),
          state: { status: "running", input: { filePath: "notes.txt" }, time: { start: Date.now() } },
        }],
      })
      if (mode === "empty assistant") pending.parts = []
      await Session.persistMessage(pending)
      const fork = await Session.fork({ sessionID: source.id })
      const inherited = await Session.messages({ sessionID: fork.id })
      expect(inherited[1]).toMatchObject({
        info: { role: "assistant", finish: "unknown" },
        parts: mode === "empty assistant" ? [] : [{ text: "Inspecting the changes." }, { state: { status: "running" } }],
      })
      expect(inherited[1]!.info.copySources).toHaveLength(mode === "empty assistant" ? 0 : 2)
      const local = makeUserMessage(fork.id, "Check a separate change.")
      await Session.persistMessage(local)
      const interrupted = makeAssistantMessage(fork.id, local.info.id, "Checking.", { finish: "unknown" })
      await Session.persistMessage(interrupted)
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const recoveryIDs = SessionPromptOwner.unfinishedAssistantMessageIDs(fork.id)
      await SessionLoop.terminalizeRecoveredIncompleteAssistant(fork.id)
      await SessionLoop.terminalizeRecoveredIncompleteAssistant(fork.id, undefined, [
        { messageID: inherited[1]!.info.id, completedAt: Date.now() },
      ])
      const recovered = await Session.messages({ sessionID: fork.id })
      expect(recovered.at(-1)?.info).toMatchObject({ id: interrupted.info.id, finish: "error" })
      expect(recovered.slice(0, 2)).toEqual(inherited)
      expect(recoveryIDs).toEqual([interrupted.info.id])
      expect(SessionPromptOwner.unfinishedAssistantMessageIDs(source.id)).toEqual([pending.info.id])
    } })
  }, 60_000)

  test("copied snapshots remain visible while rewind and comparison use the child's own changes", async () => {
    await using project = await memoryProject("snapshot-ownership")
    await Instance.provide({ directory: project.path, fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "Original" })
      const shared = path.join(project.path, "shared.txt")
      const own = path.join(project.path, "own.txt")
      const first = makeUserMessage(source.id, "original input", 100)
      const response = makeAssistantMessage(source.id, first.info.id, "", { created: 200 })
      await Session.persistMessage(first)
      await writeFile(shared, "initial")
      const before = await Snapshot.trackRequired()
      await writeFile(shared, "source")
      const [finish, patch] = await snapshotStep(source.id, response.info.id, before)
      await Session.persistMessage({ info: response.info, parts: [finish, patch] })
      const original = await Session.messages({ sessionID: source.id })

      const { id: sessionID } = await Session.fork({ sessionID: source.id })
      const history = await Session.messages({ sessionID })
      expect(history[1]!.info.copySources).toEqual([])
      expect(history[1]!.parts.map(part => part.type)).toEqual(["step-finish", "patch"])
      const local = makeUserMessage(sessionID, "continue", 300)
      const answer = makeAssistantMessage(sessionID, local.info.id, "changed", { created: 400 })
      await Session.persistMessage(local)
      await writeFile(own, "mine")
      const step = await snapshotStep(sessionID, answer.info.id, finish.snapshot)
      answer.parts.push(...step)
      await Session.persistMessage(answer)
      await writeFile(shared, "child")
      try {
        await FileCheckpoints.record({
          sessionID, messageID: answer.info.id, tool: "edit",
          files: [{ filePath: shared, existedBefore: true, beforeBytes: Buffer.from("source"), afterBytes: Buffer.from("child") }],
        })
        const targetMessageID = history[0]!.info.id
        const { previewToken } = await SessionRewind.preview(sessionID, targetMessageID)
        expect(await SessionRewind.rewindAndFork({
          sessionID, targetMessageID, applyFiles: true, expectedPreviewToken: previewToken,
        })).toMatchObject({
          messagesAfterTarget: 3, patchCount: 1, checkpointCount: 1, filesReverted: true,
          affectedFiles: ["own.txt", "shared.txt"],
        })
        expect(await readFile(shared, "utf8")).toBe("source")
        expect(SessionSummary.snapshotRangesForSession(sessionID)).toEqual([{ from: finish.snapshot, to: step[0].snapshot }])
        expect(await Session.messages({ sessionID: source.id })).toEqual(original)
        expect(await SessionRewind.preview(source.id, first.info.id)).toMatchObject({ patchCount: 1, affectedFiles: ["shared.txt"] })
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 120_000)

  test("session comparison keeps separately owned edits to one file across an unrelated change", async () => {
    await using project = await memoryProject("session-comparison-ownership")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Two changes" })
      const shared = path.join(project.path, "shared.txt")
      const change = async (text: string, time: number) => {
        const user = makeUserMessage(sessionID, text, time)
        const reply = makeAssistantMessage(sessionID, user.info.id, text, { created: time + 10 })
        await Session.persistMessage(user)
        const before = await Snapshot.trackRequired()
        await writeFile(shared, text)
        reply.parts.push(...(await snapshotStep(sessionID, reply.info.id, before)))
        await Session.persistMessage(reply)
      }

      await writeFile(shared, "initial")
      await change("first", 100)
      await writeFile(path.join(project.path, "outside.txt"), "independent")
      await writeFile(shared, "user revision")
      await change("second", 200)
      await SessionSummary.summarize({ sessionID })

      const saved = await SessionSummary.diff({ sessionID })
      expect(saved.map(row => [row.file, row.before, row.after])).toEqual([
        ["shared.txt", "initial", "first"],
        ["shared.txt", "user revision", "second"],
      ])
      expect((await Session.get(sessionID)).summary).toEqual({ files: 1, additions: 2, deletions: 2 })
    } })
  }, 150_000)

  test("a text turn retains the last published session comparison", async () => {
    await using project = await memoryProject()
    const model = { providerID: "local-review", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Saved changes" })
        const diff = [{
          file: "review.txt", status: "added" as const, comparisonKind: "text" as const,
          before: "", after: "published\n", additions: 1, deletions: 0,
        }]
        expect(await SessionSummary.publishDiff({ sessionID, diff })).toEqual({ stored: true })
        await SessionHarnessDriver.open(sessionID).submit({
          type: "user_turn", text: "Explain this change briefly.", agent: "coding", model, wait: true,
        })
        expect(provider.promptRequests()).toMatchObject([{ body: { stream: true } }])
        expect(await SessionSummary.diff({ sessionID })).toEqual(diff)
        expect((await Session.get(sessionID)).summary).toEqual({ files: 1, additions: 1, deletions: 0 })
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("message diff follows accepted inputs across interleaved snapshots and preserves the saved session comparison", async () => {
    await using project = await memoryProject("snapshot-inputs")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Diff by input" })
      const initial = await Snapshot.trackRequired()
      const user = async (text: string, time: number) => {
        const message = makeUserMessage(sessionID, text, time)
        await Session.persistMessage(message)
        return message.info.id
      }
      const change = async (before: string, file: string, created: number, parentID: string, acceptedInputMessageIDs?: string[]) => {
        const reply = makeAssistantMessage(sessionID, parentID, file, { created, acceptedInputMessageIDs })
        await writeFile(path.join(project.path, file), file)
        const [finish, patch] = await snapshotStep(sessionID, reply.info.id, before)
        reply.parts.push(finish, patch)
        await Session.persistMessage(reply)
        return { snapshot: finish.snapshot!, messageID: reply.info.id }
      }
      const first = await user("first input", 100)
      const one = await change(initial, "one.txt", 200, first)
      const middle = await user("second input", 300)
      const two = await change(one.snapshot, "two.txt", 400, middle)
      const correction = await user("add another file", 500)
      const three = await change(two.snapshot, "three.txt", 600, correction, [first, correction])
      const idle = await user("read only", 700)
      const total = await Snapshot.diffFull(initial, three.snapshot)
      await SessionSummary.writeDiff(sessionID, total)
      const files = async (messageID: string) => (await SessionSummary.diff({ sessionID, messageID })).map(change => change.file)
      expect(await files(first)).toEqual(["one.txt", "three.txt"])
      expect(await files(middle)).toEqual(["two.txt"])
      expect(await files(correction)).toEqual(["three.txt"])
      expect(await files(one.messageID)).toEqual(["one.txt"])
      expect(await files(idle)).toEqual([])
      const other = await Session.create({ kind: "assistant", title: "Other session" })
      const foreign = makeUserMessage(other.id, "another input")
      await Session.persistMessage(foreign)
      await expect(files(foreign.info.id)).rejects.toMatchObject({ name: "NotFoundError" })
      expect(await SessionSummary.diff({ sessionID })).toEqual(total)
    } })
  }, 150_000)

  test("combined rewind preserves the workspace when the fork boundary is incomplete", async () => {
    await using project = await memoryProject("rewind-incomplete")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Incomplete boundary" })
      const initial = makeUserMessage(sessionID, "start", 100)
      const pending = makeAssistantMessage(sessionID, initial.info.id, "partial", { created: 200, finish: "unknown" })
      const later = makeUserMessage(sessionID, "later", 300)
      for (const message of [initial, pending, later]) await Session.persistMessage(message)
      const tracked = path.join(project.path, "original.txt")
      await writeFile(tracked, "first")
      const before = await Snapshot.trackRequired()
      await writeFile(tracked, "later")
      const last = makeAssistantMessage(sessionID, later.info.id, "done", { created: 400 })
      last.parts.push(...(await snapshotStep(sessionID, last.info.id, before)))
      await Session.persistMessage(last)
      const deleted = path.join(project.path, "deleted", "nested.txt")
      try {
        await FileCheckpoints.record({
          sessionID, messageID: last.info.id, tool: "apply_patch",
          files: [{ filePath: deleted, existedBefore: true, beforeBytes: Buffer.from("deleted content") }],
        })
        const entries = (await readdir(project.path)).sort()
        const { previewToken } = await SessionRewind.preview(sessionID, pending.info.id)
        const input = { sessionID, targetMessageID: pending.info.id, applyFiles: true, expectedPreviewToken: previewToken }
        await expect(SessionRewind.rewindAndFork({ ...input, forkConversation: true })).rejects.toMatchObject({
          name: "IncompleteSessionForkError", data: { sessionID, messageID: pending.info.id },
        })
        expect(await readFile(tracked, "utf8")).toBe("later")
        expect((await readdir(project.path)).sort()).toEqual(entries)
        expect(await SessionRewind.rewindAndFork(input)).toMatchObject({ filesReverted: true, patchCount: 1 })
        expect(await readFile(tracked, "utf8")).toBe("first")
        expect(await readFile(deleted, "utf8")).toBe("deleted content")
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 90_000)

  test("combined rewind identifies a committed fork when checkout fails and supports a files-only retry", async () => {
    await using project = await memoryProject("rewind-unreadable-attributes")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Locked snapshot" })
      const start = makeUserMessage(sessionID, "start", 100)
      const later = makeAssistantMessage(sessionID, start.info.id, "done", { created: 200 })
      const file = path.join(project.path, "report.txt")
      await writeFile(file, "original")
      const before = await Snapshot.trackRequired()
      await writeFile(file, "written")
      later.parts.push(...(await snapshotStep(sessionID, later.info.id, before)))
      await Session.persistMessage(start)
      await Session.persistMessage(later)
      const input = async () => {
        const { previewToken } = await SessionRewind.preview(sessionID, start.info.id)
        return { sessionID, targetMessageID: start.info.id, applyFiles: true, expectedPreviewToken: previewToken }
      }
      // Checkout uses a private temporary index. Its attributes file is read
      // after fork admission, so a directory in its place fails the real apply.
      const attributes = path.join(ProjectRuntimePaths.snapshotCacheRoot(Instance.project.worktree, Instance.project.id), "info", "attributes")
      await rename(attributes, attributes + ".saved")
      await mkdir(attributes)
      try {
        const result = await SessionRewind.rewindAndFork({ ...await input(), forkConversation: true }).catch((error: unknown) => error)
        const [fork] = await Session.forks(sessionID)
        expect(result).toMatchObject({
          name: "SessionRewindApplyError", data: { sessionID, forkedSessionID: fork!.id },
        })
        expect(await readFile(file, "utf8")).toBe("written")
      } finally {
        await rmdir(attributes)
        await rename(attributes + ".saved", attributes)
      }
      expect(await SessionRewind.rewindAndFork(await input())).toMatchObject({ filesReverted: true })
      expect(await readFile(file, "utf8")).toBe("original")
      expect(await Session.forks(sessionID)).toHaveLength(1)
    } })
  }, 90_000)

  test("combined rewind checks the backup before creating the requested fork", async () => {
    await using project = await memoryProject("rewind-verified-backup")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Recoverable history" })
      const start = makeUserMessage(sessionID, "start", 100)
      const later = makeAssistantMessage(sessionID, start.info.id, "done", { created: 200 })
      await Session.persistMessage(start)
      await Session.persistMessage(later)
      const filePath = path.join(project.path, "result.txt")
      await writeFile(filePath, "new")
      try {
        const record = await FileCheckpoints.record({
          sessionID, messageID: later.info.id, tool: "edit",
          files: [{ filePath, existedBefore: true, beforeBytes: Buffer.from("old"), afterBytes: Buffer.from("new") }],
        })
        const blob = path.join(Global.Path.data, "checkpoints", sessionID, "blobs", record!.files[0]!.beforeHash!)
        const { previewToken } = await SessionRewind.preview(sessionID, start.info.id)
        const input = {
          sessionID, targetMessageID: start.info.id, applyFiles: true, forkConversation: true, expectedPreviewToken: previewToken,
        }
        await writeFile(blob, "bad")
        await expect(SessionRewind.rewindAndFork(input)).rejects.toMatchObject({ name: "FileCheckpointIntegrityError" })
        expect(await readFile(filePath, "utf8")).toBe("new")
        await writeFile(blob, "old")
        const result = await SessionRewind.rewindAndFork(input)
        expect(result.filesReverted).toBe(true)
        expect((await Session.forks(sessionID)).map(fork => fork.id)).toEqual([result.forkedSession!.id])
        expect(await readFile(filePath, "utf8")).toBe("old")
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 60_000)

  test("purpose='fork' creates an independent root conversation preserving experience, config, numbering, and timeline isolation while purpose='subagent' keeps execution parentID", async () => {
    await using project = await memoryProject("sota-fork-root-vs-subagent")
    const headers = {
      "x-opencorvus-directory": project.path,
      "content-type": "application/json",
    }

    const seeded = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await createRightSidebarConversationSession("work", {
          title: "Architecture Design",
          configOverlay: { agent: { coding: { temperature: 0.2 } } },
        })
        const u1 = makeUserMessage(source.id, "Propose module boundaries")
        await Session.persistMessage(u1)
        const a1 = makeAssistantMessage(source.id, u1.info.id, "Here are three clean module boundaries.")
        await Session.persistMessage(a1)

        const subagentBase = await createRightSidebarConversationSession("chat", {
          title: "Subagent Parent",
        })
        const subagentChild = await Session.fork({
          sessionID: subagentBase.id,
          purpose: "subagent",
          title: "Delegated Worker",
        })
        return { source, subagentBase, subagentChild }
      },
    })

    expect(seeded.subagentChild.parentID).toBe(seeded.subagentBase.id)

    await Instance.disposeAll()
    const fork1Res = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${seeded.source.id}/fork`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      }),
    )
    const fork1 = (await fork1Res.json()) as Session.Info

    const fork2Res = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${seeded.source.id}/fork`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      }),
    )
    const fork2 = (await fork2Res.json()) as Session.Info

    expect({
      status1: fork1Res.status,
      status2: fork2Res.status,
      fork1ParentID: fork1.parentID,
      fork2ParentID: fork2.parentID,
      fork1Title: fork1.title,
      fork2Title: fork2.title,
      fork1Experience: (fork1.metadata as { conversation?: { experience?: string } })?.conversation?.experience,
      fork1Temperature: (
        fork1.metadata as { configOverlay?: { agent?: { coding?: { temperature?: number } } } }
      )?.configOverlay?.agent?.coding?.temperature,
      fork1SourceID: Session.forkLineage(fork1.metadata)?.sourceSessionID,
      fork1RootID: Session.forkLineage(fork1.metadata)?.rootSessionID,
    }).toEqual({
      status1: 200,
      status2: 200,
      fork1ParentID: undefined,
      fork2ParentID: undefined,
      fork1Title: "Architecture Design (fork #1)",
      fork2Title: "Architecture Design (fork #2)",
      fork1Experience: "work",
      fork1Temperature: 0.2,
      fork1SourceID: seeded.source.id,
      fork1RootID: seeded.source.id,
    })

    // Forked root session accepts independent PATCH /session/:id/config updates while delegated subagent child maps to ChildSessionConfigError.
    const patchRes = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${fork1.id}/config`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ agent: { coding: { temperature: 0.4 } } }),
      }),
    )
    const subagentPatchRes = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${seeded.subagentChild.id}/config`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ agent: { coding: { temperature: 0.4 } } }),
      }),
    )
    expect({
      forkPatchStatus: patchRes.status,
      subagentPatchStatus: subagentPatchRes.status,
      subagentErrorName: ((await subagentPatchRes.json()) as { name?: string }).name,
    }).toEqual({
      forkPatchStatus: 200,
      subagentPatchStatus: 400,
      subagentErrorName: "ChildSessionConfigError",
    })

    // Adding a follow-up message in fork1 stays exclusively in fork1's conversation timeline.
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const branchMsg = makeUserMessage(fork1.id, "Divergent follow-up in fork 1 only")
        await Session.persistMessage(branchMsg)
      },
    })

    await Instance.disposeAll()
    const sourceConvRes = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${seeded.source.id}/conversation`, { headers }),
    )
    const sourceConv = (await sourceConvRes.json()) as { transcript: Message.VisibleWithParts[] }
    expect(
      sourceConv.transcript.map((msg) => msg.parts.filter((p) => p.type === "text").map((p) => p.text)),
    ).toEqual([["Propose module boundaries"], ["Here are three clean module boundaries."]])

    const forksListRes = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${seeded.source.id}/forks`, { headers }),
    )
    const forksList = (await forksListRes.json()) as Session.Info[]
    expect({
      status: forksListRes.status,
      ids: forksList.map((entry) => entry.id).sort(),
    }).toEqual({
      status: 200,
      ids: [fork1.id, fork2.id].sort(),
    })

    // Work Ledger projects forkCount on source and fork lineage summary on child forks.
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sourceSelection = await readWorkLedgerSelection({
          kind: "session",
          id: seeded.source.id,
          directory: project.path,
        })
        const fork1Selection = await readWorkLedgerSelection({
          kind: "session",
          id: fork1.id,
          directory: project.path,
        })
        expect({
          sourceKind: sourceSelection.kind,
          sourceForkCount: sourceSelection.kind === "chat" ? sourceSelection.forkCount : undefined,
          fork1Kind: fork1Selection.kind,
          fork1LineageSource: fork1Selection.kind === "chat" ? fork1Selection.fork?.sourceSessionID : undefined,
          fork1SourceTitle: fork1Selection.kind === "chat" ? fork1Selection.fork?.sourceTitle : undefined,
        }).toEqual({
          sourceKind: "chat",
          sourceForkCount: 2,
          fork1Kind: "chat",
          fork1LineageSource: seeded.source.id,
          fork1SourceTitle: "Architecture Design",
        })
      },
    })
  }, 60_000)

  test("throughMessageID, messageID, settledOnly, and SessionRewind.rewindAndFork enforce deterministic inclusive/exclusive boundaries and historical TodoStore snapshots", async () => {
    const gitRepo = await mkdtemp(path.join(os.tmpdir(), "oc-sota-fork-boundaries-"))
    try {
      execFileSync("git", ["init"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.email", "test@opencorvus.invalid"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.name", "OpenCorvus Test"], { cwd: gitRepo, stdio: "ignore" })
      const trackedFile = path.join(gitRepo, "plan.txt")
      await writeFile(trackedFile, "turn-1\n", "utf8")
      execFileSync("git", ["add", "plan.txt"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["commit", "-m", "turn 1 baseline"], { cwd: gitRepo, stdio: "ignore" })

      await Instance.provide({
        directory: gitRepo,
        fn: async () => {
          const source = await createRightSidebarConversationSession("chat", { title: "Boundary Source" })

          // Client-minted user message IDs are not guaranteed to be lexicographically ordered across turns.
          const u1 = makeUserMessage(source.id, "Turn 1 prompt", 1_000, "msg_zzzz_client_turn1")
          await Session.persistMessage(u1)
          // Mid-turn steering message created slightly after assistant reply started
          const u1Steer = makeUserMessage(source.id, "Mid-turn steering clarification", 1_150, "msg_yyyy_client_steer1")
          await Session.persistMessage(u1Steer)
          const a1 = makeAssistantMessage(source.id, u1Steer.info.id, "Turn 1 settled answer", {
            created: 1_100,
            completed: 1_200,
            acceptedInputMessageIDs: [u1.info.id, u1Steer.info.id],
            extraParts: (messageID) => [
              {
                type: "tool",
                id: Identifier.ascending("part"),
                messageID,
                sessionID: source.id,
                callID: "call-todo-1",
                tool: "todo",
                state: {
                  status: "completed",
                  input: {},
                  output: "1 item",
                  title: "Updated todos",
                  metadata: {
                    todos: [{ content: "Implement Turn 1 contract", status: "in_progress", priority: "high" }],
                  },
                  time: { start: 1_120, end: 1_130 },
                },
              } as Message.Part,
            ],
          })
          await Session.persistMessage(a1)

          const baseHash = await Snapshot.trackRequired()
          await writeFile(trackedFile, "turn-2\n", "utf8")

          const u2 = makeUserMessage(source.id, "Turn 2 prompt", 2_000, "msg_aaaa_client_turn2")
          await Session.persistMessage(u2)
          const a2 = makeAssistantMessage(source.id, u2.info.id, "Turn 2 settled answer", {
            created: 2_100,
            completed: 2_200,
            extraParts: (messageID) => [
              {
                type: "tool",
                id: Identifier.ascending("part"),
                messageID,
                sessionID: source.id,
                callID: "call-todo-2",
                tool: "todo",
                state: {
                  status: "completed",
                  input: {},
                  output: "2 items",
                  title: "Updated todos",
                  metadata: {
                    todos: [
                      { content: "Implement Turn 1 contract", status: "completed", priority: "high" },
                      { content: "Ship Turn 2 extension", status: "in_progress", priority: "medium" },
                    ],
                  },
                  time: { start: 2_120, end: 2_130 },
                },
              } as Message.Part,
            ],
          })
          a2.parts.push(...(await snapshotStep(source.id, a2.info.id, baseHash)))
          await Session.persistMessage(a2)
          await TodoStore.update({
            sessionID: source.id,
            todos: [
              { content: "Implement Turn 1 contract", status: "completed", priority: "high" },
              { content: "Ship Turn 2 extension", status: "in_progress", priority: "medium" },
            ],
          })

          // Add an unsettled in-flight Turn 3
          const u3 = makeUserMessage(source.id, "Turn 3 in-flight prompt", 3_000)
          await Session.persistMessage(u3)
          const a3 = makeAssistantMessage(source.id, u3.info.id, "Partial streaming...", {
            created: 3_100,
            finish: "unknown",
          })
          await Session.persistMessage(a3)

          // 1) throughMessageID on a1 inclusively keeps u1, a1, and its mid-turn steered u1Steer, and restores Turn 1 todos!
          const forkThroughA1 = await Session.fork({
            sessionID: source.id,
            throughMessageID: a1.info.id,
          })
          const throughMsgs = await Session.messages({ sessionID: forkThroughA1.id })
          expect({
            boundaryMode: Session.forkLineage(forkThroughA1.metadata)?.boundaryMode,
            texts: throughMsgs.map((m) => (m.parts[0] as { text?: string })?.text),
            todos: await TodoStore.get(forkThroughA1.id),
          }).toEqual({
            boundaryMode: "through_message",
            texts: ["Turn 1 prompt", "Mid-turn steering clarification", "Turn 1 settled answer"],
            todos: [{ content: "Implement Turn 1 contract", status: "in_progress", priority: "high" }],
          })

          // 2) messageID on u2 exclusively cuts before u2 (keeping Turn 1 + steering).
          const forkBeforeU2 = await Session.fork({
            sessionID: source.id,
            messageID: u2.info.id,
          })
          const beforeU2Msgs = await Session.messages({ sessionID: forkBeforeU2.id })
          expect({
            boundaryMode: Session.forkLineage(forkBeforeU2.metadata)?.boundaryMode,
            texts: beforeU2Msgs.map((m) => (m.parts[0] as { text?: string })?.text),
          }).toEqual({
            boundaryMode: "before_message",
            texts: ["Turn 1 prompt", "Mid-turn steering clarification", "Turn 1 settled answer"],
          })

          // 3) settledOnly drops the live unsettled Turn 3 and keeps settled Turns 1 & 2.
          const forkSettled = await Session.fork({
            sessionID: source.id,
            settledOnly: true,
          })
          const settledMsgs = await Session.messages({ sessionID: forkSettled.id })
          expect({
            boundaryMode: Session.forkLineage(forkSettled.metadata)?.boundaryMode,
            texts: settledMsgs.map((m) => (m.parts[0] as { text?: string })?.text),
            todosCount: (await TodoStore.get(forkSettled.id)).length,
          }).toEqual({
            boundaryMode: "settled",
            texts: [
              "Turn 1 prompt",
              "Mid-turn steering clarification",
              "Turn 1 settled answer",
              "Turn 2 prompt",
              "Turn 2 settled answer",
            ],
            todosCount: 2,
          })

          // 4) SessionRewind.rewindAndFork at targetMessageID = a1.info.id reverts Turn 2's file patch AND inclusively keeps Turn 1 in forkedSession!
          const { previewToken } = await SessionRewind.preview(source.id, a1.info.id)
          const rewound = await SessionRewind.rewindAndFork({
            sessionID: source.id,
            targetMessageID: a1.info.id,
            expectedPreviewToken: previewToken,
            applyFiles: true,
            forkConversation: true,
          })
          const rewoundMsgs = await Session.messages({ sessionID: rewound.forkedSession!.id })
          expect({
            filesReverted: rewound.filesReverted,
            diskText: await readFile(trackedFile, "utf8"),
            rewoundTexts: rewoundMsgs.map((m) => (m.parts[0] as { text?: string })?.text),
          }).toEqual({
            filesReverted: true,
            diskText: "turn-1\n",
            rewoundTexts: ["Turn 1 prompt", "Mid-turn steering clarification", "Turn 1 settled answer"],
          })
        },
      })
    } finally {
      await rm(gitRepo, { recursive: true, force: true })
    }
  }, 60_000)

  test("a bounded fork carries only the admitted prefix changes of its completed conversation turns", async () => {
    await using project = await memoryProject("fork-prefix-boundaries")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant" })
        const admit = (system0: string) => SystemPrompt.recordActivePrefix(source.id, {
          providerID: "openai", modelID: "gpt-5.4", system0, tools: {},
        })
        const turn = async (label: string, created: number) => {
          const user = makeUserMessage(source.id, label, created)
          await Session.persistMessage(user)
          admit(label)
          const reply = makeAssistantMessage(source.id, user.info.id, label, { created: created + 1 })
          await Session.persistMessage(reply)
          return reply.info.id
        }
        const first = await turn("initial", 100)
        await turn("updated", 200)
        const earlier = await Session.fork({ sessionID: source.id, throughMessageID: first })
        const full = await Session.fork({ sessionID: source.id })
        const copiedFirst = (await Session.messages({ sessionID: full.id }))[1]!
        const nested = await Session.fork({ sessionID: full.id, throughMessageID: copiedFirst.info.id })
        admit("next request")
        await Database.awaitEffectIdle(10_000)
        Database.close()
        expect([source, earlier, full, nested].map(({ id }) => SystemPrompt.activePrefix(id)?.system0))
          .toEqual(["next request", "initial", "updated", "initial"])
        const inherited = SystemPrompt.activePrefix(earlier.id)!
        expect(inherited.inherited).toBe(true)
        SystemPrompt.recordActivePrefix(earlier.id, inherited)
        SystemPrompt.recordActivePrefix(earlier.id, inherited)
        expect(SessionEventLog.list(earlier.id, {
          kinds: ["session_control"], controlKind: SystemPrompt.ACTIVE_PREFIX_CONTROL_KIND,
        }).map(event => event.payload.inherited_from_session_id ?? earlier.id)).toEqual([source.id, earlier.id])
      },
    })
  }, 60_000)

  test("imported baselines use the first valid entry in every copied checkpoint window", async () => {
    await using project = await memoryProject("fork-context-windows")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Windows" })
        const user = makeUserMessage(source.id, "First request")
        await Session.persistMessage(user)
        const admit = (system0: string) => SystemPrompt.recordActivePrefix(source.id, {
          providerID: "openai", modelID: "gpt-5.4", system0, tools: {},
        })
        admit("before checkpoint")
        await Session.persistMessage(makeAssistantMessage(source.id, user.info.id, "First answer"))
        recordBaselines(source.id, "initial")
        const summary = makeAssistantMessage(source.id, user.info.id, "Summary")
        const info = Message.Assistant.parse({ ...summary.info, author: "compaction", agent: "compaction", summary: true })
        await Session.persistMessage({ ...summary, info })
        await Session.publishCompactionCheckpoint({
          info, part: {
            id: Identifier.ascending("part"), messageID: info.id, sessionID: source.id, type: "compaction", auto: true,
          },
        })
        const next = makeUserMessage(source.id, "Continue")
        await Session.persistMessage(next)
        admit("after checkpoint")
        await Session.persistMessage(makeAssistantMessage(source.id, next.info.id, "Second answer"))
        recordBaselines(source.id, "after")
        const imported = await Session.create({ kind: "assistant", title: "Imported" })
        await SessionEventLog.importJsonl(imported.id, await SessionEventLog.exportJsonl(source.id))
        const full = await Session.fork({ sessionID: imported.id })
        const checkpoint = async (sessionID: string) => {
          const message = (await Session.messages({ sessionID })).find(m => m.parts.some(p => p.type === "compaction"))
          if (!message) throw new Error("Expected a copied checkpoint")
          return message.info.id
        }
        const direct = await Session.fork({ sessionID: imported.id, messageID: await checkpoint(imported.id) })
        const nested = await Session.fork({ sessionID: full.id, messageID: await checkpoint(full.id) })
        expect([full, direct, nested].map(({ id }) => SystemPrompt.activePrefix(id)?.system0))
          .toEqual(["after checkpoint", "before checkpoint", "before checkpoint"])
        await Database.awaitEffectIdle(10_000)
        Database.close()
        for (const [session, expected] of [[imported, "after"], [full, "after"], [direct, "initial"], [nested, "initial"]] as const) {
          expect(SessionRuntimeContext.loadSkillSurfaceBaseline(session.id, "coding", "skill")).toEqual({
            stableSection: expected, baselineEntries: [{ name: expected, description: "Guide" }],
          })
          expect(SessionRuntimeContext.projectMemoryUpdate(session.id, Instance.project.id, []).kind).toBe("current")
        }
      },
    })
  })

  test("KV cache continuity preserves exact cross-midnight message bytes, remaps capability_search receipts & observation micro-compaction masks, copies prefix baselines, and routes root cacheAffinityKey", async () => {
    await using project = await memoryProject("sota-fork-kv-continuity")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await createRightSidebarConversationSession("chat", { title: "KV Warm Prefix" })

        // Source session AND its first turn were both created 3 days ago on the same calendar day
        const threeDaysAgo = Date.now() - 3 * 24 * 60 * 60 * 1_000
        Database.use((db) =>
          db
            .update(SessionTable)
            .set({ time_created: threeDaysAgo, time_updated: threeDaysAgo })
            .where(eq(SessionTable.id, source.id))
            .run(),
        )
        const u1 = makeUserMessage(source.id, "Search capability and inspect big output", threeDaysAgo)
        await Session.persistMessage(u1)

        const activatedRef = {
          kind: "tool" as const,
          source: "platform" as const,
          owner_ref: "tool-registry",
          local_ref: "lsp_diagnostics",
        }
        const toolDefinition = {
          name: "lsp_diagnostics",
          description: "Read workspace Language Server Protocol diagnostics",
          input_schema: { type: "object" },
          strict: false,
        } as const
        const toolDigest = providerToolDefinitionDigest(toolDefinition)
        const toolChars = providerToolDefinitionChars(toolDefinition)
        const toolTokens = providerToolDefinitionTokens(toolDefinition)
        const revealPartID = Identifier.ascending("part")
        const obsToolPartID = Identifier.ascending("part")
        const a1 = makeAssistantMessage(source.id, u1.info.id, "Revealed capability and inspected logs.", {
          created: threeDaysAgo + 100,
          completed: threeDaysAgo + 200,
          extraParts: (messageID) => [
            {
              type: "tool",
              id: revealPartID,
              messageID,
              sessionID: source.id,
              callID: "call-cap-search-1",
              tool: "capability_search",
              state: {
                status: "completed",
                input: { query: "lsp diagnostics" },
                output: "Activated lsp_diagnostics",
                title: "capability_search",
                metadata: {
                  [CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: createCapabilityRevealReceipt({
                    occurrence_id: u1.info.id,
                    search_call_id: "call-cap-search-1",
                    prior_revision: 0,
                    revision: 1,
                    result_refs: [activatedRef],
                    activated: [
                      {
                        requested_ref: activatedRef,
                        executable_ref: activatedRef,
                        provider_name: "lsp_diagnostics",
                        definition: toolDefinition,
                        definition_digest: toolDigest,
                        payload_chars: toolChars,
                        payload_tokens: toolTokens,
                      },
                    ],
                    active_refs: [activatedRef],
                    active_definition_digest: SAMPLE_HASH,
                    active_payload_chars: 100 + toolChars,
                    active_payload_tokens: 25 + toolTokens,
                  }),
                },
                time: { start: threeDaysAgo + 110, end: threeDaysAgo + 120 },
              },
            } as Message.Part,
            {
              type: "tool",
              id: obsToolPartID,
              messageID,
              sessionID: source.id,
              callID: "call-read-1",
              tool: "read",
              state: {
                status: "completed",
                input: { filePath: "large.log" },
                output: "x".repeat(5_000),
                title: "read large.log",
                metadata: {},
                time: { start: threeDaysAgo + 130, end: threeDaysAgo + 150 },
              },
            } as Message.Part,
          ],
        })
        await Session.persistMessage(a1)

        const policy = historicalObservationPolicy
        const charsBefore = 5_000
        const charsAfter = ToolContextPruning.projectedChars(
          policy,
          charsBefore,
          ToolContextPruning.CURRENT_VERSION,
        )
        const pruningReceipt = ToolContextPruning.Receipt.parse({
          version: ToolContextPruning.CURRENT_VERSION,
          actor: "orchestrator",
          policy,
          providerID: "openai",
          modelID: "gpt-5.4",
          charsBefore,
          charsAfter,
          timeCreated: threeDaysAgo + 180,
          sourceMessageID: a1.info.id,
          promptGeneration: "gen-1",
        })

        recordBaselines(source.id, "initial")
        SessionEventLog.append({
          sessionID: source.id,
          kind: "session_control",
          refID: `micro-compaction:${a1.info.id}`,
          payload: {
            control_kind: ToolContextPruning.CONTROL_KIND,
            part_count: 1,
            chars_saved: charsBefore - charsAfter,
            receipts: {
              [obsToolPartID]: pruningReceipt,
            },
          },
          timeCreated: threeDaysAgo + 180,
        })

        const fork1 = await Session.fork({ sessionID: source.id })
        const fork2 = await Session.fork({ sessionID: fork1.id })
        const fork2Subagent = await Session.fork({ sessionID: fork2.id, purpose: "subagent" })
        const replay = await Session.create({ kind: "assistant", title: "Imported observations" })
        await SessionEventLog.importJsonl(replay.id, await SessionEventLog.exportJsonl(fork1.id))
        await Database.awaitEffectIdle(10_000)
        Database.close()
        for (const copy of [source, fork1, fork2, fork2Subagent, replay]) {
          const score = SessionEventLog.evaluateHarnessScorecard(copy.id)
          expect(score).toMatchObject({
            microCompactionEvents: 1, microCompactionPartsMasked: 1, microCompactionCharsSaved: charsBefore - charsAfter,
          })
          expect(SessionEventLog.formatHarnessScorecard(score)).toContain(`masked_parts=1, chars_saved=${charsBefore - charsAfter}`)
        }

        for (const copy of [fork1, fork2, fork2Subagent]) {
          expect(SessionRuntimeContext.loadSkillSurfaceBaseline(copy.id, "coding", "skill")?.stableSection).toBe("initial")
          expect(SessionRuntimeContext.projectMemoryUpdate(copy.id, Instance.project.id, []).kind).toBe("current")
        }
        const fork1Messages = await Session.messages({ sessionID: fork1.id })
        const nextOccurrenceID = Identifier.ascending("message")
        const revealedOnFork1 = persistedPriorSessionRevealedCapabilities({
          sessionID: fork1.id,
          agentID: "coding",
          occurrenceID: nextOccurrenceID,
        })

        const fork1Events = SessionEventLog.list(fork1.id)
        const controlKinds = fork1Events
          .filter((event) => event.kind === "session_control")
          .map((event) => (event.payload as { control_kind?: string }).control_kind)

        const forkedAssistantMessage = fork1Messages[1]!
        const forkedReadPart = forkedAssistantMessage.parts.find(
          (part) => part.type === "tool" && part.tool === "read",
        )!
        const latchedMasks = SessionObservationMicroCompactor.loadLatchedReceipts(fork1.id)
        const remappedReceipt = latchedMasks.get(forkedReadPart.id)

        expect({
          // Byte-exact copied user parts (only the original single text part, zero extra calendar reminder part)
          copiedUserPartCount: fork1Messages[0]!.parts.length,
          copiedUserText: (fork1Messages[0]!.parts[0] as { text?: string })?.text,
          // Dynamically revealed tools remain active on Turn 1 of the fork
          revealedProviderNames: revealedOnFork1.map((item) => item.providerName),
          // Control events include session_forked + baselines + micro-compaction receipt
          controlKinds,
          // Latched micro-compaction mask targets the remapped cloned part ID and remapped sourceMessageID
          latchedCharsBefore: remappedReceipt?.charsBefore,
          latchedSourceMessageID: remappedReceipt?.sourceMessageID,
          // Multi-generation forks and delegated subagents share the root cacheAffinityKey
          fork1Affinity: Session.cacheAffinityKey(fork1),
          fork2Affinity: Session.cacheAffinityKey(fork2),
          subagentAffinity: Session.cacheAffinityKey(fork2Subagent, fork2),
        }).toEqual({
          copiedUserPartCount: 1,
          copiedUserText: "Search capability and inspect big output",
          revealedProviderNames: ["lsp_diagnostics"],
          controlKinds: [
            SESSION_FORKED_CONTROL_KIND,
            SessionRuntimeContext.SKILL_BASELINE_CONTROL_KIND,
            SessionRuntimeContext.MEMORY_BASELINE,
            ToolContextPruning.CONTROL_KIND,
          ],
          latchedCharsBefore: 5_000,
          latchedSourceMessageID: forkedAssistantMessage.info.id,
          fork1Affinity: source.id,
          fork2Affinity: source.id,
          subagentAffinity: source.id,
        })
      },
    })
  }, 60_000)

  test("isolation='worktree' provisions an isolated Git worktree grouped under the owning Project in WorkLedger, and ancestor deletion tombstones truncation artifacts across multi-generation forks", async () => {
    const gitRepo = await mkdtemp(path.join(os.tmpdir(), "oc-sota-fork-worktree-"))
    let isolatedWorktreeDir = ""
    try {
      execFileSync("git", ["init"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.email", "test@opencorvus.invalid"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.name", "OpenCorvus Test"], { cwd: gitRepo, stdio: "ignore" })
      await writeFile(path.join(gitRepo, "README.md"), "# SOTA Fork Repo\n", "utf8")
      execFileSync("git", ["add", "README.md"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["commit", "-m", "initial commit"], { cwd: gitRepo, stdio: "ignore" })

      await Instance.provide({
        directory: gitRepo,
        fn: async () => {
          const rootSource = await createRightSidebarConversationSession("chat", { title: "Worktree Root" })
          const truncated = await Truncate.output(
            "line\n".repeat(3_000),
            {
              maxLines: 20,
              sessionID: rootSource.id,
              executionAuthority: {
                kind: "conversation",
                sessionID: rootSource.id,
                projectID: rootSource.projectID,
                directory: gitRepo,
              },
            },
            Tool.executionSurface(["read", "bash"], []),
          )
          expect(truncated.truncated).toBe(true)
          const savedOutputPath = truncated.truncated && truncated.outputPath ? truncated.outputPath : ""
          expect(Boolean(savedOutputPath)).toBe(true)

          const u1 = makeUserMessage(rootSource.id, "Run verbose build", 1_000)
          await Session.persistMessage(u1)
          const a1 = makeAssistantMessage(rootSource.id, u1.info.id, "Verbose build completed.", {
            created: 1_100,
            completed: 1_200,
            extraParts: (messageID) => [
              {
                type: "tool",
                id: Identifier.ascending("part"),
                messageID,
                sessionID: rootSource.id,
                callID: "call-bash-verbose",
                tool: "bash",
                state: {
                  status: "completed",
                  input: { command: "bun run build" },
                  output: truncated.content,
                  title: "bun run build",
                  metadata: { outputPath: savedOutputPath, truncated: true },
                  time: { start: 1_110, end: 1_180 },
                },
              } as Message.Part,
            ],
          })
          await Session.persistMessage(a1)

          // Generation 1: shared fork; Generation 2: isolated worktree grandchild fork
          const gen1Fork = await Session.fork({ sessionID: rootSource.id })
          const gen2WorktreeFork = await Session.fork({
            sessionID: gen1Fork.id,
            isolation: "worktree",
          })
          isolatedWorktreeDir = gen2WorktreeFork.directory
          const lineage = Session.forkLineage(gen2WorktreeFork.metadata)!

          // Write an isolated edit inside the forked worktree and verify main repo README.md stays pristine
          await writeFile(path.join(isolatedWorktreeDir, "README.md"), "# Modified in Fork Worktree\n", "utf8")

          const ledger = await listWorkLedger({ directory: gitRepo, limit: 50 })
          const worktreeChatRow = ledger.rows.find(
            (row) => row.kind === "chat" && row.id === gen2WorktreeFork.id,
          )

          expect({
            isolation: lineage.isolation,
            hasBranch: Boolean(lineage.worktreeBranch),
            ancestorSessionIDs: lineage.ancestorSessionIDs,
            distinctDirectory: path.resolve(isolatedWorktreeDir) !== path.resolve(gitRepo),
            mainRepoReadme: await readFile(path.join(gitRepo, "README.md"), "utf8"),
            worktreeReadme: await readFile(path.join(isolatedWorktreeDir, "README.md"), "utf8"),
            ledgerProjectDirectoryMatchesMainRepo:
              worktreeChatRow?.kind === "chat" &&
              path.resolve(worktreeChatRow.projectDirectory ?? "") === path.resolve(gitRepo),
          }).toEqual({
            isolation: "worktree",
            hasBranch: true,
            ancestorSessionIDs: [rootSource.id, gen1Fork.id],
            distinctDirectory: true,
            mainRepoReadme: "# SOTA Fork Repo\n",
            worktreeReadme: "# Modified in Fork Worktree\n",
            ledgerProjectDirectoryMatchesMainRepo: true,
          })

          // Delete both rootSource and gen1Fork; grandchild gen2WorktreeFork is still live so rootSource's tool-output file must remain readable via tombstoning!
          const delGen1 = await EngineService.deleteSession(gen1Fork.id)
          const delRoot = await EngineService.deleteSession(rootSource.id)
          const retainedContent = await readFile(savedOutputPath, "utf8")

          expect({
            gen1Outcome: delGen1.status,
            gen1Retained: delGen1.sessionHistoryRetained,
            rootOutcome: delRoot.status,
            rootRetained: delRoot.sessionHistoryRetained,
            retainedStartsWithLine: retainedContent.startsWith("line\n"),
          }).toEqual({
            gen1Outcome: "tombstoned",
            gen1Retained: true,
            rootOutcome: "tombstoned",
            rootRetained: true,
            retainedStartsWithLine: true,
          })
        },
      })
    } finally {
      if (isolatedWorktreeDir) {
        try {
          execFileSync("git", ["worktree", "remove", "--force", isolatedWorktreeDir], {
            cwd: gitRepo,
            stdio: "ignore",
          })
        } catch {
          /* best-effort test teardown */
        }
        await rm(isolatedWorktreeDir, { recursive: true, force: true }).catch(() => undefined)
      }
      await rm(gitRepo, { recursive: true, force: true }).catch(() => undefined)
    }
  }, 60_000)
})
