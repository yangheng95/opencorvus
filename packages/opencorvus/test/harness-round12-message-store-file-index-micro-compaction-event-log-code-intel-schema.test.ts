import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "../src/bus"
import { CapabilitySearchInput } from "../src/capability/descriptor"
import { File } from "../src/file"
import { FileWatcher } from "../src/file/watcher"
import { Identifier } from "../src/id/id"
import { LspManager } from "../src/lsp/manager"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import type { Message } from "../src/session/message"
import { SessionEventLog } from "../src/session/event-log"
import { ROLLOUT_HYDRATION_KEY } from "../src/session/rollout-hydration"
import { MessageStore } from "../src/session/message-store"
import { SessionObservationMicroCompactor } from "../src/session/observation-micro-compaction"
import { RequestBudget } from "../src/session/request-budget"
import { ToolContextPruning } from "../src/session/tool-context-pruning"
import {
  MessageTable,
  PartTable,
  ToolPartOutcomeTable,
  ToolPartProgressTable,
  ToolPartRequestTable,
} from "../src/session/session.sql"
import { projectToolPartsInTransaction } from "../src/session/tool-part-facts"
import { toolOutcomePartIdentity } from "../src/session/tool-outcome-facts"
import { Database } from "../src/storage/db"
import { BashTool } from "../src/tool/bash"
import { CodeIntelTool } from "../src/tool/code-intel"
import { DelegateAgentTool } from "../src/tool/delegate-agent"
import { ProcessTool } from "../src/tool/process"
import { Tool } from "../src/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conversationAuthority } from "./fixture/conversation-authority"
import { historicalObservationPolicy } from "./fixture/observation-pruning"

