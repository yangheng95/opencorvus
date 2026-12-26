import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import fs from "node:fs/promises"
import path from "node:path"
import { ArtifactSpace } from "@/artifact-space"
import { interactiveSpaceEntryID } from "@/artifact-space/classify"
import { classifyPermissionReplyOutcome, formatPermissionScopeDetails } from "@/cli/cmd/permission"
import { ensureGitProjectMetadata } from "@/engine/git-project-metadata"
import { Identifier } from "@/id/id"
import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Project } from "@/project/project"
import { Provider } from "@/provider/provider"
import { serverErrorResponse } from "@/server/error-handler"
import { SessionRoutes } from "@/server/routes/session"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { isCompactionNotSmallerError, summaryControlFailure } from "@/session/loop-compaction-control"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { TodoStore } from "@/session/todo-store"
import { Worktree } from "@/worktree"
import { canonicalWorktreeName } from "@/worktree/names"
import { runFixtureGit as git } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { withPreparedProcessorStep } from "./fixture/prepared-stream"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function inGitProject(run: (root: string, projectID: string) => Promise<void>) {
  await using project = await memoryProject()
  const root = project.path
  await ensureGitProjectMetadata(root)
  await fs.writeFile(path.join(root, "baseline.txt"), "baseline\n")
  await git(root, ["add", "baseline.txt"])
  await git(root, ["commit", "-m", "Slices Q-R baseline"])
  await Instance.provide({ directory: root, fn: () => run(root, Instance.project.id) })
}

