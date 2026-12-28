import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { $ } from "bun"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionRewind } from "../src/session/rewind"
import { RewindPreviewStaleError } from "../src/session/fork-errors"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { Snapshot } from "../src/snapshot"
import { Identifier } from "../src/id/id"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { ConfigCandidateValidationError } from "../src/config/candidate-error"
import { NotFoundError } from "../src/storage/db"
import { validateExecutionSubmissionPreflight } from "../src/cli/execution/run"
import type { Target } from "../src/cli/execution/target"

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

async function createMessagePair(sessionID: string, text: string, options?: { completed?: boolean }) {
  const userID = Identifier.ascending("message")
  const userMsg: Message.User = {
    id: userID,
    sessionID,
    role: "user",
    author: "user",
    time: { created: Date.now() },
    agent: "coding",
    model: { providerID: "test", modelID: "test-model" },
  }
  await Session.updateMessage(userMsg)
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: userID,
    type: "text",
    text,
  })
  const assistantID = Identifier.ascending("message")
  const now = Date.now()
  const assistantMsg: Message.Assistant = {
    id: assistantID,
    sessionID,
    role: "assistant",
    author: "coding",
    parentID: userID,
    time: options?.completed === false ? { created: now } : { created: now, completed: now },
    modelID: "test-model",
    providerID: "test",
    agent: "coding",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
  }
  await Session.updateMessage(assistantMsg)
  return { userID, assistantID, assistantMsg }
}

