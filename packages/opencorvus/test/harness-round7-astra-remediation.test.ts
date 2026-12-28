import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Patch } from "@/patch"
import * as TypeScriptService from "@/lsp/typescript-service"
import { normalize } from "@/metrics/executor"
import type { MetricSpec } from "@/metrics/types"
import {
  compareTimelineOrderKeys,
  timelineOrderKey,
  timelineOrderKeyDomain,
} from "@/timeline/order"
import { McpAppHostRequest, handleMcpAppHostRequest } from "@/interactive-artifact/mcp-app-host"
import {
  findInteractiveArtifact,
  InteractiveArtifactCorruptionError,
} from "@/interactive-artifact/mcp-app-settlement"
import {
  insertInteractiveArtifactInTransaction,
  prepareInteractiveArtifactRecord,
} from "@/interactive-artifact/persist"
import { ContinuousGoalCreate, ContinuousGoalUpdate } from "@/continuous-goal/schema"
import { AgentTrace } from "@/trace"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Identifier } from "@/id/id"
import { Database, sql } from "@/storage/db"
import { AuthRoutes } from "@/server/routes/auth"
import { GlobalRoutes } from "@/server/routes/global"
import { WorkLedgerRoutes } from "@/server/routes/work-ledger"
import { TaskConversationRoutes } from "@/server/routes/task-conversation"
import { openapi } from "@/server/http-app"
import { Auth } from "@/auth"

async function makeTempDir(prefix: string) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

function makeMetricSpec(overrides: Partial<MetricSpec>): MetricSpec {
  return {
    id: "metric_r7",
    task_id: "tsk_r7",
    name: "Extreme Bounds Metric",
    direction: "higher_better",
    target: 1e308,
    floor: -1e308,
    weight: 1,
    required: true,
    evaluator: {
      kind: "shell",
      command: "echo 0",
      scorer_revision: "rev-1",
    },
    created_at: Date.now(),
    updated_at: Date.now(),
    ...overrides,
  } as MetricSpec
}

