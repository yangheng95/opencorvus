import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "../src/id/id"
import { PermissionPolicyRules } from "../src/permission/policy-rules"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import type { Message } from "../src/session/message"
import { SessionCompaction } from "../src/session/compaction"
import { MessageTable, PartTable } from "../src/session/session.sql"
import { SessionStatus } from "../src/session/status"
import { SessionSummary } from "../src/session/summary"
import { TodoStore } from "../src/session/todo-store"
import { Database } from "../src/storage/db"
import { Tool } from "../src/tool/tool"
import { WebFetchParameters, executeWebFetch } from "../src/tool/webfetch"
import { WebSearchTool } from "../src/tool/websearch"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 13: Indexed SessionSummary, Bounded SessionStatus LRU, Cached PermissionPolicyRules, Effective WebFetch/WebSearch, Chunked TodoStore & BigInt-Safe Compaction", () => {
  test("R13-1: SessionSummary pairs complete steps and merges adjoining snapshots directly from SQLite", async () => {
    await using project = await memoryProject("r13-summary-range")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const s1 = await Session.create({ kind: "assistant", title: "Step-start first" })
        const s2 = await Session.create({ kind: "assistant", title: "Patch first" })
        const now = Date.now()

        const insertAssistantWithParts = (sessionID: string, offsetMs: number, parts: Array<Record<string, unknown>>) => {
          const msgID = Identifier.ascending("message")
          const created = now + offsetMs
          Database.immediateTransaction((db) => {
            const data: Omit<Message.Assistant, "id" | "sessionID"> = {
              role: "assistant",
              parentID: Identifier.ascending("message"),
              modelID: "m",
              providerID: "p",
              author: "coding",
              agent: "coding",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created },
            }
            db.insert(MessageTable)
              .values({
                id: msgID,
                session_id: sessionID,
                time_created: created,
                time_updated: created,
                data,
              })
              .run()
            parts.forEach((data, idx) => {
              db.insert(PartTable)
                .values({
                  id: Identifier.ascending("part"),
                  message_id: msgID,
                  time_created: created + idx + 1,
                  time_updated: created + idx + 1,
                  data: data as never,
                })
                .run()
            })
          })
        }

        insertAssistantWithParts(s1.id, 0, [
          { type: "step-start", snapshot: "snap_first" },
          { type: "text", text: "huge payload".repeat(500) },
          { type: "step-finish", reason: "tool-calls", snapshot: "snap_mid", cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } },
        ])
        insertAssistantWithParts(s1.id, 100, [
          { type: "step-start", snapshot: "snap_second" },
          { type: "step-finish", reason: "stop", snapshot: "snap_last", cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } },
        ])

        insertAssistantWithParts(s1.id, 150, [
          { type: "step-start" },
          { type: "step-finish", snapshot: "snap_final" },
          { type: "patch", hash: "snap_last", files: ["b.ts"] },
          { type: "step-start" },
          { type: "step-finish", snapshot: "no_change" },
          { type: "step-start" },
          { type: "patch", hash: "unfinished", files: ["c.ts"] },
        ])
        insertAssistantWithParts(s1.id, 160, [{ type: "step-finish", snapshot: "different_message" }])
        expect(SessionSummary.snapshotRangesForSession(s1.id)).toEqual([
          { from: "snap_first", to: "snap_mid" },
          { from: "snap_second", to: "snap_final" },
        ])

        insertAssistantWithParts(s2.id, 200, [
          { type: "patch", hash: "patch_origin", files: ["a.ts"] },
          { type: "step-finish", reason: "stop", snapshot: "snap_after_patch", cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } },
        ])
        expect(SessionSummary.snapshotRangesForSession(s2.id)).toEqual([
          { from: "patch_origin", to: "snap_after_patch" },
        ])
      },
    })
  })

  test("R13-2 & R13-7a: SessionStatus compares statuses without JSON.stringify, caches active occurrence orderKey, and LRU-evicts only settled inactive sessions", async () => {
    expect(SessionStatus.sameSessionStatus({ type: "idle" }, { type: "idle" })).toBe(true)
    expect(SessionStatus.sameSessionStatus({ type: "streaming" }, { type: "idle" })).toBe(false)
    expect(
      SessionStatus.sameSessionStatus(
        { type: "retry", attempt: 2, message: "429", next: 1000 },
        { type: "retry", attempt: 2, message: "429", next: 1000 },
      ),
    ).toBe(true)
    expect(
      SessionStatus.sameSessionStatus(
        { type: "retry", attempt: 2, message: "429", next: 1000 },
        { type: "retry", attempt: 3, message: "429", next: 1000 },
      ),
    ).toBe(false)
    expect(
      SessionStatus.sameSessionStatus(
        { type: "terminal", reason: "completed", final_message_id: "msg_1" },
        { type: "terminal", reason: "completed", final_message_id: "msg_1" },
      ),
    ).toBe(true)

    await using project = await memoryProject("r13-status-lru")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const createdSessions: string[] = []
        const makeUserInput = (sessionID: string, offsetMs: number) => {
          const id = Identifier.ascending("message")
          const created = Date.now() + offsetMs
          Database.immediateTransaction((db) => {
            const data: Omit<Message.User, "id" | "sessionID"> = {
              role: "user",
              author: "user",
              agent: "coding",
              model: { providerID: "p", modelID: "m" },
              time: { created },
            }
            db.insert(MessageTable)
              .values({
                id,
                session_id: sessionID,
                time_created: created,
                time_updated: created,
                data,
              })
              .run()
          })
          return id
        }

        const activeSession = await Session.create({ kind: "assistant", title: "Active streaming" })
        createdSessions.push(activeSession.id)
        const activeInputID = makeUserInput(activeSession.id, 0)
        const activeOwner = new AbortController().signal
        SessionStatus.beginPromptGeneration(activeSession.id, activeOwner)
        SessionStatus.beginExecutionOccurrence(activeSession.id, activeInputID, activeOwner)
        await SessionStatus.set(activeSession.id, { type: "streaming" }, { promptGenerationOwner: activeOwner })
        await SessionStatus.set(
          activeSession.id,
          { type: "retry", attempt: 1, message: "rate limit", next: Date.now() + 1000 },
          { promptGenerationOwner: activeOwner },
        )
        await SessionStatus.set(activeSession.id, { type: "streaming" }, { promptGenerationOwner: activeOwner })

        const settledIDs: string[] = []
        for (let idx = 0; idx < 4; idx += 1) {
          const s = await Session.create({ kind: "assistant", title: `Settled ${idx}` })
          createdSessions.push(s.id)
          settledIDs.push(s.id)
          const inputID = makeUserInput(s.id, idx + 10)
          const owner = new AbortController().signal
          SessionStatus.beginPromptGeneration(s.id, owner)
          SessionStatus.beginExecutionOccurrence(s.id, inputID, owner)
          await SessionStatus.set(s.id, { type: "streaming" }, { promptGenerationOwner: owner })
          await SessionStatus.set(s.id, { type: "terminal", reason: "completed" }, { promptGenerationOwner: owner })
          SessionStatus.finishPromptGeneration(s.id, owner)
        }

        const evicted = SessionStatus.pruneSettledSessions(2)
        expect(evicted).toBeGreaterThanOrEqual(2)
        // Active session must never be evicted
        expect(SessionStatus.get(activeSession.id)).toEqual({ type: "streaming" })
        // Two oldest settled sessions evicted, two newest retained
        expect(SessionStatus.executionOccurrence(settledIDs[0]!)).toBeUndefined()
        expect(SessionStatus.executionOccurrence(settledIDs[1]!)).toBeUndefined()
        expect(SessionStatus.executionOccurrence(settledIDs[2]!)).toBeDefined()
        expect(SessionStatus.executionOccurrence(settledIDs[3]!)).toBeDefined()

        for (const id of createdSessions) SessionStatus.release(id)
      },
    })
  })

  test("R13-3: PermissionPolicyRules caches compiled globs and precomputes canonical path candidates cleanly", async () => {
    await using project = await memoryProject("r13-policy-rules")
    const srcDir = path.join(project.path, "src")
    await fs.mkdir(srcDir, { recursive: true })
    const secretFile = path.join(srcDir, ".env.local")
    const okFile = path.join(srcDir, "index.ts")
    await fs.writeFile(secretFile, "SECRET=1\n", "utf8")
    await fs.writeFile(okFile, "export const x = 1\n", "utf8")

    const rules = {
      deny: ["read(**/.env*)", "edit(*.lock)"],
      ask: ["edit(src/**/*.ts)"],
      allow: ["read(src/**/*.ts)", "read(src/**)"],
    }

    const denied = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "read",
      args: { filePath: "src/.env.local" },
      workspaceRoot: project.path,
    })
    expect(denied.decision).toBe("deny")

    const allowed = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "read",
      args: { filePath: okFile },
      workspaceRoot: project.path,
    })
    expect(allowed.decision).toBe("allow")

    const asked = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "edit",
      args: { filePath: "src/index.ts" },
      workspaceRoot: project.path,
    })
    expect(asked.decision).toBe("ask")
  })

  test("R13-4: WebFetchTool & WebSearchTool coerce numeric strings and reuse TurndownService cleanly across repeated HTML fetches", async () => {
    const coercedFetch = WebFetchParameters.parse({ url: "https://example.com", timeout: "15" })
    expect(coercedFetch.timeout).toBe(15)
    expect(WebFetchParameters.safeParse({ url: "https://example.com", timeout: "0" }).error?.issues)
      .toMatchObject([{ code: "too_small", path: ["timeout"], minimum: 0, inclusive: false }])

    const websearch = await WebSearchTool.init()
    const coercedSearch = websearch.parameters.parse({ query: "opencorvus", numResults: "12" })
    expect(coercedSearch.numResults).toBe(12)

    const htmlServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url)
        const title = url.searchParams.get("n") ?? "1"
        return new Response(
          `<!doctype html><html><head><title>Doc ${title}</title><style>body{color:red}</style></head><body><h1>Heading ${title}</h1><p>Hello <strong>world ${title}</strong></p><script>alert(1)</script></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        )
      },
    })

    try {
      await using project = await memoryProject("r13-webfetch")
      await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
      await fs.writeFile(
        path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify({
          sandbox: {
            mode: "full-access",
            allow_network: true,
            allowed_domains: ["127.0.0.1"],
          },
        }),
        "utf8",
      )

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "R13 WebFetch" })
          const executionAuthority = await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          })
          const ctx: Tool.Context = {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority,
            executionSurface: Tool.executionSurface(["webfetch"], []),
            metadata() {},
          }
          const first = await executeWebFetch({ url: `${htmlServer.url}?n=1`, format: "markdown", timeout: 10 }, ctx)
          const second = await executeWebFetch({ url: `${htmlServer.url}?n=2`, format: "markdown", timeout: 10 }, ctx)
          expect(first.output).toContain("# Heading 1")
          expect(first.output).toContain("**world 1**")
          expect(second.output).toContain("# Heading 2")
          expect(second.output).toContain("**world 2**")
        },
      })
    } finally {
      htmlServer.stop(true)
    }
  })

  test("R13-5 & R13-6: TodoStore.getBySessionIDs chunks >200 sessions cleanly and SessionCompaction projects BigInt/symbol/circular tool inputs safely", async () => {
    await using project = await memoryProject("r13-todo-compaction")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionIDs: string[] = []
        for (let idx = 0; idx < 205; idx += 1) {
          const s = await Session.create({ kind: "assistant", title: `Todo Session ${idx}` })
          sessionIDs.push(s.id)
        }
        await TodoStore.update({
          sessionID: sessionIDs[0]!,
          todos: [{ content: "first-chunk-item", status: "pending", priority: "high" }],
        })
        await TodoStore.update({
          sessionID: sessionIDs[204]!,
          todos: [{ content: "second-chunk-item", status: "completed", priority: "low" }],
        })

        const snapshots = TodoStore.getBySessionIDs(sessionIDs)
        expect(snapshots.size).toBe(205)
        expect(snapshots.get(sessionIDs[0]!)?.todos[0]?.content).toBe("first-chunk-item")
        expect(snapshots.get(sessionIDs[204]!)?.todos[0]?.content).toBe("second-chunk-item")
        expect(snapshots.get(sessionIDs[100]!)?.todos).toEqual([])
      },
    })

    const cyclic: Record<string, unknown> = {
      big: 9007199254740993n,
      list: [1n, Symbol("tok"), () => {}],
      longText: "x".repeat(1_500),
    }
    cyclic.self = cyclic
    const projected = SessionCompaction.projectToolInputForCompaction(cyclic)
    const json = JSON.stringify(projected)
    expect(json).toContain("9007199254740993")
    expect(json).toContain("compaction_circular_reference")
    expect(json).toContain("[symbol]")
    expect(json).toContain("[function]")
    expect(json).toContain("compaction_large_text")
  })
})