describe("Round 16 Wave 150 — Astra Slices BM/BN remediation contracts", () => {
  test("BM-01 (BI-02): rewind previewToken binds disk-filtered pending files and rejects newly re-eligible unlisted path with 409", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const basePath = path.join(tmp.path, "base.txt")
        const createdPath = path.join(tmp.path, "previewed.txt")
        await fs.writeFile(basePath, "B\n")
        await $`git add base.txt && git commit -qm base`.cwd(tmp.path).quiet()

        const session = await Session.create({ kind: "assistant", title: "BM-01 rewind preview" })
        const baseline = await createMessagePair(session.id, "baseline")
        const editTurn = await createMessagePair(session.id, "edit and create")

        const baseBefore = await fs.readFile(basePath)
        await fs.writeFile(basePath, "C\n")
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: editTurn.assistantID,
          tool: "edit",
          files: [{ filePath: basePath, existedBefore: true, beforeBytes: baseBefore, afterBytes: Buffer.from("C\n") }],
        })
        const createdBytes = Buffer.from("original bytes\n")
        await fs.writeFile(createdPath, createdBytes)
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: editTurn.assistantID,
          tool: "write",
          files: [{ filePath: createdPath, existedBefore: false, afterBytes: createdBytes }],
        })

        // Remove created file before preview -> preview omits previewed.txt
        await fs.unlink(createdPath)
        const narrowPreview = await SessionRewind.preview(session.id, baseline.assistantID)
        expect(narrowPreview.affectedFiles).toEqual(["base.txt"])

        // Restore exact bytes before applying -> full preview must include previewed.txt and rotate previewToken
        await fs.writeFile(createdPath, createdBytes)
        const widePreview = await SessionRewind.preview(session.id, baseline.assistantID)
        expect(widePreview.affectedFiles).toEqual(["base.txt", "previewed.txt"])

        // Applying with the narrow preview token must fail with RewindPreviewStaleError before deleting previewed.txt
        const stale: unknown = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: baseline.assistantID,
          applyFiles: true,
          forkConversation: true,
          expectedPreviewToken: narrowPreview.previewToken,
        }).catch((error: unknown) => error)
        expect(stale).toBeInstanceOf(RewindPreviewStaleError)
        if (!RewindPreviewStaleError.isInstance(stale)) throw stale
        expect(stale.data).toMatchObject({ sessionID: session.id, targetMessageID: baseline.assistantID })

        expect(await fs.readFile(createdPath, "utf8")).toBe("original bytes\n")
        expect(await fs.readFile(basePath, "utf8")).toBe("C\n")

        // Applying with the fresh wide preview token succeeds and reverts both files cleanly
        const applied = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: baseline.assistantID,
          applyFiles: true,
          forkConversation: false,
          expectedPreviewToken: widePreview.previewToken,
        })
        expect(applied.filesReverted).toBe(true)
        expect(applied.completeness).toBe("complete")
        expect(await fs.readFile(basePath, "utf8")).toBe("B\n")
        await expect(fs.stat(createdPath)).rejects.toMatchObject({ code: "ENOENT" })
      },
    })
  }, 30_000)

  test("BM-02 (BI-03 Git path): second Git snapshot rewind succeeds when both edits start from identical Git tree hash", async () => {
    await using tmp = await tmpdir({ git: true, config: { snapshot: true } })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const filePath = path.join(tmp.path, "gsame.txt")
        await fs.writeFile(filePath, "B\n")
        await $`git add gsame.txt && git commit -qm seed`.cwd(tmp.path).quiet()

        const session = await Session.create({ kind: "assistant", title: "BM-02 git same tree" })
        const baseline = await createMessagePair(session.id, "baseline")

        // Turn 1: B -> C tracked via Git snapshot patch part #1
        const turn1 = await createMessagePair(session.id, "edit 1", { completed: false })
        const hashBefore1 = await Snapshot.track()
        expect(hashBefore1).toBeTruthy()
        await fs.writeFile(filePath, "C\n")
        const hashAfter1 = await Snapshot.track()
        expect(hashAfter1).toBeTruthy()
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: turn1.assistantID,
          type: "step-finish",
          reason: "stop",
          snapshot: hashAfter1!,
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: turn1.assistantID,
          type: "patch",
          hash: hashBefore1!,
          files: ["gsame.txt"],
        })
        await Session.updateMessage({ ...turn1.assistantMsg, time: { ...turn1.assistantMsg.time, completed: Date.now() } })

        // First rewind: C -> B
        const prev1 = await SessionRewind.preview(session.id, baseline.assistantID)
        const res1 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: baseline.assistantID,
          applyFiles: true,
          forkConversation: false,
          expectedPreviewToken: prev1.previewToken,
        })
        expect(res1.filesReverted).toBe(true)
        expect(res1.completeness).toBe("complete")
        expect(await fs.readFile(filePath, "utf8")).toBe("B\n")

        // Turn 2: B -> D starting from the EXACT SAME Git tree hash
        const turn2 = await createMessagePair(session.id, "edit 2", { completed: false })
        const hashBefore2 = await Snapshot.track()
        expect(hashBefore2).toBe(hashBefore1)
        await fs.writeFile(filePath, "D\n")
        const hashAfter2 = await Snapshot.track()
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: turn2.assistantID,
          type: "step-finish",
          reason: "stop",
          snapshot: hashAfter2!,
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: turn2.assistantID,
          type: "patch",
          hash: hashBefore2!,
          files: ["gsame.txt"],
        })
        await Session.updateMessage({ ...turn2.assistantMsg, time: { ...turn2.assistantMsg.time, completed: Date.now() } })

        // Second rewind to same target must restore D -> B with complete coverage and zero skipped files
        const prev2 = await SessionRewind.preview(session.id, baseline.assistantID)
        expect(prev2.affectedFiles).toEqual(["gsame.txt"])
        const res2 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: baseline.assistantID,
          applyFiles: true,
          forkConversation: false,
          expectedPreviewToken: prev2.previewToken,
        })
        expect(res2).toMatchObject({
          filesReverted: true,
          completeness: "complete",
          affectedFiles: ["gsame.txt"],
        })
        expect(await fs.readFile(filePath, "utf8")).toBe("B\n")
      },
    })
  }, 30_000)

  test("BM-03: completeInterruptedAssistant closes open persisted text and reasoning parts atomically", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BM-03 recovery parts" })
        const userID = Identifier.ascending("message")
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: "test", modelID: "test-model" },
        })
        const assistantID = Identifier.ascending("message")
        const startedAt = Date.now() - 5_000
        await Session.updateMessage({
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: userID,
          time: { created: startedAt },
          modelID: "test-model",
          providerID: "test",
          agent: "coding",
          path: { cwd: Instance.directory, root: Instance.worktree },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        const reasoningID = Identifier.ascending("part")
        await Session.updatePart({
          id: reasoningID,
          sessionID: session.id,
          messageID: assistantID,
          type: "reasoning",
          text: "partial reasoning",
          time: { start: startedAt + 10 },
        })
        const textID = Identifier.ascending("part")
        await Session.updatePart({
          id: textID,
          sessionID: session.id,
          messageID: assistantID,
          type: "text",
          text: "partial response",
          time: { start: startedAt + 20 },
        })
        const alreadyClosedID = Identifier.ascending("part")
        await Session.updatePart({
          id: alreadyClosedID,
          sessionID: session.id,
          messageID: assistantID,
          type: "text",
          text: "earlier closed segment",
          time: { start: startedAt + 5, end: startedAt + 8 },
        })

        const completedAt = startedAt + 5_000
        const interruption = new Error("process died")
        interruption.name = "ProcessExecutionInterruptedError"
        const settled = Session.completeInterruptedAssistant(
          { sessionID: session.id, messageID: assistantID },
          { completedAt, interruption },
        )
        expect(settled.status).toBe("completed")
        expect(settled.info.time.completed).toBe(completedAt)

        const stored = await MessageStore.get({ sessionID: session.id, messageID: assistantID })
        const reasoningPart = stored.parts.find((p) => p.id === reasoningID)
        const textPart = stored.parts.find((p) => p.id === textID)
        const closedPart = stored.parts.find((p) => p.id === alreadyClosedID)
        expect(reasoningPart?.type === "reasoning" && reasoningPart.time.end).toBe(completedAt)
        expect(textPart?.type === "text" && textPart.time?.end).toBe(completedAt)
        expect(closedPart?.type === "text" && closedPart.time?.end).toBe(startedAt + 8)
      },
    })
  }, 30_000)

  test("BN-01 (BJ-03): preflight rejects unknown command and unavailable variant before session creation or worktree provisioning", async () => {
    const sdk = {
      command: {
        list: async () => ({
          data: [{ name: "review-brief", description: "Review", hints: [] }],
          error: undefined,
        }),
      },
      provider: {
        list: async () => ({
          data: {
            connected: ["verify"],
            default: { verify: "local-bn" },
            all: [
              {
                id: "verify",
                models: {
                  "local-bn": {
                    capabilities: { reasoning: true },
                    variants: { high: { reasoningEffort: "high" } },
                  },
                },
              },
            ],
          },
          error: undefined,
        }),
      },
      config: {
        get: async () => ({
          data: { model: "verify/local-bn", default_agent: "coding" },
          error: undefined,
        }),
      },
    } as unknown as Target["sdk"]
    const target = { directory: process.cwd(), sdk, at: () => target } as unknown as Target

    await expect(
      validateExecutionSubmissionPreflight(target, { command: "bn-nonexistent", agent: "chat" }),
    ).rejects.toThrow(NotFoundError)

    await expect(
      validateExecutionSubmissionPreflight(target, { variant: "ghost", agent: "chat" }),
    ).rejects.toThrow(ConfigCandidateValidationError)

    await expect(
      validateExecutionSubmissionPreflight(target, { command: "review-brief", variant: "high", agent: "chat" }),
    ).resolves.toBeUndefined()
  })
})