describe("Round 7 Astra backend remediation positive contracts", () => {
  test("U-02 & U-03 & U-04 & U-05: Patch preserves explicit blank context, enforces strict EOF anchor, validates UTF-8 bytes, and preserves exact added line endings", async () => {
    const dir = await makeTempDir("oc-r7-patch-")
    try {
      const target = path.join(dir, "sample.txt")
      await fs.writeFile(target, "A\nB\n", "utf8")

      // U-02: Missing trailing blank context line must throw instead of silently dropping empty line
      expect(() =>
        Patch.deriveNewContentsFromContent(target, "A\nB\n", [
          {
            old_lines: ["A", ""],
            new_lines: ["X"],
            change_context: undefined,
            is_end_of_file: false,
          },
        ]),
      ).toThrow(/Failed to find expected lines/)

      // U-03: EOF anchor must ONLY match at end of file, never fall through to start
      const eofNormalized = Patch.deriveNewContentsFromContent(target, "A\nB\n A \n", [
        {
          old_lines: ["A"],
          new_lines: ["Z"],
          change_context: undefined,
          is_end_of_file: true,
        },
      ])
      expect(eofNormalized).toBe("A\nB\nZ\n")

      expect(() =>
        Patch.deriveNewContentsFromContent(target, "A\nB\nC\n", [
          {
            old_lines: ["A"],
            new_lines: ["Z"],
            change_context: undefined,
            is_end_of_file: true,
          },
        ]),
      ).toThrow(/Failed to find expected lines/)

      // U-04: Invalid UTF-8 bytes rejected explicitly
      expect(() => Patch.decodePatchSourceBytes(new Uint8Array([0x41, 0xff, 0x0a]))).toThrow(/Invalid utf-8 text/i)
      expect(Patch.decodePatchSourceBytes(new Uint8Array([0x41, 0x0a]))).toBe("A\n")

      // U-05: Add hunks distinguish empty file, single blank line, single line, and line + trailing blank line
      const emptyAdd = Patch.parsePatch("*** Begin Patch\n*** Add File: empty.txt\n*** End Patch")
      expect(emptyAdd.hunks[0]).toMatchObject({ type: "add", contents: "" })

      const blankLineAdd = Patch.parsePatch("*** Begin Patch\n*** Add File: blank.txt\n+\n*** End Patch")
      expect(blankLineAdd.hunks[0]).toMatchObject({ type: "add", contents: "\n" })

      const oneLineAdd = Patch.parsePatch("*** Begin Patch\n*** Add File: one.txt\n+a\n*** End Patch")
      expect(oneLineAdd.hunks[0]).toMatchObject({ type: "add", contents: "a\n" })

      const trailingBlankAdd = Patch.parsePatch("*** Begin Patch\n*** Add File: two.txt\n+a\n+\n*** End Patch")
      expect(trailingBlankAdd.hunks[0]).toMatchObject({ type: "add", contents: "a\n\n" })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("U-06 & U-07: TypeScriptService normalizes path casing across unsaved buffers and refreshes same-size same-mtime disk edits", async () => {
    const dir = await makeTempDir("oc-r7-lsp-")
    try {
      await fs.writeFile(
        path.join(dir, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: true, target: "ES2022", module: "ESNext" } }),
        "utf8",
      )
      const fileLower = path.join(dir, "u-case.ts")
      const fileUpper = path.join(dir, "U-case.ts")
      const sameSizeValid = "export const value: number = 12345\n" // 35 bytes
      const sameSizeInvalid = "export const value: number = \"bad\"\n" // 35 bytes
      expect(Buffer.byteLength(sameSizeValid, "utf8")).toBe(Buffer.byteLength(sameSizeInvalid, "utf8"))

      await fs.writeFile(fileLower, sameSizeValid, "utf8")
      const initialStat = await fs.stat(fileLower)

      try {
        // U-07: Initial valid file has 0 diagnostics
        const firstDiag = TypeScriptService.diagnostics(dir, fileLower)
        expect(firstDiag).toEqual([])

        // Rewrite with identical byte size AND restore identical mtime
        await fs.writeFile(fileLower, sameSizeInvalid, "utf8")
        await fs.utimes(fileLower, initialStat.atime, initialStat.mtime)

        const secondDiag = TypeScriptService.diagnostics(dir, fileLower)
        expect(secondDiag.some((item) => item.code === 2322)).toBe(true)

        // U-06: On case-insensitive filesystems (Windows), querying alternate casing preserves unsaved buffer
        const unsaved = "export const current: boolean = true\n"
        const diagLower = TypeScriptService.diagnostics(dir, fileLower, unsaved)
        expect(diagLower).toEqual([])
        if (process.platform === "win32") {
          const diagUpper = TypeScriptService.diagnostics(dir, fileUpper, unsaved)
          expect(diagUpper).toEqual([])
          const hoverAfterUpper = TypeScriptService.hover(dir, fileLower, 1, 15, unsaved)
          expect(hoverAfterUpper.found).toBe(true)
          if (hoverAfterUpper.found) expect(hoverAfterUpper.contents).toContain("current: boolean")
        }
      } finally {
        TypeScriptService.disposeWorkspace(dir)
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("U-11: McpAppHostRequest strict schema accepts valid requests and rejects unknown root/param keys and non-text context blocks", () => {
    expect(
      McpAppHostRequest.safeParse({
        method: "ui/update-model-context",
        params: { content: [{ type: "text", text: "Selected row 1" }] },
      }).success,
    ).toBe(true)
    expect(
      McpAppHostRequest.safeParse({
        method: "tools/call",
        params: { name: "query", arguments: { limit: 10 } },
      }).success,
    ).toBe(true)

    // Unknown root property rejected
    expect(
      McpAppHostRequest.safeParse({
        method: "tools/list",
        extraRoot: true,
      }).success,
    ).toBe(false)
    // Unsupported task.ttl param on tools/call rejected
    expect(
      McpAppHostRequest.safeParse({
        method: "tools/call",
        params: { name: "query", task: { ttl: 1000 } },
      }).success,
    ).toBe(false)
    // Image content block in ui/update-model-context rejected at schema boundary
    expect(
      McpAppHostRequest.safeParse({
        method: "ui/update-model-context",
        params: { content: [{ type: "image", data: "AAAA", mimeType: "image/png" }] },
      }).success,
    ).toBe(false)
  })

  test("U-01 & U-12: live context replaces sealed publication context and corrupt artifact JSON has a typed error", async () => {
    const dir = await makeTempDir("oc-r7-artifact-")
    try {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Round 7 artifact immutability" })
          const userMsgID = Identifier.ascending("message")
          const assistantMsgID = Identifier.ascending("message")
          const now = Date.now()

          await Session.updateMessage({
            id: userMsgID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "assistant",
            model: { providerID: "test", modelID: "test" },
          })
          const assistant = {
            id: assistantMsgID,
            sessionID: session.id,
            role: "assistant" as const,
            author: "assistant",
            parentID: userMsgID,
            modelID: "test",
            providerID: "test",
            mode: "assistant",
            agent: "assistant",
            path: { cwd: dir, root: dir },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1 },
          }
          await Session.updateMessage(assistant)

          const html = "<!doctype html><html><body>OK</body></html>"
          const sha = createHash("sha256").update(html).digest("hex")
          const artifactID = Identifier.ascending("artifact")
          const prepared = await prepareInteractiveArtifactRecord({
            id: artifactID,
            sessionID: session.id,
            messageID: assistantMsgID,
            mcpToolCallID: "call_r7_1",
            payload: {
              schemaVersion: "1",
              renderer: "mcp-app@1",
              title: "R7 App",
              resource: { uri: "ui://r7/app", html, sha, mimeType: "text/html;profile=mcp-app", metadata: {} },
              server: {
                id: "srv_r7",
                configDigest: sha,
                authority: { kind: "configured" },
              },
              tool: {
                name: "render",
                definition: { name: "render", inputSchema: { type: "object" } },
                lifecycle: { status: "completed", input: {}, result: { content: [{ type: "text", text: "done" }] } },
              },
            },
          })
          const artifact = Database.immediateTransaction((db) => insertInteractiveArtifactInTransaction(db, prepared))

          // Before completion: write context succeeds
          await handleMcpAppHostRequest({
            sessionID: session.id,
            artifactID: artifact.id,
            request: {
              method: "ui/update-model-context",
              params: { content: [{ type: "text", text: "ctx-v1" }] },
            },
          })
          const partsBefore = await MessageStore.parts(assistantMsgID)
          const ctxPart = partsBefore.find((p) => p.type === "text" && p.source === "mcp_app")
          expect(ctxPart?.type === "text" ? ctxPart.text : "").toContain("ctx-v1")

          // Complete the assistant message
          await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: now + 2 } })

          // Idempotent replay with identical text succeeds
          await expect(
            handleMcpAppHostRequest({
              sessionID: session.id,
              artifactID: artifact.id,
              request: {
                method: "ui/update-model-context",
                params: { content: [{ type: "text", text: "ctx-v1" }] },
              },
            }),
          ).resolves.toEqual({})

          // A changed selection belongs to the App, leaving the original Part sealed.
          await expect(
            handleMcpAppHostRequest({
              sessionID: session.id,
              artifactID: artifact.id,
              request: {
                method: "ui/update-model-context",
                params: { content: [{ type: "text", text: "ctx-v2" }] },
              },
            }),
          ).resolves.toEqual({})
          const live = (await Session.messages({ sessionID: session.id })).at(-1)!
          expect(live).toMatchObject({
            info: { role: "user", author: "mcp_app", extra: { sourceArtifactID: artifact.id } },
            parts: [{ type: "text", source: "mcp_app", text: "[MCP App context: R7 App]\nctx-v2" }],
          })

          // Clearing replaces that same live selection.
          await expect(
            handleMcpAppHostRequest({
              sessionID: session.id,
              artifactID: artifact.id,
              request: {
                method: "ui/update-model-context",
                params: { content: [] },
              },
            }),
          ).resolves.toEqual({})
          expect(await MessageStore.parts(live.info.id)).toMatchObject([
            { id: live.parts[0]!.id, type: "text", text: "", source: "mcp_app" },
          ])

          // Direct part removal on completed assistant message also throws ImmutableContentError
          await expect(
            Session.removePart({
              sessionID: session.id,
              messageID: assistantMsgID,
              partID: ctxPart!.id,
            }),
          ).rejects.toBeInstanceOf(Session.ImmutableContentError)

          const partsAfter = await MessageStore.parts(assistantMsgID)
          const preserved = partsAfter.find((p) => p.type === "text" && p.source === "mcp_app")
          expect(preserved?.type === "text" ? preserved.text : "").toContain("ctx-v1")

          // U-12: Corrupt raw SQLite payload JSON throws InteractiveArtifactCorruptionError (not SyntaxError)
          Database.use((db) => {
            db.run(sql`UPDATE interactive_artifact SET payload = ${"{"} WHERE id = ${artifact.id}`)
          })
          let caught: unknown
          try {
            findInteractiveArtifact({
              sessionID: session.id,
              artifactID: artifact.id,
              projectID: Instance.project.id,
            })
          } catch (error) {
            caught = error
          }
          expect(caught).toBeInstanceOf(InteractiveArtifactCorruptionError)
          if (!(caught instanceof InteractiveArtifactCorruptionError)) throw caught
          expect(caught.data.artifactID).toBe(artifact.id)
        },
      })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("U-13: AgentTrace.readTaskEvents filters null, empty objects, and foreign taskID lines while preserving valid task events", async () => {
    const traceRoot = await makeTempDir("oc-r7-trace-")
    const prev = process.env.OPENCORVUS_AGENT_TRACE_DIR
    process.env.OPENCORVUS_AGENT_TRACE_DIR = traceRoot
    try {
      const taskID = "tsk_r7_trace_owner"
      const taskDir = path.join(traceRoot, "tasks", taskID)
      await fs.mkdir(taskDir, { recursive: true })
      const lines = [
        "null",
        "{}",
        JSON.stringify({ ts: 200, kind: "agent_turn", taskID: "tsk_other", payload: { ok: false } }),
        JSON.stringify({ ts: 300, kind: "agent_turn", taskID, payload: { seq: 2 } }),
        JSON.stringify({ ts: 100, kind: "llm_request", taskID, payload: { seq: 1 } }),
        "{truncated",
      ]
      await fs.writeFile(path.join(taskDir, "trace.jsonl"), lines.join("\n") + "\n", "utf8")

      const events = AgentTrace.readTaskEvents(taskID)
      expect(events.map((e) => ({ ts: e.ts, kind: e.kind, taskID: e.taskID }))).toEqual([
        { ts: 100, kind: "llm_request", taskID },
        { ts: 300, kind: "agent_turn", taskID },
      ])
    } finally {
      if (prev === undefined) delete process.env.OPENCORVUS_AGENT_TRACE_DIR
      else process.env.OPENCORVUS_AGENT_TRACE_DIR = prev
      await fs.rm(traceRoot, { recursive: true, force: true })
    }
  })

  test("U-14 & U-15: Timeline order keys reject unsafe/overflow integers, prototype keys, and malformed formats", () => {
    const k1 = timelineOrderKey({ domain: "message", time: 1_700_000_000_000, id: "msg_a" })
    const k2 = timelineOrderKey({ domain: "message", time: 1_700_000_000_001, id: "msg_b" })
    expect(compareTimelineOrderKeys(k1, k2)).toBe(-1)
    expect(timelineOrderKeyDomain(k1)).toBe("message")

    // U-15: unsafe integer (> MAX_SAFE_INTEGER / 16 digits overflow) throws
    expect(() => timelineOrderKey({ domain: "message", time: 1e16, id: "msg_overflow" })).toThrow(/safe integer/i)
    expect(() => timelineOrderKey({ domain: "message", time: 9_999_999_999_999_998, id: "msg_unsafe" })).toThrow(
      /safe integer/i,
    )

    // U-14: prototype keys and malformed 5/7-field keys throw
    expect(() => timelineOrderKeyDomain("v1:0000000000000001:0000000000000030:0000000000000000:constructor:x")).toThrow(
      /unknown domain/i,
    )
    expect(() => timelineOrderKeyDomain("v1:0000000000000001:0000000000000030:0000000000000000:__proto__:x")).toThrow(
      /unknown domain/i,
    )
    expect(() => timelineOrderKeyDomain("v1:garbage::abc:session")).toThrow(/6 colon-separated fields/i)
    expect(() =>
      compareTimelineOrderKeys(
        "v1:0000000000000001:0000000000000010:0000000000000000:message:wrong_rank",
        k1,
      ),
    ).toThrow(/rank does not match domain/i)
  })

  test("V-01 & V-07: Auth PUT rejects leading/trailing whitespace, DELETE preserves exact key without trimming neighbor, and ContinuousGoal rejects blank objective/reason", async () => {
    const authApp = AuthRoutes()
    const badPut = await authApp.request("/%20v-trim%20", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "api", key: "sk-test-123" }),
    })
    expect(badPut.status).toBe(400)

    const validProviderID = `r7-exact-${Date.now()}`
    await Auth.set(validProviderID, { type: "api", key: "sk-exact-keep" })
    try {
      const globalApp = GlobalRoutes()
      const deletePadded = await globalApp.request(`/providers/${encodeURIComponent(` ${validProviderID} `)}`, {
        method: "DELETE",
      })
      expect(deletePadded.status).toBe(200)
      const remaining = await Auth.get(validProviderID)
      expect(remaining).toEqual({ type: "api", key: "sk-exact-keep" })
    } finally {
      await Auth.remove(validProviderID)
    }

    expect(ContinuousGoalCreate.shape.objective.safeParse("   ").success).toBe(false)
    expect(ContinuousGoalCreate.shape.objective.safeParse("Deliver report").success).toBe(true)
    expect(ContinuousGoalUpdate.shape.reason.safeParse(" \t\n ").success).toBe(false)
    expect(ContinuousGoalUpdate.shape.reason.safeParse("Checkpoint reached").success).toBe(true)
  })

  test("U-09, U-10, U-16/V-04, U-17, U-19, V-06: Route validators and generated OpenAPI document exact error contracts", async () => {
    const ledgerApp = WorkLedgerRoutes()
    const badChatPin = await ledgerApp.request("/item/chat/not-a-session-id/pin", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    })
    expect(badChatPin.status).toBe(400)

    const badTaskPin = await ledgerApp.request("/item/task/not-a-task-id/pin", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    })
    expect(badTaskPin.status).toBe(400)

    const convApp = TaskConversationRoutes()
    const badSessionPage = await convApp.request("/task/tsk_round7_nonexistent/conversation/session/not-a-session-id", {
      method: "GET",
    })
    expect(badSessionPage.status).toBe(400)

    const spec = (await openapi()) as {
      components?: { schemas?: Record<string, unknown> }
      paths?: Record<string, Record<string, { responses?: Record<string, unknown> }>>
    }
    expect(spec.components?.schemas?.DirectoryRequiredError).toBeDefined()

    const sessionList400 = JSON.stringify(spec.paths?.["/session"]?.get?.responses?.["400"])
    expect(sessionList400).toContain("DirectoryRequiredError")

    expect(spec.paths?.["/task/{taskID}/conversation/board"]?.get?.responses?.["400"]).toBeDefined()
    expect(spec.paths?.["/task/{taskID}/status"]?.get?.responses?.["400"]).toBeDefined()
    expect(spec.paths?.["/global/transport/stream"]?.post?.responses?.["413"]).toBeDefined()

    const artifactRequestResponses = spec.paths?.["/session/{sessionID}/interactive-artifact/{artifactID}/mcp-app/request"]?.post?.responses
    expect(JSON.stringify(artifactRequestResponses?.["409"])).toContain("ImmutableContentError")
    expect(JSON.stringify(artifactRequestResponses?.["500"])).toContain("InteractiveArtifactCorruptionError")
    const artifactEvents500 = JSON.stringify(
      spec.paths?.["/session/{sessionID}/interactive-artifact/{artifactID}/mcp-app/events"]?.get?.responses?.["500"],
    )
    expect(artifactEvents500).toContain("InteractiveArtifactCorruptionError")
  })

  test("V-08: Metric normalize preserves exact [0, 1] scale without overflow on extreme IEEE-754 bounds", () => {
    const maxSpec = makeMetricSpec({ direction: "higher_better", floor: -1e308, target: 1e308 })
    expect(normalize(1e308, maxSpec)).toBe(1)
    expect(normalize(-1e308, maxSpec)).toBe(0)
    expect(normalize(0, maxSpec)).toBeCloseTo(0.5, 10)

    const minSpec = makeMetricSpec({ direction: "lower_better", floor: 1e308, target: -1e308 })
    expect(normalize(-1e308, minSpec)).toBe(1)
    expect(normalize(1e308, minSpec)).toBe(0)
    expect(normalize(0, minSpec)).toBeCloseTo(0.5, 10)
  })
})
