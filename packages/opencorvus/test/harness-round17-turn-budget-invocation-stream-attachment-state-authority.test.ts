import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { RequestBudget } from "../src/session/request-budget"
import { SessionPromptState } from "../src/session/prompt/state"
import {
  compileStructuredOutputPayloadValidator,
  estimateTurnRequestBudget,
  summarizeModelMessagePayloads,
} from "../src/runtime/turn-budget"
import { maintenanceSummaryFailureMessage } from "../src/runtime/agent-loop"
import { isSpeculativeStreamReadOnlyBuiltin } from "../src/permission/invocation"
import { PermissionAuthority } from "../src/permission/authority"
import { PermissionPolicyTable } from "../src/permission/permission.sql"
import { Database, eq } from "../src/storage/db"
import { AttachmentStore } from "../src/storage/attachment-store"
import {
  abortableIterable,
  transportErrorFacts,
  withStreamActivity,
} from "../src/util/stream-activity"

describe("Harness Round 17: TurnBudget Bounded Isolated Ajv, Invocation Path/List Parity, Single-Listener Abortable Stream, Attachment Namespace Cache, Safe AgentLoop Error, SessionPromptState Reverse Index & Idle Wake, PermissionAuthority Policy Memoization", () => {
  test("R17-1: compileStructuredOutputPayloadValidator isolates shared $id schemas in bounded LRU cache and budget helpers match RequestBudget", () => {
    const sharedId = "https://opencorvus.example/schemas/round17-shared-id"
    const schemaA = {
      $id: sharedId,
      type: "object",
      properties: { alpha: { type: "string" } },
      required: ["alpha"],
      additionalProperties: false,
    }
    const schemaB = {
      $id: sharedId,
      type: "object",
      properties: { beta: { type: "number" } },
      required: ["beta"],
      additionalProperties: false,
    }
    const schemaAReordered = {
      additionalProperties: false,
      required: ["alpha"],
      properties: { alpha: { type: "string" } },
      type: "object",
      $id: sharedId,
    }

    const validateA1 = compileStructuredOutputPayloadValidator(schemaA)
    const validateB = compileStructuredOutputPayloadValidator(schemaB)
    const validateA2 = compileStructuredOutputPayloadValidator(schemaAReordered)

    expect(validateA2).toBe(validateA1)
    expect(validateA1({ alpha: "ok" })).toEqual({ success: true })
    expect(validateA1({ beta: 1 }).success).toBe(false)
    expect(validateB({ beta: 42 })).toEqual({ success: true })
    expect(validateB({ alpha: "wrong" }).success).toBe(false)

    // Circular and BigInt payloads in message diagnostic summary stay safe and accurate.
    const cyclic: Record<string, unknown> = { type: "tool-result", toolName: "probe", big: 9007199254740993n }
    cyclic.self = cyclic
    const summary = summarizeModelMessagePayloads([{ role: "tool", content: [cyclic as never] }])
    expect(summary).toHaveLength(1)
    expect(summary[0]!.chars).toBe(RequestBudget.estimateJsonValueChars(cyclic))
    expect(summary[0]!.chars).toBeGreaterThan(0)

    const system = ["System header block", "中文提示词段落，用于验证单源估算一致性"]
    const expectedSystem = RequestBudget.estimateSystemPayload(system)
    const budget = estimateTurnRequestBudget({
      system,
      modelMessages: [{ role: "user", content: "hello" }],
      tools: {},
      maxOutputTokens: 1024,
    })
    expect(budget.systemChars).toBe(expectedSystem.chars)
    expect(budget.systemTokensEst).toBe(expectedSystem.tokensEst)
  })

  test("R17-2: isSpeculativeStreamReadOnlyBuiltin allows workspace list & Windows POSIX paths and rejects canonical attachment: URIs", async () => {
    const tempBase = await fs.mkdtemp(path.join(os.tmpdir(), "r17-invocation-"))
    const workspaceRoot = path.join(tempBase, "workspace")
    const outsideRoot = path.join(tempBase, "outside")
    await fs.mkdir(path.join(workspaceRoot, "src"), { recursive: true })
    await fs.mkdir(outsideRoot, { recursive: true })
    const insideFile = path.join(workspaceRoot, "src", "main.ts")
    await fs.writeFile(insideFile, "export const ok = true\n", "utf8")

    try {
      expect(isSpeculativeStreamReadOnlyBuiltin("list", {}, workspaceRoot)).toBe(true)
      expect(isSpeculativeStreamReadOnlyBuiltin("list", { path: "src" }, workspaceRoot)).toBe(true)
      expect(isSpeculativeStreamReadOnlyBuiltin("list", { path: outsideRoot }, workspaceRoot)).toBe(false)
      expect(
        isSpeculativeStreamReadOnlyBuiltin(
          "read",
          { filePath: "attachment:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.png" },
          workspaceRoot,
        ),
      ).toBe(false)

      if (process.platform === "win32") {
        const driveMatch = /^([A-Za-z]):[\\/](.*)$/.exec(insideFile)
        expect(driveMatch).not.toBeNull()
        const gitBashPath = `/${driveMatch![1]!.toLowerCase()}/${driveMatch![2]!.replaceAll("\\", "/")}`
        expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: gitBashPath }, workspaceRoot)).toBe(true)
      }
    } finally {
      await fs.rm(tempBase, { recursive: true, force: true })
    }
  })

  test("R17-3: abortableIterable attaches a single abort listener across all chunks, transportErrorFacts classifies codes, and pause monitor tracks max hold", async () => {
    const controller = new AbortController()
    let addCount = 0
    let removeCount = 0
    const origAdd = controller.signal.addEventListener.bind(controller.signal)
    const origRemove = controller.signal.removeEventListener.bind(controller.signal)
    controller.signal.addEventListener = ((...args: Parameters<AbortSignal["addEventListener"]>) => {
      if (args[0] === "abort") addCount += 1
      return origAdd(...args)
    }) as AbortSignal["addEventListener"]
    controller.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
      if (args[0] === "abort") removeCount += 1
      return origRemove(...args)
    }) as AbortSignal["removeEventListener"]

    async function* generateChunks(total: number) {
      for (let i = 0; i < total; i += 1) {
        yield i
      }
    }

    const received: number[] = []
    for await (const chunk of abortableIterable(generateChunks(150), controller.signal)) {
      received.push(chunk)
    }
    expect(received.length).toBe(150)
    expect(addCount).toBe(1)
    expect(removeCount).toBe(1)

    // Mid-stream abort propagates exact reason promptly.
    const abortReason = new Error("r17-stream-cancelled")
    const midController = new AbortController()
    async function* stalledStream() {
      yield "first"
      await new Promise(() => {})
    }
    const consumed: string[] = []
    let caught: unknown
    try {
      for await (const item of abortableIterable(stalledStream(), midController.signal)) {
        consumed.push(item)
        setTimeout(() => midController.abort(abortReason), 10)
      }
    } catch (error) {
      caught = error
    }
    expect(consumed).toEqual(["first"])
    expect(caught).toBe(abortReason)

    const knownErr = Object.assign(new TypeError("socket closed"), { code: "UND_ERR_HEADERS_TIMEOUT" })
    expect(transportErrorFacts(knownErr)).toEqual({ type: "TypeError", code: "UND_ERR_HEADERS_TIMEOUT" })
    const unknownErr = Object.assign(new Error("other"), { code: "E_CUSTOM_OTHER" })
    expect(transportErrorFacts(unknownErr)).toEqual({ type: "Error" })

    const monitor = withStreamActivity({
      idleMs: 2_000,
      maxPauseMs: 50,
    })
    monitor.pause()
    const hold1 = monitor.holdPauseUntil(Date.now() + 250)
    const hold2 = monitor.holdPauseUntil(Date.now() + 400)
    await new Promise((resolve) => setTimeout(resolve, 90))
    expect(monitor.signal.aborted).toBe(false)
    hold1[Symbol.dispose]()
    hold2[Symbol.dispose]()
    monitor.resume()
    monitor.dispose()
  })

  test("R17-4 & R17-5: AttachmentStore round-trips reliably via cached DB namespace and maintenanceSummaryFailureMessage handles BigInt & circular errors", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "r17-attachment-"))
    try {
      await Instance.provide({
        directory: tempDir,
        fn: async () => {
          const payload = Buffer.from("round17-attachment-bytes", "utf8")
          const ref1 = await AttachmentStore.write(Instance.project.id, payload, "text/plain", "sample.txt")
          const ref2 = await AttachmentStore.write(Instance.project.id, payload, "text/plain", "sample.txt")
          expect(ref2.sha).toBe(ref1.sha)
          expect(ref2.url).toBe(ref1.url)
          const storedName = `${ref1.sha}.txt`
          const readBack = await AttachmentStore.read(Instance.project.id, storedName)
          expect(readBack.toString("utf8")).toBe("round17-attachment-bytes")
        },
      })
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true })
    }

    const cyclicError: Record<string, unknown> = { name: "SyntheticBigIntError", detailId: 1234567890123456789n }
    cyclicError.self = cyclicError
    const syntheticMessage: Message.WithParts = {
      info: {
        id: "msg_r17_summary",
        sessionID: "ses_r17_summary",
        role: "assistant",
        parentID: "msg_r17_user",
        modelID: "test-model",
        providerID: "test-provider",
        mode: "compaction",
        agent: "compaction",
        path: { cwd: process.cwd(), root: process.cwd() },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: Date.now(), completed: Date.now() },
        error: cyclicError as never,
      },
      parts: [],
    }
    const formatted = maintenanceSummaryFailureMessage(syntheticMessage)
    expect(formatted).toContain("SyntheticBigIntError")
    expect(formatted).toContain("1234567890123456789")
  })

  test("R17-6 & R17-7: SessionPromptState wakes idleWaiters immediately & indexes active owners in O(1), and PermissionAuthority memoizes recorded session policy", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "r17-state-authority-"))
    try {
      // R17-6a: waitForTaskRootIngressIdle wakes via idleWaiters immediately (< 120ms vs 250ms pollMs).
      const rootSessionID = `ses_r17_idle_${Date.now()}`
      const wakePromise = SessionPromptState.runTaskRootIngress({
        rootSessionID,
        wakeID: "wake_r17_1",
        run: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20))
          return "done"
        },
      })
      const startedAt = Date.now()
      await SessionPromptState.waitForTaskRootIngressIdle(rootSessionID, 5_000)
      const elapsedMs = Date.now() - startedAt
      await wakePromise
      expect(elapsedMs).toBeLessThan(180)
      expect(SessionPromptState.TestHooks.taskRootIngressSnapshot(rootSessionID)).toBeUndefined()

      // R17-6b & R17-7: Active session directory index + PermissionAuthority policy memoization.
      await Instance.provide({
        directory: tempDir,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "R17 State & Authority" })
          const owner = SessionPromptState.start(session.id, tempDir)
          expect(owner).toBeDefined()
          expect(SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)).toBe(true)
          expect(SessionPromptState.ownedPromptSessionIDs()).toContain(session.id)
          await SessionPromptState.finish(session.id, owner, tempDir)
          expect(SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)).toBe(false)

          const targetFile = path.join(tempDir, "notes.txt")
          const call1 = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_r17_1",
              toolCallID: "call_r17_1",
              providerKind: "builtin",
              providerID: "builtin",
              providerDigest: "builtin",
              toolName: "write",
              args: { filePath: targetFile, content: "one" },
            },
            async () => "first-ok",
          )
          const call2 = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_r17_2",
              toolCallID: "call_r17_2",
              providerKind: "builtin",
              providerID: "builtin",
              providerDigest: "builtin",
              toolName: "write",
              args: { filePath: targetFile, content: "two" },
            },
            async () => "second-ok",
          )
          expect(call1).toBe("first-ok")
          expect(call2).toBe("second-ok")

          const policyRows = Database.use((db) =>
            db.select().from(PermissionPolicyTable).where(eq(PermissionPolicyTable.session_id, session.id)).all(),
          )
          expect(policyRows).toHaveLength(1)
        },
      })
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })
})