describe("Slices Q-R backend & CLI remediation contracts", () => {
  test("Q-01: overlapping manual compaction settles a completed reply once without executing a second coding turn", () =>
    inGitProject(async (root) => {
      const session = await Session.create({ kind: "assistant", title: "Q-01 busy compaction" })
      const model = { providerID: "deepseek", modelID: "deepseek-flash" }
      const fakeModel: Provider.Model = {
        id: model.modelID,
        providerID: model.providerID,
        api: { id: model.modelID, url: "http://127.0.0.1:1/v1", protocol: "openai-chat" },
        name: "DeepSeek Flash",
        capabilities: {
          temperature: true,
          reasoning: false,
          attachment: false,
          toolcall: true,
          input: { text: true, audio: false, image: false, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: false,
        },
        cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
        limit: { context: 128_000, input: 100_000, output: 8_192 },
        status: "active",
        options: {},
        headers: {},
        release_date: "2026-01-01",
      }
      for (let i = 0; i < 4; i += 1) {
        const priorUser = Identifier.ascending("message")
        await SessionPrompt.prompt({
          sessionID: session.id,
          messageID: priorUser,
          model,
          agent: "coding",
          author: "user",
          noReply: true,
          parts: [{ type: "text", text: `Seed prior turn ${i + 1} with sufficient context for summary reduction.` }],
        })
        const created = Date.now()
        const priorReply = await Session.beginAssistantReply({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          parentID: priorUser,
          acceptedInputMessageIDs: [priorUser],
          modelID: model.modelID,
          providerID: model.providerID,
          path: { cwd: root, root },
          cost: 0,
          tokens: { total: 40, input: 20, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: priorReply.id,
          type: "text",
          text: `Detailed reconciled report ${i + 1} `.repeat(12),
        })
        if (priorReply.role !== "assistant") throw new Error("Expected assistant reply")
        await Session.updateMessage({ ...priorReply, finish: "stop", time: { created, completed: Date.now() } })
      }

      const inputMessageID = Identifier.ascending("message")
      const firstStarted = Promise.withResolvers<void>()
      const releaseFirst = Promise.withResolvers<void>()
      let physicalTurns = 0
      let firstAssistantID = ""
      const createProcessor = SessionProcessor.create
      const provider = spyOn(Provider, "getModel").mockResolvedValue(fakeModel)
      const processor = spyOn(SessionProcessor, "create").mockImplementation((input) => {
        const assistant = input.assistantMessage
        return {
          ...createProcessor(input),
          process: withPreparedProcessorStep(async () => {
            physicalTurns += 1
            if (physicalTurns === 1) {
              firstAssistantID = assistant.id
              firstStarted.resolve()
              await releaseFirst.promise
            }
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: assistant.sessionID,
              messageID: assistant.id,
              type: "text",
              text: physicalTurns === 1 ? "First and only coding answer." : "Compact summary.",
            })
            assistant.finish = "stop"
            await input.beforeAssistantCompletion?.(assistant, false)
            assistant.time.completed = Date.now()
            if (assistant.summary && input.compactionCheckpoint) {
              await Session.publishCompactionCheckpoint({
                info: assistant,
                part: { ...input.compactionCheckpoint, id: Identifier.ascending("part") },
              })
              return "stop"
            }
            await Session.updateMessage(assistant)
            // Mirror real SessionProcessor.process (processor.ts:817): ordinary
            // completed assistant steps return "continue" so beforeStep settles them.
            return "continue"
          }),
        }
      })

      try {
        const app = new Hono().route("/session", SessionRoutes())
        let routeError: unknown
        app.onError((error, context) => {
          routeError = error
          return serverErrorResponse(error, context)
        })
        const directResponse = app.fetch(
          new Request(`http://opencorvus.test/session/${session.id}/message`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              messageID: inputMessageID,
              model,
              agent: "coding",
              parts: [{ type: "text", text: "Write the alphabet list once." }],
            }),
          }),
        )
        let firstTurnStarted = false
        firstStarted.promise.then(() => {
          firstTurnStarted = true
        })
        await Promise.race([
          firstStarted.promise,
          directResponse.then(async (res) => {
            if (firstTurnStarted) return
            if (routeError) throw routeError
            throw new Error(`directResponse settled before firstStarted: HTTP ${res.status} ${await res.text()}`)
          }),
        ])
        const summaryResponse = app.fetch(
          new Request(`http://opencorvus.test/session/${session.id}/summarize`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(model),
          }),
        )
        const deadline = Date.now() + 10_000
        while (!SessionControl.pending(session.id).some((control) => control.kind === "manual_summarize")) {
          if (Date.now() >= deadline) throw new Error("Manual summarize control was not created")
          await Bun.sleep(10)
        }
        releaseFirst.resolve()
        const [direct, summary] = await Promise.all([directResponse, summaryResponse])
        if (routeError) throw routeError
        const directBody = (await direct.json()) as { info: { id: string; parentID?: string; author?: string } }
        expect(direct.status).toBe(200)
        expect(summary.status).toBe(200)
        expect(await summary.json()).toBe(true)
        expect(directBody.info.id).toBe(firstAssistantID)
        expect(directBody.info.parentID).toBe(inputMessageID)
        expect(physicalTurns).toBe(2)

        const allMessages = await Session.messages({ sessionID: session.id })
        const codingRepliesForInput = allMessages.filter(
          (m) => m.info.role === "assistant" && m.info.parentID === inputMessageID && !m.info.summary,
        )
        expect(codingRepliesForInput).toHaveLength(1)
      } finally {
        releaseFirst.resolve()
        processor.mockRestore()
        provider.mockRestore()
      }
    }), 60_000)

  test("Q-02: canonicalWorktreeName preserves ASCII slugs, distinguishes Unicode names, and rejects empty/symbol-only names", () => {
    expect(canonicalWorktreeName("qmerge")).toBe("qmerge")
    expect(canonicalWorktreeName("q-restore")).toBe("q-restore")

    const gardenMerge = canonicalWorktreeName("花园 qmerge")
    const docsMerge = canonicalWorktreeName("文档 qmerge")
    expect(gardenMerge).toStartWith("qmerge-")
    expect(docsMerge).toStartWith("qmerge-")
    expect(new Set(["qmerge", gardenMerge, docsMerge]).size).toBe(3)
    expect(canonicalWorktreeName(gardenMerge)).toBe(gardenMerge)

    const gardenOnly = canonicalWorktreeName("花园")
    const docsOnly = canonicalWorktreeName("文档")
    expect(gardenOnly).toStartWith("wt-")
    expect(docsOnly).toStartWith("wt-")
    expect(gardenOnly).not.toBe(docsOnly)
    expect(canonicalWorktreeName("花园")).toBe(gardenOnly)

    const symbolRich = canonicalWorktreeName("花 园 #9+%")
    expect(symbolRich).toStartWith("9-")
    expect(symbolRich).not.toBe("9")

    expect(canonicalWorktreeName("   ")).toBe("")
    expect(canonicalWorktreeName("---###")).toBe("")
  })

  test("Q-02: Worktree.create keeps Unicode names distinct, reuses identical Unicode names deterministically, and rejects blank names", () =>
    inGitProject(async () => {
      const plain = await Worktree.create({ name: "qmerge" })
      const garden = await Worktree.create({ name: "花园 qmerge", reuseIfValid: true })
      const docs = await Worktree.create({ name: "文档 qmerge", reuseIfValid: true })
      expect(new Set([plain.directory, garden.directory, docs.directory]).size).toBe(3)
      expect(new Set([plain.branch, garden.branch, docs.branch]).size).toBe(3)

      const firstCjk = await Worktree.create({ name: "花园", reuseIfValid: true })
      const reusedCjk = await Worktree.create({ name: "花园", reuseIfValid: true })
      expect(reusedCjk.directory).toBe(firstCjk.directory)
      expect(reusedCjk.branch).toBe(firstCjk.branch)
      expect(reusedCjk.occurrenceID).toBe(firstCjk.occurrenceID)

      await expect(Worktree.create({ name: "   " })).rejects.toMatchObject({
        name: "WorktreeCreateFailedError",
      })
      await expect(Worktree.planNamed("花园")).resolves.toMatchObject({
        info: {
          name: firstCjk.name,
          branch: firstCjk.branch,
          directory: firstCjk.directory,
        },
      })
    }), 90_000)

  test("Q-03: fresh session snapshot import materializes persisted todos while duplicate import keeps local revision", () =>
    inGitProject(async (root, projectID) => {
      const source = await Session.create({ title: "Todo Source", kind: "assistant" })
      const userID = Identifier.ascending("message")
      const assistantID = Identifier.ascending("message")
      const now = Date.now()
      await Session.updateMessage({
        id: userID,
        sessionID: source.id,
        role: "user",
        author: "user",
        time: { created: now },
        agent: "coding",
        model: { providerID: "deepseek", modelID: "deepseek-flash" },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: source.id,
        messageID: userID,
        type: "text",
        text: "Track release checklist",
      })
      await Session.updateMessage({
        id: assistantID,
        sessionID: source.id,
        role: "assistant",
        author: "agent",
        parentID: userID,
        providerID: "deepseek",
        modelID: "deepseek-flash",
        mode: "coding",
        agent: "coding",
        path: { cwd: root, root },
        cost: 0,
        tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: now + 1 },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: source.id,
        messageID: assistantID,
        type: "tool",
        callID: "call_todo_1",
        tool: "todo",
        state: {
          status: "completed",
          input: {},
          output: "Updated todos",
          title: "Todo",
          metadata: {
            todos: [
              { content: "Draft release notes", status: "completed", priority: "high" },
              { content: "Verify worktree reclaim", status: "in_progress", priority: "medium" },
            ],
          },
          time: { start: now + 1, end: now + 2 },
        },
      })
      await Session.updateMessage({
        id: assistantID,
        sessionID: source.id,
        role: "assistant",
        author: "agent",
        parentID: userID,
        providerID: "deepseek",
        modelID: "deepseek-flash",
        mode: "coding",
        agent: "coding",
        path: { cwd: root, root },
        cost: 0,
        tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
        time: { created: now + 1, completed: now + 2 },
      })
      const sourceMessages = await Session.messages({ sessionID: source.id })

      const freshSessionID = Identifier.descending("session")
      const freshUserID = Identifier.ascending("message")
      const freshAssistantID = Identifier.ascending("message")
      const remappedMessages = sourceMessages.map((msg) => {
        const nextMsgID = msg.info.id === userID ? freshUserID : freshAssistantID
        const { orderKey: _msgOrderKey, ...restInfo } = msg.info
        return {
          info:
            restInfo.role === "user"
              ? { ...restInfo, id: nextMsgID, sessionID: freshSessionID }
              : { ...restInfo, id: nextMsgID, sessionID: freshSessionID, parentID: freshUserID },
          parts: msg.parts.map((part) => {
            const { orderKey: _partOrderKey, ...restPart } = part
            return {
              ...restPart,
              id: Identifier.ascending("part"),
              sessionID: freshSessionID,
              messageID: nextMsgID,
            }
          }),
        }
      })

      await Session.importSnapshot({
        schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
        info: {
          ...source,
          id: freshSessionID,
          projectID,
          title: "Fresh Imported Session",
        },
        messages: remappedMessages,
      })

      expect(TodoStore.get(freshSessionID)).toEqual([
        { content: "Draft release notes", status: "completed", priority: "high" },
        { content: "Verify worktree reclaim", status: "in_progress", priority: "medium" },
      ])

      await TodoStore.update({
        sessionID: freshSessionID,
        todos: [{ content: "Local authoritative item", status: "pending", priority: "low" }],
      })

      await Session.importSnapshot({
        schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
        info: {
          ...source,
          id: freshSessionID,
          projectID,
          title: "Fresh Imported Session",
        },
        messages: remappedMessages,
      })

      expect(TodoStore.get(freshSessionID)).toEqual([
        { content: "Local authoritative item", status: "pending", priority: "low" },
      ])
    }), 60_000)

  test("Q-04 & Q-05: permission CLI classifies cancelled/stale/conflict outcomes with exitCode 1 and formats target + grant scope", () => {
    const req = { id: "per_1", toolName: "write" }
    expect(
      classifyPermissionReplyOutcome("allow_once", {
        decision: "allow_once",
        outcomeStatus: "resolved",
        request: req,
      }),
    ).toMatchObject({ status: "committed", exitCode: 0 })

    const cancelled = classifyPermissionReplyOutcome("deny", {
      decision: "deny",
      outcomeStatus: "cancelled",
      outcomeReason: "process shutdown",
      request: req,
    })
    expect(cancelled).toMatchObject({ status: "cancelled", exitCode: 1 })
    expect(cancelled.summary).toContain("process shutdown")

    const conflict = classifyPermissionReplyOutcome("deny", {
      decision: "allow_project",
      outcomeStatus: "resolved",
      request: req,
    })
    expect(conflict).toMatchObject({ status: "conflict", exitCode: 1 })
    expect(conflict.summary).toContain("per_1")

    const formatted = formatPermissionScopeDetails(
      {
        resource: {
          scope_type: "filesystem",
          paths: ["D:/repo/bOnce.txt"],
        },
        grant_scope: {
          kind: "filesystem_workspace",
          operation: "write",
          workspace_root: "D:/repo",
        },
      },
      "project",
    )
    expect(formatted.target).toBe("D:/repo/bOnce.txt")
    expect(formatted.continuingScope).toContain("write")
    expect(formatted.continuingScope).toContain("D:/repo")

    const shellFormatted = formatPermissionScopeDetails({
      resource: {
        scope_type: "shell",
        working_directory: "D:/repo",
        commands: [{ executable: "git", subcommand: ["status"] }],
      },
      grant_scope: {
        kind: "shell_prefix",
        working_directory: "D:/repo",
        prefixes: ["git status"],
      },
    })
    expect(shellFormatted.target).toBe("git status @ D:/repo")
    expect(shellFormatted.continuingScope).toContain("git status")
  })

  test("Q-06: missing managed checkout stays visible for explicit DELETE and explicit recreate with verified ownership", () =>
    inGitProject(async (_root, projectID) => {
      const gone = await Worktree.create({ name: "qgone-delete" })
      expect(Project.get(projectID)?.sandboxes).toContain(gone.directory)
      await fs.rm(gone.directory, { recursive: true, force: true })

      const listed = await Worktree.listProjectWorktrees()
      const missingEntry = listed.find((row) => Project.samePath(row.directory, gone.directory))
      expect(missingEntry).toMatchObject({
        name: "qgone-delete",
        branch: gone.branch,
        occurrenceID: gone.occurrenceID,
        status: "managed",
        removable: true,
      })

      const removed = await Worktree.removeProjectWorktree({
        directory: gone.directory,
        occurrenceID: gone.occurrenceID,
      })
      expect(removed.receipt).toEqual({ ok: true, status: "removed" })
      expect(Project.get(projectID)?.sandboxes).not.toContain(gone.directory)
      expect((await Worktree.listProjectWorktrees()).some((row) => Project.samePath(row.directory, gone.directory))).toBe(false)

      const recreateTarget = await Worktree.create({ name: "qgone-recreate" })
      await fs.rm(recreateTarget.directory, { recursive: true, force: true })
      const rebuilt = await Worktree.create({ name: "qgone-recreate", reuseIfValid: true })
      expect(rebuilt.directory).toBe(recreateTarget.directory)
      expect(rebuilt.branch).toBe(recreateTarget.branch)
      expect(rebuilt.occurrenceID).not.toBe(recreateTarget.occurrenceID)
      expect(Project.get(projectID)?.sandboxes).toContain(rebuilt.directory)
    }), 90_000)

  test("Q-07: isCompactionNotSmallerError recognizes direct and control-wrapped not_smaller errors while preserving incomplete errors", () =>
    inGitProject(async () => {
      const session = await Session.create({ title: "Compaction Classify", kind: "assistant" })
      const notSmaller = new Message.CompactionSummaryInvalidError({
        sessionID: session.id,
        assistantMessageID: Identifier.ascending("message"),
        reason: "not_smaller",
        sourceTokens: 16,
        summaryTokens: 286,
        message: "Compaction summary did not reduce the replaced history (286 >= 16 estimated tokens).",
      })
      const incomplete = new Message.CompactionSummaryInvalidError({
        sessionID: session.id,
        assistantMessageID: Identifier.ascending("message"),
        reason: "incomplete",
        finish: "length",
        message: "Compaction summary ended with length.",
      })

      expect(isCompactionNotSmallerError(notSmaller)).toBe(true)
      expect(isCompactionNotSmallerError(new Error("wrapped", { cause: notSmaller }))).toBe(true)
      expect(isCompactionNotSmallerError(incomplete)).toBe(false)

      const control = SessionControl.create({
        sessionID: session.id,
        kind: "manual_summarize",
        payload: { source_user_message_id: Identifier.ascending("message") },
      })
      const failed = SessionControl.fail({
        id: control.id,
        sessionID: session.id,
        error: "CompactionSummaryInvalidError: not smaller",
        payload: {
          error_name: "CompactionSummaryInvalidError",
          error_reason: "not_smaller",
        },
      })!
      expect(isCompactionNotSmallerError(summaryControlFailure(failed))).toBe(true)
    }), 60_000)

  test("Q-08: GET /space/artifacts/:entryID enforces explicit directory/projectID scope and allows global reads when omitted", async () => {
    await using projA = await memoryProject()
    await using projB = await memoryProject()
    await ensureGitProjectMetadata(projA.path)
    await ensureGitProjectMetadata(projB.path)

    let entryID = ""
    let projBID = ""
    await Instance.provide({
      directory: projB.path,
      fn: async () => {
        projBID = Instance.project.id
        const session = await Session.create({ title: "Proj B Art Session", kind: "assistant" })
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "coding",
          model: { providerID: "deepseek", modelID: "deepseek-flash" },
        })
        await Session.updateMessage({
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "agent",
          parentID: userID,
          providerID: "deepseek",
          modelID: "deepseek-flash",
          mode: "coding",
          agent: "coding",
          path: { cwd: projB.path, root: projB.path },
          cost: 0,
          tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
          time: { created: now + 1, completed: now + 2 },
        })
        const published = await publishInteractiveArtifact({
          sessionID: session.id,
          messageID: assistantID,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: "Project B Confidential Brief",
            markdown: "# Brief\n\nOak 8 Pine 4",
          },
        })
        entryID = interactiveSpaceEntryID(session.id, published.id)
      },
    })

    // Global lookup without selector returns the item
    const globalRes = await runOutsideInstanceContext(() =>
      Server.App().request(`/space/artifacts/${encodeURIComponent(entryID)}`),
    )
    expect(globalRes.status).toBe(200)
    expect((await globalRes.json()).id).toBe(entryID)

    // Matching directory selector returns the item
    const matchRes = await runOutsideInstanceContext(() =>
      Server.App().request(
        `/space/artifacts/${encodeURIComponent(entryID)}?directory=${encodeURIComponent(projB.path)}`,
      ),
    )
    expect(matchRes.status).toBe(200)
    expect((await matchRes.json()).projectID).toBe(projBID)

    // Explicit non-matching project A selector returns 404 (matching list & pin)
    await Instance.provide({ directory: projA.path, fn: async () => undefined })
    const crossRes = await runOutsideInstanceContext(() =>
      Server.App().request(
        `/space/artifacts/${encodeURIComponent(entryID)}?directory=${encodeURIComponent(projA.path)}`,
      ),
    )
    expect(crossRes.status).toBe(404)

    // Direct API enforces the same scope
    expect(ArtifactSpace.get(entryID, { directory: projB.path }).id).toBe(entryID)
    expect(() => ArtifactSpace.get(entryID, { directory: projA.path })).toThrow()
  }, 60_000)
})