afterEach(async () => {
  await LspManager.disposeAll()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 12: Batched MessageStore, Cached/Bounded File, SQL Micro-Compaction & EventLog, Abortable/Redacted CodeIntel & Coerced/Slimmed Schemas", () => {
  test("R12-1: MessageStore & projectToolPartsInTransaction batch-project mixed completed/running/failed tools with latest progress row", async () => {
    await using project = await memoryProject("r12-message-store")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R12 Batch Projection" })
        const messageIDs: string[] = []
        const now = Date.now()

        Database.immediateTransaction((db) => {
          for (let index = 0; index < 12; index += 1) {
            // Same-time imported IDs can differ in UTF-16 and database ordering.
            const msgID = ["msg_\uE000", "msg_\u{10000}"][index] ?? Identifier.ascending("message")
            messageIDs.push(msgID)
            const timeCreated = index < 2 ? now : now + index * 10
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
              time: { created: timeCreated },
            }
            db.insert(MessageTable)
              .values({
                id: msgID,
                session_id: session.id,
                time_created: timeCreated,
                time_updated: timeCreated,
                data,
              })
              .run()

            const textPartID = Identifier.ascending("part")
            db.insert(PartTable)
              .values({
                id: textPartID,
                message_id: msgID,
                time_created: timeCreated + 1,
                time_updated: timeCreated + 1,
                data: { type: "text", text: `turn-${index}` },
              })
              .run()

            const reqID = Identifier.ascending("part")
            db.insert(ToolPartRequestTable)
              .values({
                id: reqID,
                message_id: msgID,
                time_created: timeCreated + 2,
                data: {
                  type: "tool-request",
                  callID: `call_${index}`,
                  tool: "read",
                  input: { filePath: `file-${index}.ts` },
                  title: `initial-${index}`,
                  time: { start: timeCreated + 2 },
                },
              })
              .run()

            if (index % 3 === 0) {
              // Completed tool
              db.insert(ToolPartOutcomeTable)
                .values({
                  id: toolOutcomePartIdentity(reqID),
                  request_part_id: reqID,
                  time_created: timeCreated + 5,
                  data: {
                    outcome: "completed",
                    output: `output-${index}`,
                    title: `done-${index}`,
                    metadata: { idx: index },
                    time: { end: timeCreated + 5 },
                  },
                })
                .run()
            } else if (index % 3 === 1) {
              // Running tool with multiple progress updates — latest must win
              for (let step = 1; step <= 3; step += 1) {
                db.insert(ToolPartProgressTable)
                  .values({
                    id: Identifier.ascending("part"),
                    request_part_id: reqID,
                    title: `progress-${index}-step-${step}`,
                    metadata: { step },
                    time_created: timeCreated + 2 + step,
                  })
                  .run()
              }
            } else {
              // Failed tool with progress + outcome metadata merge
              db.insert(ToolPartProgressTable)
                .values({
                  id: Identifier.ascending("part"),
                  request_part_id: reqID,
                  title: `before-fail-${index}`,
                  metadata: { live: true },
                  time_created: timeCreated + 3,
                })
                .run()
              db.insert(ToolPartOutcomeTable)
                .values({
                  id: toolOutcomePartIdentity(reqID),
                  request_part_id: reqID,
                  time_created: timeCreated + 6,
                  data: {
                    outcome: "failed",
                    failure: {
                      kind: "tool-execution",
                      name: "Error",
                      originSite: "tool.read",
                      classification: "tool-execution",
                      message: `failed-${index}`,
                    },
                    metadata: { fatal: true },
                    time: { end: timeCreated + 6 },
                  },
                })
                .run()
            }
          }
        })

        const loaded = await MessageStore.byIDs({
          sessionID: session.id,
          messageIDs: [...messageIDs.toReversed(), messageIDs[0]!],
        })
        expect(loaded.map(row => row.info.id)).toEqual(messageIDs)
        for (let index = 0; index < 12; index += 1) {
          const msg = loaded[index]!
          expect(msg.info.sessionID).toBe(session.id)
          expect(msg.parts).toHaveLength(2)
          const textPart = msg.parts[0]!
          const toolPart = msg.parts[1]!
          expect(textPart.type).toBe("text")
          expect(toolPart.type).toBe("tool")
          if (toolPart.type !== "tool") continue
          if (index % 3 === 0) {
            expect(toolPart.state.status).toBe("completed")
            if (toolPart.state.status === "completed") {
              expect(toolPart.state.output).toBe(`output-${index}`)
              expect(toolPart.state.title).toBe(`done-${index}`)
            }
          } else if (index % 3 === 1) {
            expect(toolPart.state.status).toBe("running")
            if (toolPart.state.status === "running") {
              expect(toolPart.state.title).toBe(`progress-${index}-step-3`)
              expect(toolPart.state.metadata).toEqual({ step: 3 })
            }
          } else {
            expect(toolPart.state.status).toBe("error")
            if (toolPart.state.status === "error") {
              expect(toolPart.state.metadata).toEqual({ live: true, fatal: true })
            }
          }
        }

        // Verify direct batch helper without pre-supplied sessionID map resolves identically
        const directBatch = Database.use((db) => {
          const reqRows = db.select().from(ToolPartRequestTable).all()
          return projectToolPartsInTransaction(db, reqRows)
        })
        expect(directBatch.parts.size).toBe(12)
        expect(directBatch.outcomes.size).toBe(8)
        for (const [id, outcome] of directBatch.outcomes) {
          expect(outcome.id).toBe(toolOutcomePartIdentity(id))
          expect(directBatch.parts.get(id)?.state.status).toBe(outcome.data.outcome === "completed" ? "completed" : "error")
        }
      },
    })
  })

  test("R12-2: File index reuses RAM cache across bursts, invalidates immediately on FileWatcher events, and bounds MAX_INLINE_READ_BYTES", async () => {
    await using project = await memoryProject("r12-file-index")
    await fs.writeFile(path.join(project.path, "probe-alpha.txt"), "alpha\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const files = async () => (await File.search({ query: "probe-", type: "file" })).toSorted()
        expect(await files()).toEqual(["probe-alpha.txt"])

        const betaPath = path.join(project.path, "probe-beta.txt")
        await fs.writeFile(betaPath, "beta\n", "utf8")
        expect(await files()).toEqual(["probe-alpha.txt"])
        await Bus.publish(FileWatcher.Event.Updated, { file: betaPath, event: "add" })
        expect(await files()).toEqual(["probe-alpha.txt", "probe-beta.txt"])
        await fs.unlink(betaPath)
        await Bus.publish(FileWatcher.Event.Updated, { file: betaPath, event: "unlink" })
        expect(await files()).toEqual(["probe-alpha.txt"])

        // Oversized PDF and text files return bounded binary metadata without reading/base64-encoding full contents
        const hugePdf = path.join(project.path, "huge.pdf")
        const hugeTxt = path.join(project.path, "huge.txt")
        const oversize = File.MAX_INLINE_READ_BYTES + 1
        await fs.writeFile(hugePdf, "")
        await fs.truncate(hugePdf, oversize)
        await fs.writeFile(hugeTxt, "")
        await fs.truncate(hugeTxt, oversize)

        const pdfRes = await File.read("huge.pdf")
        expect(pdfRes).toEqual({
          type: "binary",
          content: "",
          sizeBytes: oversize,
          mimeType: "application/pdf",
        })
        const txtRes = await File.read("huge.txt")
        expect(txtRes.type).toBe("binary")
        expect(txtRes.content).toBe("")
        expect(txtRes.sizeBytes).toBe(oversize)
      },
    })
  })

  test("R12-3 & R12-4: SessionEventLog.importJsonl batches seq monotonically, listAfterLatestKind filters post-checkpoint receipts in SQL, and RequestBudget estimates circular/BigInt/media safely", async () => {
    await using project = await memoryProject("r12-event-log-micro")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R12 EventLog & MicroCompaction" })
        const importSession = await Session.create({ kind: "assistant", title: "R12 Empty Import Target" })
        const now = Date.now()

        // Import 150 self-contained rollout events atomically into an empty session
        const importLines = Array.from({ length: 150 }, (_, idx) =>
          JSON.stringify({
            version: 1,
            session_id: "ses_origin",
            seq: idx + 1,
            kind: "session_control",
            ref_id: `ctrl_${idx + 1}`,
            time_created: now + idx,
            payload:
              idx === 0
                ? {
                    idx,
                    [ROLLOUT_HYDRATION_KEY]: {
                      version: 4,
                      event_count: 150,
                      messages: [],
                      resources: { artifacts: [], files: [] },
                      outputs: [],
                    },
                  }
                : { idx },
          }),
        ).join("\n")

        const imported = await SessionEventLog.importJsonl(importSession.id, importLines)
        expect(imported).toHaveLength(150)
        expect(imported[0]!.seq).toBe(1)
        expect(imported.at(-1)!.seq).toBe(150)
        expect(SessionEventLog.latestSeq(importSession.id)).toBe(150)

        // Pre-populate 2 events on the primary session to test post-checkpoint SQL filtering
        SessionEventLog.append({ sessionID: session.id, kind: "user_input", refID: "u_1", payload: { text: "first" } })
        SessionEventLog.append({ sessionID: session.id, kind: "assistant_turn", refID: "a_1", payload: { ok: true } })

        // Pre-checkpoint receipt must be filtered out in SQL once a compaction_checkpoint is logged
        const policy = historicalObservationPolicy
        const oldReceipt = ToolContextPruning.Receipt.parse({
          version: ToolContextPruning.CURRENT_VERSION,
          actor: "orchestrator",
          policy,
          providerID: "p",
          modelID: "m",
          charsBefore: 8_000,
          charsAfter: ToolContextPruning.projectedChars(policy, 8_000, ToolContextPruning.CURRENT_VERSION),
          timeCreated: now,
          sourceMessageID: "msg_old",
          promptGeneration: "gen_1",
        })
        const newReceipt = ToolContextPruning.Receipt.parse({
          version: ToolContextPruning.CURRENT_VERSION,
          actor: "orchestrator",
          policy,
          providerID: "p",
          modelID: "m",
          charsBefore: 9_000,
          charsAfter: ToolContextPruning.projectedChars(policy, 9_000, ToolContextPruning.CURRENT_VERSION),
          timeCreated: now + 100,
          sourceMessageID: "msg_new",
          promptGeneration: "gen_2",
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "session_control",
          refID: "mc_old",
          payload: {
            control_kind: ToolContextPruning.CONTROL_KIND,
            receipts: { prt_old: oldReceipt },
          },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "compaction_checkpoint",
          refID: "cmp_1",
          payload: { summaryMessageID: "msg_summary" },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "session_control",
          refID: "mc_new",
          payload: {
            control_kind: ToolContextPruning.CONTROL_KIND,
            receipts: { prt_new: newReceipt },
          },
        })

        SessionEventLog.append({
          sessionID: session.id, kind: "session_control", refID: "other",
          payload: { control_kind: "other", receipts: { prt_other: oldReceipt } },
        })
        const latched = SessionObservationMicroCompactor.loadLatchedReceipts(session.id)
        expect([...latched.keys()]).toEqual(["prt_new"])
        expect(latched.get("prt_new")?.charsBefore).toBe(9000)

        // Zero-allocation cycle-safe & BigInt-safe JSON token estimator + media weight
        const cyclic: Record<string, unknown> = { label: "中文测试", count: 42n }
        cyclic.self = cyclic
        const tokens = RequestBudget.estimateJsonValueTokens(cyclic)
        expect(Number.isFinite(tokens)).toBe(true)
        expect(tokens).toBeGreaterThan(5)
        expect(RequestBudget.estimateMediaPartTokens({ type: "file", mime: "image/png" })).toBe(1_600)
        expect(RequestBudget.estimateMediaPartTokens({ type: "file", mime: "application/pdf" })).toBe(3_200)
      },
    })
  })

  test("R12-5: CodeIntelTool coerces numeric coordinates, redacts inline base64 payloads, and propagates AbortSignal as LSP $/cancelRequest", async () => {
    await using project = await memoryProject("r12-code-intel")
    const fakeServerPath = path.join(project.path, "mock-lsp.mjs")
    const cancelLogPath = path.join(project.path, "cancel-log.json")
    const samplePath = path.join(project.path, "sample.ts")
    const bigBase64 = "A".repeat(400)
    await fs.writeFile(samplePath, "export const answer = 42\n", "utf8")
    await fs.writeFile(
      fakeServerPath,
      [
        `import fs from "node:fs"`,
        `let buf = Buffer.alloc(0)`,
        `function send(msg) {`,
        `  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...msg }), "utf8")`,
        `  process.stdout.write(Buffer.concat([Buffer.from("Content-Length: " + body.length + "\\r\\n\\r\\n", "ascii"), body]))`,
        `}`,
        `process.stdin.on("data", (chunk) => {`,
        `  buf = Buffer.concat([buf, chunk])`,
        `  while (true) {`,
        `    const sep = buf.indexOf("\\r\\n\\r\\n")`,
        `    if (sep === -1) return`,
        `    const m = /content-length:\\s*(\\d+)/i.exec(buf.subarray(0, sep).toString("ascii"))`,
        `    if (!m) { buf = buf.subarray(sep + 4); continue }`,
        `    const len = Number(m[1])`,
        `    if (buf.length < sep + 4 + len) return`,
        `    const msg = JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString("utf8"))`,
        `    buf = buf.subarray(sep + 4 + len)`,
        `    if (msg.method === "initialize") send({ id: msg.id, result: { capabilities: { hoverProvider: true, definitionProvider: true } } })`,
        `    else if (msg.method === "textDocument/hover") send({ id: msg.id, result: { contents: "preview data:image/png;base64,${bigBase64}" } })`,
        `    else if (msg.method === "$/cancelRequest") fs.writeFileSync(${JSON.stringify(cancelLogPath)}, JSON.stringify(msg.params))`,
        `    else if (msg.method === "shutdown") send({ id: msg.id, result: null })`,
        `    else if (msg.method === "exit") process.exit(0)`,
        `  }`,
        `})`,
      ].join("\n"),
      "utf8",
    )

    const nodeBin = Bun.which("node")
    if (!nodeBin) throw new Error("Node runtime required for mock LSP server test")
    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({
        lsp: {
          servers: {
            mock: {
              command: [nodeBin, fakeServerPath],
              extensions: [".ts"],
            },
          },
        },
      }),
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R12 CodeIntel" })
        const tool = await CodeIntelTool.init()
        const coerced = tool.parameters.parse({
          action: "hover",
          filePath: samplePath,
          line: "1",
          character: "14",
        })
        expect(coerced.line).toBe(1)
        expect(coerced.character).toBe(14)

        const hoverRes = await tool.execute(coerced, {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: await conversationAuthority(session.id),
          executionSurface: Tool.executionSurface(["code_intel"], []),
        })
        expect(hoverRes.output).toContain("inline_binary_omitted(kind=data_url")
        expect(hoverRes.output).toContain("media=image/png")
        expect(hoverRes.output).toContain("Action: hover")

        // Verify in-flight abort rejects promptly and sends standard LSP $/cancelRequest
        const controller = new AbortController()
        const pendingDef = tool.execute(
          { action: "definition", filePath: samplePath, line: 1, character: 14 },
          {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: controller.signal,
            messages: [],
            metadata() {},
            executionAuthority: await conversationAuthority(session.id),
            executionSurface: Tool.executionSurface(["code_intel"], []),
          },
        )
        setTimeout(() => controller.abort(new Error("user cancelled LSP")), 60)
        await expect(pendingDef).rejects.toThrow("user cancelled LSP")

        // Give child server a brief moment to flush the cancel log file
        let cancelPayload: string | undefined
        for (let attempt = 0; attempt < 20; attempt += 1) {
          cancelPayload = await fs.readFile(cancelLogPath, "utf8").catch(() => undefined)
          if (cancelPayload) break
          await new Promise((r) => setTimeout(r, 25))
        }
        expect(cancelPayload).toBeDefined()
        expect(typeof (JSON.parse(cancelPayload!) as { id?: unknown }).id).toBe("number")
      },
    })
  })

  test("R12-6 & R12-7: Core tools coerce numeric strings cleanly across Bash, Process, DelegateAgent, CodeIntel & CapabilitySearchInput", async () => {
    await using project = await memoryProject("r12-coercion")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const bash = await BashTool.init()
        const parsedBash = bash.parameters.parse({
          command: "echo hi",
          description: "echo test",
          timeout: "5000",
          leaseTimeout: "60000",
          yield_time_ms: "250",
          cols: "100",
          rows: "30",
        })
        expect(parsedBash.timeout).toBe(5000)
        expect(parsedBash.leaseTimeout).toBe(60000)
        expect(parsedBash.yield_time_ms).toBe(250)
        expect(parsedBash.cols).toBe(100)
        expect(parsedBash.rows).toBe(30)

        const proc = await ProcessTool.init()
        const parsedProcOut = proc.parameters.parse({
          action: "output",
          process_id: "bg_1",
          cursor: "128",
          max_chars: "2048",
          wait_ms: "1500",
        })
        expect(parsedProcOut).toMatchObject({ action: "output", cursor: 128, max_chars: 2048, wait_ms: 1500 })
        for (const cursor of [false, true, null, "", "  ", [], ["1"]]) {
          const result = proc.parameters.safeParse({ action: "output", process_id: "bg_1", cursor })
          expect(result.error?.issues).toMatchObject([{ code: "invalid_type", path: ["cursor"] }])
        }
        expect(proc.parameters.parse({ action: "output", process_id: "bg_1", cursor: 0, wait_ms: "0" }))
          .toMatchObject({ cursor: 0, wait_ms: 0 })

        const parsedProcIn = proc.parameters.parse({
          action: "input",
          process_id: "bg_1",
          input: "hello\n",
          wait_ms: "500",
          max_chars: "1024",
        })
        expect(parsedProcIn).toMatchObject({ action: "input", wait_ms: 500, max_chars: 1024 })

        const delegate = await DelegateAgentTool.init()
        const parsedDelegate = delegate.parameters.parse({
          action: "wait",
          session_id: "ses_child",
          wait_ms: "15000",
        })
        expect(parsedDelegate.wait_ms).toBe(15000)
        const wait = delegate.parameters.safeParse({ action: "wait", session_id: "ses_child", wait_ms: false })
        expect(wait.error?.issues).toMatchObject([{ code: "invalid_type", path: ["wait_ms"] }])

        const parsedCap = CapabilitySearchInput.parse({ queries: ["read"], limit: "3" })
        expect(parsedCap.limit).toBe(3)
        const cap = CapabilitySearchInput.safeParse({ queries: ["read"], limit: [2] })
        expect(cap.error?.issues).toMatchObject([{ code: "invalid_type", path: ["limit"] }])
      },
    })
  })
})
