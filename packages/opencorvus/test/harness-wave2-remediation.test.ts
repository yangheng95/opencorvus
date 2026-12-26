import type { Message } from "@/session/message"
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tool } from "ai"
import z from "zod"
import { Identifier } from "@/id/id"
import { LspManager } from "@/lsp/manager"
import { closeMissionExecutionOperation } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import {
  createToolExecutionBatchMonitor,
  executeCollectedToolCalls,
  ToolWavePreemptedError,
} from "@/runtime/tool-pipeline"
import { Session } from "@/session"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { EngineService } from "@/task-api"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { SessionProcessor } from "@/session/processor"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { SessionInboxEventTable } from "@/session/session.sql"
import { createSubagentWorktree, removeSubagentWorktree } from "@/session/subagent-worktree"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { Database, desc, eq } from "@/storage/db"
import { normalizeCodeIntelResult } from "@/tool/code-intel"
import { BashTool } from "@/tool/bash"
import { bindToolExecutionMode, bindToolRepeatCallPolicy } from "@/tool/execution-mode"
import { createToolExecutionSurface } from "@/tool/execution-surface"
import { GlobTool } from "@/tool/glob"
import { SearchCodeTool } from "@/tool/grep"
import { ListTool } from "@/tool/ls"
import { ProcessTool } from "@/tool/process"
import { ReadTool } from "@/tool/read"
import { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncation"
import { hostGit } from "@/util/git"
import { conversationAuthority } from "./fixture/conversation-authority"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"

function assistantFields() {
  return {
    providerID: "test", modelID: "test", path: { cwd: process.cwd(), root: process.cwd() },
    cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
}

async function makeToolCtx(
  sessionID: string,
  toolIDs: readonly string[],
  messageID = Identifier.ascending("message"),
): Promise<Tool.Context> {
  return {
    sessionID,
    messageID,
    agent: "coding",
    callID: Identifier.ascending("part"),
    abort: AbortSignal.timeout(30_000),
    messages: [],
    executionAuthority: await conversationAuthority(sessionID),
    executionSurface: createToolExecutionSurface({
      toolIDs,
      permission: [],
    }),
    metadata: () => {},
  }
}

async function seedPersistedOriginMessages(sessionID: string) {
  const userID = Identifier.ascending("message")
  await Session.updateMessage({
    id: userID,
    sessionID,
    role: "user",
    author: "user",
    time: { created: Date.now() },
    agent: "coding",
    model: { providerID: "test-provider", modelID: "test-model" },
  })
  const assistantID = Identifier.ascending("message")
  await Session.updateMessage({
    id: assistantID,
    parentID: userID,
    sessionID,
    role: "assistant",
    author: "assistant",
    time: { created: Date.now() },
    agent: "coding",
    variant: "review",
    providerID: "test-provider",
    modelID: "test-model",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0,
    tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  return { userID, assistantID }
}

afterEach(async () => {
  await PersistentShellRegistry.disposeAll("wave2-test-cleanup").catch(() => undefined)
  await resetMemoryDatabase()
})

describe("Wave 2 Harness Remediation Positive Contracts", () => {
  test.each(["archive", "archive at zero", "remove origin", "stop", "reopen", "same mission", "child deletion", "child tombstone"])("background queue ownership after %s during worktree inspection", async change => {
    await using project = await memoryProject("parent-wake")
    await Instance.provide({ directory: project.path, fn: async () => {
      const mission = change === "stop" || change === "reopen" || change === "same mission"
        ? await ensureMissionSession({
            missionID: "parent-wake", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
          })
        : undefined
      const parent = mission ?? await Session.create({ kind: "assistant" })
      const sessionID = parent.id
      if (mission) await openMissionThroughRealWake({
        missionID: mission.missionID, sessionID, source: "mission.dispatch", requestID: "launch",
      })
      const { assistantID } = await seedPersistedOriginMessages(sessionID)
      const child = await Session.create({ kind: "assistant", parentID: sessionID })
      const checking = Promise.withResolvers<void>()
      const inspected = Promise.withResolvers<undefined>()
      const publishing = BackgroundWakeup.notifySubagentSettled({
        directory: project.path, originMessageID: assistantID,
        snapshot: {
          sessionID: child.id, parentSessionID: sessionID, title: child.title, agent: "coding",
          model: { providerID: "test-provider", modelID: "test-model" }, readOnly: true, forked: false,
          status: "completed", startedAt: Date.now(), endedAt: Date.now(), handoff: "Finished the previous review.",
        },
        inspectWorktree: () => { checking.resolve(); return inspected.promise },
        isConsumed: () => false,
      })
      await checking.promise
      if (mission && change !== "same mission") {
        const closed = await closeMissionExecutionOperation({
          missionID: mission.missionID, sessionID, source: "mission.abort", requestID: "pause",
          provenance: { kind: "request", surface: "api", reason: "Pause the review" },
        })
        expect(closed.state).toBe("closed")
        if (change === "reopen") await openMissionThroughRealWake({
          missionID: mission.missionID, sessionID, source: "mission.wake", requestID: "resume",
        })
      } else if (change === "archive" || change === "archive at zero") {
        await Session.setArchived({ sessionID, time: change === "archive" ? Date.now() : 0 })
      } else if (change === "remove origin") {
        await Session.removeMessage({ sessionID, messageID: assistantID })
      } else if (change === "child deletion" || change === "child tombstone") {
        if (change === "child tombstone") await Session.fork({ sessionID: child.id, purpose: "side-chat" })
        const deletion = await EngineService.deleteSession(child.id, { projectID: parent.projectID })
        expect(deletion.status).toBe(change === "child deletion" ? "physically_deleted" : "tombstoned")
      }
      const owner = SessionPromptState.start(sessionID, project.path)
      if (!owner) throw new Error("Expected to acquire the next prompt")
      try {
        inspected.resolve(undefined)
        await publishing
        if (change === "archive" || change === "archive at zero") await Session.setArchived({ sessionID, time: null })
        const next = SessionInbox.enqueue({
          sessionID, sourceKind: mission ? "mission" : "user", agent: mission ? "mission" : "coding",
          requestID: "next-review", parts: [{ type: "text", text: "Review the current changes." }],
        }, { wakeup: false })
        const requests = SessionInbox.state(sessionID).nextTurn.map(item => item.requestID)
        if (change === "same mission") {
          expect(requests).toEqual([expect.stringContaining("subagent-settled:" + child.id), "next-review"])
          expect(next).toMatchObject({ position: 1, view: { revision: 2 } })
        } else {
          expect(requests).toEqual(["next-review"])
          expect(next).toMatchObject({ position: 0, view: { revision: 1 } })
        }
      } finally {
        await SessionPromptState.finish(sessionID, owner, project.path)
      }
    } })
  }, 60_000)

  test.each(["delete", "tombstone", "return", "recover"])("queued child handoff follows the deletion boundary on %s", async action => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID, projectID } = await Session.create({ kind: "assistant" })
      const { assistantID } = await seedPersistedOriginMessages(sessionID)
      const owner = SessionPromptState.start(sessionID, project.path)
      if (!owner) throw new Error("Expected a parent prompt")
      try {
        const notify = async (title: string) => {
          const child = await Session.create({ kind: "assistant", parentID: sessionID, title })
          await BackgroundWakeup.notifySubagentSettled({
            directory: project.path, originMessageID: assistantID, isConsumed: () => false,
            snapshot: {
              sessionID: child.id, parentSessionID: sessionID, title, agent: "coding",
              model: { providerID: "test-provider", modelID: "test-model" }, readOnly: true, forked: false,
              status: "completed", startedAt: child.time.created, endedAt: Date.now(), handoff: "Review complete.",
            },
          })
          return child.id
        }
        const removed = await notify("First review")
        const sibling = await notify("Second review")
        const original = SessionInbox.state(sessionID).nextTurn
        expect(original.map(item => item.requestID)).toEqual([
          expect.stringContaining("subagent-settled:" + removed), expect.stringContaining("subagent-settled:" + sibling),
        ])
        const claimed = action === "return" || action === "recover"
          ? SessionInbox.claim({ sessionID, target: "next_turn", ownerGeneration: SessionPromptOwner.current(sessionID)!.generation })
          : undefined
        if (action === "tombstone") await Session.fork({ sessionID: removed, purpose: "side-chat" })
        const deletion = await EngineService.deleteSession(removed, { projectID })
        expect(deletion.status).toBe(action === "tombstone" ? "tombstoned" : "physically_deleted")
        if (claimed) {
          expect(claimed.claim.items.map(item => item.id)).toEqual([original[0]!.id])
          if (action === "return") SessionInbox.returnClaim({ sessionID, claimID: claimed.claim.claimID, reason: "interrupted" })
          else {
            await SessionPromptState.finish(sessionID, owner, project.path)
            expect(SessionInbox.recoverDeadOwnerClaim(sessionID)).toBe(true)
          }
        }
        const next = SessionInbox.enqueue({
          sessionID, sourceKind: "user", agent: "coding", requestID: "follow-up",
          parts: [{ type: "text", text: "Check the second review." }],
        }, { wakeup: false })
        expect({ position: next.position, items: SessionInbox.state(sessionID).nextTurn.map(item => item.id) })
          .toEqual({ position: 1, items: [original[1]!.id, next.item.id] })
        const events = Database.use(db => db.select().from(SessionInboxEventTable)
          .where(eq(SessionInboxEventTable.session_id, sessionID)).all())
        expect(events.filter(event => event.kind === "removed").map(event => event.payload))
          .toEqual([{ itemID: original[0]!.id }])
      } finally {
        await SessionPromptState.finish(sessionID, owner, project.path)
      }
    } })
  }, 120_000)

  test("a collected child stays consumed during worktree inspection across a full parent history", async () => {
    await using project = await memoryDirectory()
    const model = { providerID: "local-wake", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    using server = provider.server
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const { assistantID } = await seedPersistedOriginMessages(sessionID)
      const owner = SessionPromptState.start(sessionID, project.path)
      if (!owner) throw new Error("Expected the parent to own its prompt")
      const checking = Promise.withResolvers<void>()
      const inspected = Promise.withResolvers<undefined>()
      const consumed = Promise.withResolvers<boolean>()
      const hold = Promise.withResolvers<void>()
      const stop = new AbortController()
      const siblings: Promise<unknown>[] = []
      const input = {
        parentID: sessionID, directory: project.path, model, agent: "coding",
        promptText: "Review the change.",
        metadata: { delegation: { kind: "session-local", parentAgent: "coding", readOnly: true } },
        fallbackCancellation: {
          actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "Parent stopped",
        },
      } as const
      try {
        const handle = await SubagentRuntime.spawn({ ...input, title: "Original review" })
        SubagentRuntime.registerManagedRun(handle, (snapshot, isConsumed) => BackgroundWakeup.notifySubagentSettled({
          directory: project.path, originMessageID: assistantID, snapshot,
          inspectWorktree: () => { checking.resolve(); return inspected.promise },
          isConsumed: () => { const claimed = isConsumed(); consumed.resolve(claimed); return claimed },
        }))
        const reply = await handle.completion
        await checking.promise
        for (let index = 0; index < 32; index++) {
          const sibling = await SubagentRuntime.spawn({
            ...input, title: "Pending review " + index, signal: stop.signal,
            withExecutionContext: async run => { await hold.promise; return run() },
          })
          siblings.push(sibling.completion)
          SubagentRuntime.registerManagedRun(sibling)
        }
        const pending = SubagentRuntime.listManagedRuns(sessionID).filter(run => run.status === "running")
        expect(pending).toHaveLength(32)
        for (const run of pending) expect(run).toMatchObject({ readOnly: true, forked: false, agent: "coding", model })
        const receipt = await SessionHarnessDriver.open(sessionID).submit({
          type: "subagent", action: "wait", sessionID: handle.session.id, waitMs: 0,
        })
        expect(receipt.detail).toMatchObject({
          allSettled: true, snapshots: [{ finalMessageID: reply.finalMessageID, handoff: "provider reply 1" }],
        })
        inspected.resolve(undefined)
        const claimed = await consumed.promise
        const next = SessionInbox.enqueue({
          sessionID, sourceKind: "user", agent: "coding", requestID: "next-review",
          parts: [{ type: "text", text: "Review the next change." }],
        }, { wakeup: false })
        expect({ claimed, position: next.position, requests: SessionInbox.state(sessionID).nextTurn.map(item => item.requestID) })
          .toEqual({ claimed: true, position: 0, requests: ["next-review"] })
      } finally {
        inspected.resolve(undefined)
        stop.abort()
        hold.resolve()
        await Promise.allSettled(siblings)
        await SessionPromptState.finish(sessionID, owner, project.path)
      }
    } })
  }, 120_000)

  test("Wave2-P0-1: background subagents and background processes enqueue reactive SessionInbox wake items and retire them on synchronous consumption", async () => {
    await using proj = await memoryDirectory()
    const model = { providerID: "local-wake", modelID: "session-prompt-owner-model" }
    const summary = "Completed deep audit of 12 modules.".padStart(2399, "验")
    const handoff = "🧾" + summary
    const provider = startControlledStreamingProvider({
      autoRelease: true, promptDeltas: [{ content: handoff }],
    })
    using server = provider.server
    await configurePermissionProject(proj.path, model, provider.apiURL)
    await Instance.provide({
      directory: proj.path,
      fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "Reactive Parent" })
        const { assistantID } = await seedPersistedOriginMessages(parent.id)

        // Hold local + durable prompt owner via SessionPromptState so enqueueAndWake stages into next_turn without background network LLM calls.
        const owner = SessionPromptState.start(parent.id, proj.path)
        expect(owner).toBeInstanceOf(AbortSignal)
        if (!owner) throw new Error("expected acquired SessionPromptState owner")

        try {
          const handle = await SubagentRuntime.spawn({
            title: "Background Worker", parentID: parent.id, directory: proj.path,
            model, agent: "coding", promptText: "Audit the modules.",
            metadata: { delegation: { kind: "session-local", parentAgent: "coding", readOnly: true } },
            fallbackCancellation: {
              actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "Parent stopped",
            },
          })
          const child = handle.session
          SubagentRuntime.registerManagedRun(handle, (snapshot, isConsumed) => BackgroundWakeup.notifySubagentSettled({
            directory: proj.path, originMessageID: assistantID, snapshot, isConsumed,
          }))

          const waitForInboxNextTurn = async (expectedCount: number, timeoutMs = 5_000) => {
            const deadline = Date.now() + timeoutMs
            while (Date.now() < deadline) {
              const cur = SessionInbox.state(parent.id)
              if (cur.nextTurn.length === expectedCount) return cur
              await new Promise((resolve) => setTimeout(resolve, 20))
            }
            return SessionInbox.state(parent.id)
          }

          expect((await handle.completion).inputMessageID).toBe(handle.inputMessageID)
          const afterSubagent = await waitForInboxNextTurn(1)
          expect(afterSubagent.nextTurn.length).toBe(1)
          expect(afterSubagent.nextTurn[0]?.sourceKind).toBe("subagent")
          expect(afterSubagent.nextTurn[0]).toMatchObject({
            agent: "coding", model: { providerID: "test-provider", modelID: "test-model" }, variant: "review",
          })
          expect(afterSubagent.nextTurn[0]?.author).toBe("subagent")
          expect(afterSubagent.nextTurn[0]?.editable).toBe(false)
          expect(afterSubagent.nextTurn[0]?.textPreview).toContain("..." + summary)

          const latestEvent = () => Database.use(db => db.select().from(SessionInboxEventTable)
            .where(eq(SessionInboxEventTable.session_id, parent.id)).orderBy(desc(SessionInboxEventTable.seq)).limit(1).get())
          const receipt = await SessionHarnessDriver.open(parent.id).submit({
            type: "subagent", action: "wait", sessionID: child.id, waitMs: 0,
          })
          expect(receipt.detail).toMatchObject({
            allSettled: true,
            snapshots: [{ sessionID: child.id, status: "completed", handoff }],
          })
          expect(latestEvent()).toMatchObject({ kind: "removed", payload: { itemID: afterSubagent.nextTurn[0]!.id } })

          // Now verify BackgroundProcessRegistry natural exit wakeup + retirement via ProcessTool(output).
          const bgID = `bg_${Identifier.ascending("part").slice(-8)}`
          const register = (id: string) => BackgroundProcessRegistry.register({
            id,
            sessionID: parent.id,
            pid: 4242,
            command: "bun test --filter auth",
            description: "Run auth tests",
            cwd: proj.path,
            stop: async () => 0,
            onExited: BackgroundWakeup.bindProcessSettlement({ sessionID: parent.id, messageID: assistantID }),
          })
          const procTool = await ProcessTool.init()
          const ctx = await makeToolCtx(parent.id, ["process"], assistantID)
          const earlyID = bgID + "_early"
          const early = register(earlyID)
          early.append("Read before publication")
          early.markExited(0)
          const consumed = await procTool.execute({ action: "output", process_id: earlyID }, ctx)
          expect(consumed.metadata.snapshot).toMatchObject({ id: earlyID, status: "exited", exitCode: 0 })
          const reg = register(bgID)
          const report = "24 pass, 0 fail".padStart(1199, "测")
          reg.append("🧾" + report + "\n")
          reg.markExited(0)
          const afterProc = await waitForInboxNextTurn(1)
          expect(afterProc.nextTurn.map(item => item.requestID)).toEqual(["process-settled:" + bgID])
          expect(afterProc.nextTurn[0]?.sourceKind).toBe("tool_context")
          expect(afterProc.nextTurn[0]).toMatchObject({
            agent: "coding", model: { providerID: "test-provider", modelID: "test-model" }, variant: "review",
          })
          expect(afterProc.nextTurn[0]?.author).toBe("process")
          expect(afterProc.nextTurn[0]?.editable).toBe(false)
          expect(afterProc.nextTurn[0]?.textPreview).toContain("..." + report)

          const followUp = SessionInbox.enqueue({
            sessionID: parent.id,
            requestID: `${afterProc.nextTurn[0]!.requestID}-followup`,
            parts: [{ type: "text", text: "Explain the test result." }],
          })
          const readRes = await procTool.execute({ action: "output", process_id: bgID }, ctx)
          expect(readRes.output).toContain("status: exited")
          expect(latestEvent()).toMatchObject({ kind: "removed", payload: { itemID: afterProc.nextTurn[0]!.id } })
          expect(SessionInbox.state(parent.id).nextTurn).toMatchObject([{
            id: followUp.item.id, sourceKind: "user", textPreview: "Explain the test result.",
          }])
        } finally {
          await SessionPromptState.finish(parent.id, owner, proj.path)
        }
      },
    })
  }, 60_000)

  test("Wave2-P0-2: Truncate.output recovery files under Project.worktree remain observation-only and batch-readable inside isolated subagent worktrees while cross-session paths stay read_local", async () => {
    await using proj = await memoryProject("wave2-p0-2-tool-output-read")
    await hostGit(["init", "-b", "main"], { cwd: proj.path })
    await hostGit(["config", "user.email", "test@opencorvus.local"], { cwd: proj.path })
    await hostGit(["config", "user.name", "OpenCorvus Test"], { cwd: proj.path })
    await fs.writeFile(path.join(proj.path, "seed.txt"), "seed\n", "utf8")
    await hostGit(["add", "seed.txt"], { cwd: proj.path })
    await hostGit(["commit", "-m", "init"], { cwd: proj.path })

    let wtDir = ""
    try {
      const wt = await Instance.provide({
        directory: proj.path,
        fn: async () => createSubagentWorktree(proj.path),
      })
      wtDir = wt.worktreeDir

      // Enter the isolated worktree (where Instance.worktree !== Instance.project.worktree).
      await Instance.provide({
        directory: wtDir,
        fn: async () => {
          const ownSession = await Session.create({ kind: "assistant", title: "Isolated Worktree Session" })
          const otherSession = await Session.create({ kind: "assistant", title: "Other Session" })
          const ctx = await makeToolCtx(ownSession.id, ["read", "search_code", "glob", "list"])
          const otherCtx = await makeToolCtx(otherSession.id, ["read"])

          const bigLines = Array.from({ length: 2_500 }, (_, idx) => `ROW_${idx + 1}_PAYLOAD_MARKER`).join("\n")
          const ownTruncated = await Truncate.output(
            bigLines,
            {
              sessionID: ownSession.id,
              executionAuthority: ctx.executionAuthority!,
            },
            ctx.executionSurface,
          )
          expect(ownTruncated.truncated).toBe(true)
          if (!ownTruncated.truncated || !ownTruncated.outputPath) throw new Error("expected persisted outputPath")

          const otherTruncated = await Truncate.output(
            bigLines,
            {
              sessionID: otherSession.id,
              executionAuthority: otherCtx.executionAuthority!,
            },
            otherCtx.executionSurface,
          )
          if (!otherTruncated.truncated || !otherTruncated.outputPath) throw new Error("expected other outputPath")

          // Observe the access classification together with the actual same-session read.
          const ownReadDesc = await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "read",
            args: { filePath: ownTruncated.outputPath },
            sessionID: ownSession.id,
          })

          // Cross-session tool-output file is strictly classified as external read_local.
          const crossSessionDesc = await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "read",
            args: { filePath: otherTruncated.outputPath },
            sessionID: ownSession.id,
          })
          expect(crossSessionDesc?.effectClass).toBe("read_local")

          // Both single-file and batch `files` ReadTool succeed on the session's own recovery file from inside the isolated worktree!
          const readImpl = await ReadTool.init()
          const singlePage = await readImpl.execute(
            { filePath: ownTruncated.outputPath, offset: 2495, limit: 10 },
            ctx,
          )
          expect(singlePage.output).toContain("ROW_2500_PAYLOAD_MARKER")
          expect({
            access: ownReadDesc?.effectClass ?? "observation",
            sessionID: ctx.sessionID,
            metadata: singlePage.metadata,
          }).toMatchObject({
            access: "observation", sessionID: ownSession.id,
            metadata: { readType: "text", offset: 2495, totalLines: 2500 },
          })

          const batchPage = await readImpl.execute(
            { files: [{ filePath: ownTruncated.outputPath, offset: 1, limit: 5 }] },
            ctx,
          )
          expect(batchPage.output).toContain("ROW_1_PAYLOAD_MARKER")
        },
      })
    } finally {
      if (wtDir) {
        await removeSubagentWorktree(proj.path, wtDir).catch(() => undefined)
      }
    }
  }, 60_000)

  test("Wave2-P1-1: normalizeCodeIntelResult converts 0-based LSP wire ranges and file:// URIs to 1-based workspace-relative coordinates with severity labels", async () => {
    await using proj = await memoryProject("wave2-p1-1-code-intel")
    const targetFile = path.join(proj.path, "src", "engine.ts")
    const targetUri = LspManager.filePathToUri(targetFile)

    const rawWire = {
      uri: targetUri,
      diagnostics: [
        {
          severity: 1,
          message: "Type 'string' is not assignable to type 'number'.",
          range: {
            start: { line: 0, character: 4 },
            end: { line: 0, character: 12 },
          },
        },
      ],
      definitions: [
        {
          targetUri,
          targetRange: {
            start: { line: 41, character: 0 },
            end: { line: 49, character: 1 },
          },
          targetSelectionRange: {
            start: { line: 41, character: 16 },
            end: { line: 41, character: 28 },
          },
        },
      ],
    }

    const normalized = normalizeCodeIntelResult(rawWire, proj.path) as { file: string; diagnostics: unknown[]; definitions: unknown[] }
    expect(normalized.file).toBe("src/engine.ts")
    expect(normalized.diagnostics[0]).toMatchObject({
      severity: 1,
      severityLabel: "error",
      range: {
        start: { line: 1, character: 5 },
        end: { line: 1, character: 13 },
      },
    })
    expect(normalized.definitions[0]).toMatchObject({
      targetFile: "src/engine.ts",
      targetRange: {
        start: { line: 42, character: 1 },
        end: { line: 50, character: 2 },
      },
      targetSelectionRange: {
        start: { line: 42, character: 17 },
        end: { line: 42, character: 29 },
      },
    })
  })

  test("Wave2-P1-2: search_code supports fixed_strings/case_insensitive/context_lines/output_mode/pagination, list exposes bin/ and env/ with depth, and glob paginates cleanly", async () => {
    await using proj = await memoryProject("wave2-p1-2-search-trio")
    await fs.mkdir(path.join(proj.path, "bin"), { recursive: true })
    await fs.mkdir(path.join(proj.path, "env", "nested"), { recursive: true })
    await fs.writeFile(
      path.join(proj.path, "bin", "cli.ts"),
      ["const header = 'init'", "const expr = 'foo(bar)[0] + $baz'", "const footer = 'done'"].join("\n"),
      "utf8",
    )
    await fs.writeFile(
      path.join(proj.path, "env", "nested", "prod.ts"),
      ["export const MODE = 'PROD'", "export const LITERAL = 'FOO(BAR)[0] + $BAZ'"].join("\n"),
      "utf8",
    )

    await Instance.provide({
      directory: proj.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Search Trio" })
        const ctx = await makeToolCtx(session.id, ["search_code", "list", "glob"])

        const searchImpl = await SearchCodeTool.init()
        const fixedInsensitive = await searchImpl.execute(
          {
            pattern: "foo(bar)[0] + $baz",
            fixed_strings: true,
            case_insensitive: true,
            context_lines: 1,
          },
          ctx,
        )
        expect(fixedInsensitive.metadata.matches).toBe(2)
        expect(fixedInsensitive.output).toContain("Line 1: const header = 'init'")
        expect(fixedInsensitive.output).toContain("Line 2: const expr = 'foo(bar)[0] + $baz'")

        const countRes = await searchImpl.execute(
          {
            pattern: "foo(bar)[0] + $baz",
            fixed_strings: true,
            case_insensitive: true,
            output_mode: "count",
          },
          ctx,
        )
        expect(countRes.output).toContain("Found 2 matches across 2 files")

        const page2 = await searchImpl.execute(
          {
            pattern: "foo(bar)[0] + $baz",
            fixed_strings: true,
            case_insensitive: true,
            output_mode: "files_with_matches",
            limit: 1,
            offset: 1,
          },
          ctx,
        )
        expect(page2.metadata).toMatchObject({ files: 2, offset: 1, limit: 1, truncated: false })
        expect(page2.output).toContain("Showing files 2..2 of 2.")

        const listImpl = await ListTool.init()
        const listed = await listImpl.execute({ depth: 2 }, ctx)
        expect(listed.output).toContain("bin/")
        expect(listed.output).toContain("cli.ts")
        expect(listed.output).toContain("env/")
        expect(listed.output).toContain("nested/ (1 file)")

        const globImpl = await GlobTool.init()
        const globPage1 = await globImpl.execute({ pattern: "**/*.ts", limit: 1, offset: 0 }, ctx)
        expect(globPage1.metadata.count).toBe(1)
        expect(globPage1.metadata.hasMore).toBe(true)
        expect(globPage1.output).toContain("Pass offset=1 for the next page.")

        const globPage2 = await globImpl.execute({ pattern: "**/*.ts", limit: 1, offset: 1 }, ctx)
        expect(globPage2.metadata.count).toBe(1)
        expect(globPage2.metadata.hasMore).toBe(false)
      },
    })
  }, 60_000)

  test("Wave2-P1-3: executeCollectedToolCalls preempts remaining serialized waves when a mid-batch next_step steer arrives without running beforeExecute on skipped waves", async () => {
    const controller = new AbortController()
    const monitor = createToolExecutionBatchMonitor({ idleMs: 5_000, signal: controller.signal })
    let steerArrived = false
    const executedIDs: string[] = []
    const preflightIDs: string[] = []

    try {
      const mutatingTool = bindToolExecutionMode(
        tool({
          inputSchema: z.object({ step: z.string() }),
          execute: async ({ step }) => {
            executedIDs.push(step)
            if (step === "first") {
              steerArrived = true
            }
            return `ran:${step}`
          },
        }),
        "serialized",
      )

      const result = await executeCollectedToolCalls({
        calls: [
          { toolCallId: "c1", toolName: "run_mut", input: { step: "first" } },
          { toolCallId: "c2", toolName: "run_mut", input: { step: "second" } },
          { toolCallId: "c3", toolName: "run_mut", input: { step: "third" } },
        ],
        tools: { run_mut: mutatingTool },
        messages: [],
        monitor,
        shouldPreemptRemainingWaves: () => steerArrived,
        beforeExecute: (call) => {
          preflightIDs.push(call.toolCallId)
        },
        onCompleted: () => {},
        onError: () => {},
      })

      expect(result.preempted).toBe(true)
      expect(executedIDs).toEqual(["first"])
      expect(preflightIDs).toEqual(["c1"])
      expect(result.outcomes).toHaveLength(3)
      expect(result.outcomes[0]).toMatchObject({ status: "completed", toolCallId: "c1", output: "ran:first" })
      expect(result.outcomes[1]?.status).toBe("error")
      expect(result.outcomes[2]?.status).toBe("error")
      if (result.outcomes[1]?.status === "error") {
        expect(result.outcomes[1].error).toBeInstanceOf(ToolWavePreemptedError)
      }
    } finally {
      monitor.dispose()
    }
  })

  test("Wave2-P2-1: RepeatCallGuard catches failing loops with dynamic timestamps/durations and preserves active turn history across >120s approval pauses", async () => {
    await using project = await memoryProject("repeat-command-timing")
    const bash = await Instance.provide({ directory: project.path, fn: () => BashTool.init() })
    const definition = bindToolRepeatCallPolicy({}, bash.repeatCallPolicy!)
    const run = SessionProcessor.createToolLoopState("ses_repeat_test")
    const userMsgID = "msg_active_turn_1"
    let clock = 1_700_000_000_000
    const actions: string[] = []
    const advisories: Array<string | undefined> = []

    for (let attempt = 1; attempt <= 7; attempt++) {
      // Simulate a 180-second human approval or reasoning gap between attempt 3 and 4 inside the SAME user turn!
      clock += attempt === 4 ? 180_000 : 1_000
      const decision = SessionProcessor.RepeatedCallTestHooks.evaluateRepeatedToolCall(
        run,
        "bash",
        { command: "bun test test/flaky.test.ts" },
        clock,
        `step_${attempt}`,
        definition,
        userMsgID,
      )
      actions.push(decision.action)
      const dynamicOutput = `[2026-12-14T10:00:0${attempt}.12${attempt}Z] FAIL test/flaky.test.ts — Finished in ${130 + attempt * 7}ms`
      const advisory = decision.recordCompletion?.(
        {
          title: "Run test",
          output: dynamicOutput,
          metadata: { exit: 1 },
        },
        clock + 200,
      )
      advisories.push(advisory)
    }

    expect(actions).toEqual([
      "allow",
      "allow",
      "allow",
      "advisory_allow",
      "advisory_allow",
      "advisory_allow",
      "hard_break",
    ])
    expect(typeof advisories[3]).toBe("string")
    expect(typeof advisories[4]).toBe("string")
    expect(typeof advisories[5]).toBe("string")

    const retry = SessionProcessor.createToolLoopState("ses_retry_progress")
    const counts = Array.from({ length: 8 }, (_, step) => {
      const decision = SessionProcessor.RepeatedCallTestHooks.evaluateRepeatedToolCall(
        retry, "bash", { command: "status" }, clock + step, String(step), definition, userMsgID,
      )
      decision.recordCompletion?.({ title: "Wait", output: `Retry in ${8 - step}s`, metadata: { exit: 1 } })
      return decision.count
    })
    expect(counts).toEqual([1, 2, 2, 2, 2, 2, 2, 2])
  })

  test("Wave2-P2-2: SessionRuntimeContext.ephemeralHandlesUpdate reconciles cold-restart lost handles and unmentioned post-compaction live handles idempotently", () => {
    const sessionID = Identifier.descending("session")
    const userMsgID = Identifier.ascending("message")
    const assistantMsgID = Identifier.ascending("message")

    const historyWithPriorHandles: Message.WithParts[] = [
      {
        info: {
          id: userMsgID,
          sessionID,
          role: "user",
          author: "user",
          time: { created: 1000 },
          agent: "coding", model: { providerID: "test", modelID: "test" },
        },
        parts: [{ id: Identifier.ascending("part"), sessionID, messageID: userMsgID, type: "text", text: "Start dev" }],
      },
      {
        info: {
          id: assistantMsgID,
          parentID: userMsgID,
          sessionID,
          role: "assistant",
          author: "assistant",
          time: { created: 1010, completed: 1020 },
          agent: "coding", ...assistantFields(),
        },
        parts: [
          {
            id: Identifier.ascending("part"),
            sessionID,
            messageID: assistantMsgID,
            type: "tool",
            tool: "bash",
            callID: "call_bg_1",
            state: {
              status: "completed",
              input: { command: "bun run watch", background: true },
              output: "Started background process",
              title: "Watch",
              metadata: { background: true, process_id: "bg_cold_lost", shell_id: null },
              time: { start: 1011, end: 1015 },
            },
          },
          {
            id: Identifier.ascending("part"),
            sessionID,
            messageID: assistantMsgID,
            type: "tool",
            tool: "bash",
            callID: "call_sh_1",
            state: {
              status: "completed",
              input: { command: "cd packages/opencorvus", shell_id: "devshell" },
              output: "ok",
              title: "cd",
              metadata: { background: false, process_id: null, shell_id: "devshell" },
              time: { start: 1016, end: 1019 },
            },
          },
        ],
      },
    ]

    // Simulate cold restart: live registries are empty while history references bg_cold_lost and shell:devshell.
    const coldRestartNotice = SessionRuntimeContext.ephemeralHandlesUpdate({
      messages: historyWithPriorHandles,
      liveProcesses: [],
      liveShells: [],
      resolveSubagents: () => [],
    })
    expect(coldRestartNotice).toBeDefined()
    expect(coldRestartNotice!.text).toContain("bg_cold_lost")
    expect(coldRestartNotice!.text).toContain("shell:devshell")

    // An earlier delivery retires those losses even when a different live handle needs attention.
    const nextUserID = Identifier.ascending("message")
    const withDeliveredPart: Message.WithParts[] = [
      ...historyWithPriorHandles,
      {
        info: {
          id: nextUserID, sessionID, role: "user", author: "user", time: { created: 2000 }, agent: "coding",
          model: { providerID: "test", modelID: "test" },
        },
        parts: [
          SessionRuntimeContext.buildEphemeralHandlesContextPart({
            sessionID,
            messageID: nextUserID,
            snapshot: coldRestartNotice!.snapshot,
            text: coldRestartNotice!.text,
          }),
        ],
      },
    ]

    // Simulate post-compaction summary that omitted an active live background process ID.
    const summaryID = Identifier.ascending("message")
    const postCompactionMessages: Message.WithParts[] = [
      {
        info: {
          id: summaryID,
          parentID: userMsgID,
          sessionID,
          role: "assistant",
          author: "compaction",
          summary: true,
          finish: "stop",
          time: { created: 3000, completed: 3010 },
          agent: "compaction", ...assistantFields(),
        },
        parts: [
          {
            id: Identifier.ascending("part"),
            sessionID,
            messageID: summaryID,
            type: "compaction",
            auto: true,
          },
          {
            id: Identifier.ascending("part"),
            sessionID,
            messageID: summaryID,
            type: "text",
            text: "Summary: tests are running in the background.",
          },
        ],
      },
    ]
    const postCompactionNotice = SessionRuntimeContext.ephemeralHandlesUpdate({
      messages: [...withDeliveredPart, ...postCompactionMessages],
      liveProcesses: [{ id: "bg_still_alive", status: "running", command: "cargo test" }],
      liveShells: [],
      resolveSubagents: () => [],
    })
    expect(JSON.parse(postCompactionNotice!.snapshot)).toMatchObject({
      lostProcesses: [],
      lostShells: [],
      unmentionedLiveProcesses: ["bg_still_alive"],
    })
    expect(postCompactionNotice!.text).toContain("process_id=bg_still_alive")
  })

  test("SessionRuntimeContext.ephemeralHandlesUpdate reports exact interrupted background subagents while treating completed and waited subagents as settled", () => {
    const sessionID = Identifier.descending("session")
    const userMsgID = Identifier.ascending("message")
    const assistantMsgID = Identifier.ascending("message")

    const spawnPart = (callID: string, childSessionID: string, start: number): Message.ToolPart => ({
      id: Identifier.ascending("part"),
      sessionID,
      messageID: assistantMsgID,
      type: "tool",
      tool: "delegate_agent",
      callID,
      state: {
        status: "completed",
        input: { action: "spawn", instruction: `Task for ${childSessionID}`, background: true },
        output: JSON.stringify({ kind: "running", session_id: childSessionID, status: "running" }),
        title: childSessionID,
        metadata: { childSessionID, parentSessionID: sessionID, agent: "chat", background: true },
        time: { start, end: start + 1 },
      },
    })

    const messages: Message.WithParts[] = [
      {
        info: {
          id: userMsgID,
          sessionID,
          role: "user",
          author: "user",
          time: { created: 1000 },
          agent: "chat", model: { providerID: "test", modelID: "test" },
        },
        parts: [{ id: Identifier.ascending("part"), sessionID, messageID: userMsgID, type: "text", text: "Fan out" }],
      },
      {
        info: {
          id: assistantMsgID,
          parentID: userMsgID,
          sessionID,
          role: "assistant",
          author: "assistant",
          time: { created: 1010, completed: 1050 },
          agent: "chat", ...assistantFields(),
        },
        parts: [
          spawnPart("call_sub_1", "ses_completed_pending_inbox", 1011),
          spawnPart("call_sub_2", "ses_waited_single", 1013),
          spawnPart("call_sub_3", "ses_waited_partial", 1015),
          spawnPart("call_sub_4", "ses_interrupted_on_restart", 1017),
          spawnPart("call_sub_5", "ses_cancelled_in_list", 1019),
          {
            id: Identifier.ascending("part"),
            sessionID,
            messageID: assistantMsgID,
            type: "tool",
            tool: "delegate_agent",
            callID: "call_wait_single",
            state: {
              status: "completed",
              input: { action: "wait", session_id: "ses_waited_single" },
              output: JSON.stringify({
                kind: "terminal_success",
                session_id: "ses_waited_single",
                final_message_id: "msg_done_2",
                handoff: "Completed single waited run.",
              }),
              title: "ses_waited_single",
              metadata: { childSessionID: "ses_waited_single", parentSessionID: sessionID, agent: "chat" },
              time: { start: 1020, end: 1025 },
            },
          },
          {
            id: Identifier.ascending("part"),
            sessionID,
            messageID: assistantMsgID,
            type: "tool",
            tool: "delegate_agent",
            callID: "call_wait_partial",
            state: {
              status: "completed",
              input: { action: "wait", session_ids: ["ses_waited_partial", "ses_interrupted_on_restart"] },
              output: JSON.stringify({
                kind: "wait_pending",
                all_settled: false,
                timed_out: true,
                subagents: [
                  { sessionID: "ses_waited_partial", agent: "chat", status: "completed" },
                  { sessionID: "ses_interrupted_on_restart", agent: "chat", status: "running" },
                ],
              }),
              title: "Subagents running (1/2)",
              metadata: { parentSessionID: sessionID, agent: "chat", allSettled: false, timedOut: true },
              time: { start: 1026, end: 1035 },
            },
          },
          {
            ...spawnPart("call_list", "ses_cancelled_in_list", 1036),
            state: {
              status: "completed",
              input: { action: "list" },
              output: JSON.stringify({
                kind: "subagent_list", count: 1,
                subagents: [{ sessionID: "ses_cancelled_in_list", agent: "chat", status: "aborted" }],
              }),
              title: "Subagents (1)",
              metadata: { parentSessionID: sessionID, agent: "chat", count: 1 },
              time: { start: 1036, end: 1037 },
            },
          },
        ],
      },
    ]

    const inheritedID = Identifier.ascending("message")
    const inherited = {
      info: { ...messages[1].info, id: inheritedID, copySources: [] },
      parts: [{ ...spawnPart("call_source", "ses_source_review", 1009), messageID: inheritedID }],
    }
    const notice = SessionRuntimeContext.ephemeralHandlesUpdate({
      messages: [messages[0], inherited, messages[1]],
      liveProcesses: [],
      liveShells: [],
      resolveSubagents: () => [
        { sessionID: "ses_completed_pending_inbox", agent: "chat", status: "completed" },
        { sessionID: "ses_interrupted_on_restart", agent: "chat", status: "aborted" },
      ],
    })

    expect(notice).toBeDefined()
    expect(JSON.parse(notice!.snapshot)).toEqual({
      lostProcesses: [],
      lostShells: [],
      lostSubagents: ["ses_interrupted_on_restart"],
      unmentionedLiveProcesses: [],
      unmentionedLiveShells: [],
      unmentionedLiveSubagents: [],
    })
    expect(notice!.text).toContain("Interrupted background subagent runs")
    expect(notice!.text).toContain("ses_interrupted_on_restart")
  })
})
