import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import yargs from "yargs"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { Session } from "../src/session"
import { EngineService } from "../src/task-api"
import { SessionInbox } from "../src/session/inbox"
import { SessionInboxRunner } from "../src/session/inbox-runner"
import { Config } from "../src/config/config"
import { Auth } from "../src/auth"
import http from "node:http"
import { rewindTask, clearRewindCursor } from "../src/engine/rewind"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { MessageStore } from "../src/session/message-store"
import { Identifier } from "../src/id/id"
import { Database, eq } from "../src/storage/db"
import { createProcessorToolState } from "../src/session/processor-tool-state"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { Snapshot } from "../src/snapshot"
import * as TypeScriptService from "../src/lsp/typescript-service"
import { DeclarativeHookEntrySchema } from "../src/hooks/matcher"
import { MissionCommand } from "../src/cli/cmd/mission"
import { parseQuestionAnswers, QuestionCommand } from "../src/cli/cmd/question"
import { parseCliPositiveInt } from "../src/cli/cmd/attach-options"
import { turnOptions } from "../src/cli/run-options"
import { assertValidCliBooleanFlags } from "../src/cli/run-error"
import { UsageStats } from "../src/usage"
import { ArtifactSpace } from "../src/artifact-space"
import { AcpPromptAgent } from "../src/acp/agent-prompt"
import { RequestError } from "@agentclientprotocol/sdk"

describe("Round 13 Astra Slices BA–BB positive contract suite", () => {
  test("BA-01: snapshot patch publication filters to checkpoint-owned files and ignores concurrent foreign writes on denied turns", async () => {
    await using project = await tmpdir({ git: true, config: { snapshot: true } })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const deniedSession = await Session.create({ kind: "assistant", title: "BA-01 Denied" })
        const writerSession = await Session.create({ kind: "assistant", title: "BA-01 Writer" })
        const userMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          role: "user",
          author: "user",
          sessionID: deniedSession.id,
          agent: "chat",
          model: { providerID: "test", modelID: "model" },
          time: { created: Date.now() },
        })
        const assistantMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          role: "assistant",
          author: "assistant",
          sessionID: deniedSession.id,
          parentID: userMsg.id,
          agent: "chat",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: "model",
          providerID: "test",
          time: { created: Date.now() },
        })
        if (assistantMsg.role !== "assistant") throw new Error("Expected the persisted assistant message")

        const abort = new AbortController()
        const state = createProcessorToolState({
          assistantMessage: assistantMsg,
          sessionID: deniedSession.id,
          model: {
            id: "model",
            providerID: "test",
            api: { id: "model", url: "http://127.0.0.1:9", npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" },
            name: "Model",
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
            limit: { context: 128000, output: 8192 },
            status: "active",
            options: {},
            headers: {},
            release_date: "2026-01-01",
          },
          abort: abort.signal,
          promptGenerationOwner: abort.signal,
        })

        const monitor = state.beginToolBatch(10_000)
        // Simulate write tool pre-observation followed by concurrent foreign session file creation and permission denial.
        await state.observeWorkspaceAccess("write", { filePath: path.join(project.path, "REW3.txt"), content: "denied" })
        const foreignPath = path.join(project.path, "REW4.txt")
        await fs.writeFile(foreignPath, "foreign writer payload", "utf8")
        const deniedErr = new Error("Permission rejected")
        deniedErr.name = "PermissionRejectedError"
        state.recordWorkspaceToolOutcome("write", { filePath: path.join(project.path, "REW3.txt") }, "error", deniedErr)
        state.endToolBatch(monitor)
        await state.captureStepEnd()

        const publishedDenied = await state.publishSnapshotPatch()
        expect(publishedDenied).toBe(false)

        // Now verify an approved write with a recorded FileCheckpoint publishes ONLY its own owned file, excluding REW4.txt.
        const ownedPath = path.join(project.path, "OWNED.txt")
        const monitor2 = state.beginToolBatch(10_000)
        await state.observeWorkspaceAccess("write", { filePath: ownedPath, content: "owned payload" })
        await fs.writeFile(ownedPath, "owned payload", "utf8")
        await fs.writeFile(path.join(project.path, "FOREIGN2.txt"), "other writer", "utf8")
        await FileCheckpoints.recordCommitted({
          sessionID: deniedSession.id,
          messageID: assistantMsg.id,
          tool: "write",
          files: [
            {
              filePath: ownedPath,
              existedBefore: false,
              ...FileCheckpoints.afterImage(Buffer.from("owned payload", "utf8")),
            },
          ],
        })
        state.recordWorkspaceToolOutcome("write", { filePath: ownedPath }, "completed")
        state.endToolBatch(monitor2)
        await state.captureStepEnd()

        const publishedOwned = await state.publishSnapshotPatch()
        expect(publishedOwned).toBe(true)
        const stored = await MessageStore.get({ sessionID: deniedSession.id, messageID: assistantMsg.id })
        const patchParts = stored.parts.filter((part) => part.type === "patch")
        expect(patchParts.length).toBe(1)
        expect(patchParts[0]!.files).toEqual(["OWNED.txt"])
        expect(writerSession.id).toBeTruthy()
      },
    })
  })

  test("BA-02 & BA-06: deleting a Task retires its owned session tree and clearing a Task rewind excludes 0-cursor clears from rewindCount", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "BA-02 Task Root" })
        const child = await Session.create({ kind: "delegated-worker", parentID: root.id, title: "BA-02 Child" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.use((db) =>
          db
            .insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              title: "BA-02 Task",
              request: "Verify BA-02 & BA-06",
              product_pillar: "code",
              time_created: now,
            })
            .run(),
        )

        const msg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          role: "user",
          author: "user",
          sessionID: root.id,
          agent: "orchestrator",
          model: { providerID: "test", modelID: "model" },
          time: { created: now + 10 },
        })

        // BA-06: rewind -> clear -> rewind reports 1 then 2 (not 1 then 3)
        const r1 = await rewindTask({ taskID, anchor: { kind: "message", sessionID: root.id, messageID: msg.id } })
        expect(r1.rewindCount).toBe(1)
        await clearRewindCursor(taskID)
        const r2 = await rewindTask({ taskID, anchor: { kind: "message", sessionID: root.id, messageID: msg.id } })
        expect(r2.rewindCount).toBe(2)

        // BA-02: deleting the Task retires both root and child sessions from active list & PATCH mutations
        const deleted = await EngineService.deleteTask(taskID, {
          projectID: Instance.project.id,
          origin: {
            actor: "user",
            source: "task.delete",
            requestID: `${taskID}:del`,
            surface: "api",
            reason: "BA-02 test delete",
          },
        })
        expect(deleted).toBe(true)

        const app = Server.App()
        const listRes = await app.request(
          `/session?search=${encodeURIComponent("BA-02")}&archived=false`,
          { headers: { "x-opencorvus-directory": project.path } },
        )
        expect(listRes.status).toBe(200)
        const listBody = (await listRes.json()) as Array<{ id: string }>
        expect(listBody).toEqual([])

        const patchChild = await app.request(`/session/${child.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "x-opencorvus-directory": project.path },
          body: JSON.stringify({ title: "edited after delete" }),
        })
        expect(patchChild.status).toBe(404)
      },
    })
  })

  test("BA-03: synchronous POST /session/:id/message queues behind already-parked inbox items in strict FIFO order", async () => {
    const seenTexts: string[] = []
    const mockServer = http.createServer((req, res) => {
      if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
        res.writeHead(404)
        res.end("not found")
        return
      }
      let raw = ""
      req.on("data", (c) => (raw += c))
      req.on("end", () => {
        const body = JSON.parse(raw) as { messages?: Array<{ role: string; content: unknown }> }
        const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")
        const text = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "")
        if (/^BA03_OB[123]$/.test(text.trim())) seenTexts.push(text.trim())
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ba03",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "ba03-model",
            choices: [{ index: 0, delta: { role: "assistant", content: `ACK ${text.trim()}` }, finish_reason: null }],
          })}\n\n`,
        )
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-ba03",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "ba03-model",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          })}\n\n`,
        )
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })
    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve))
    const addr = mockServer.address()
    const port = typeof addr === "object" && addr ? addr.port : 0
    const baseURL = `http://127.0.0.1:${port}/v1`

    try {
      await Auth.set("ba03mock", { type: "api", key: "sk-ba03-mock" })
      await Config.updateGlobalPatch({
        model: "ba03mock/ba03-model",
        small_model: "ba03mock/ba03-model",
        provider: {
          ba03mock: {
            name: "BA03 Mock",
            npm: "@ai-sdk/openai-compatible",
            api: baseURL,
            options: { baseURL },
            models: {
              "ba03-model": {
                name: "BA03 Model",
                tool_call: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 128000, output: 4096 },
              },
            },
          },
        },
      })

      await using project = await tmpdir({ git: true })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "BA-03 FIFO" })
          // Enqueue two items without waking (simulating a parked queue after Stop)
          SessionInbox.enqueue(
            { sessionID: session.id, lane: "next_turn", requestID: "req_ob1", parts: [{ type: "text", text: "BA03_OB1" }] },
            { wakeup: false },
          )
          SessionInbox.enqueue(
            { sessionID: session.id, lane: "next_turn", requestID: "req_ob2", parts: [{ type: "text", text: "BA03_OB2" }] },
            { wakeup: false },
          )
          expect(SessionInbox.view(session.id).parked).toBe(true)

          const msgID = Identifier.ascending("message")
          const app = Server.App()
          const res = await app.request(`/session/${session.id}/message`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-opencorvus-directory": project.path },
            body: JSON.stringify({ messageID: msgID, parts: [{ type: "text", text: "BA03_OB3" }] }),
          })
          expect(res.status).toBe(200)
          const reply = (await res.json()) as { info: { parentID: string } }
          expect(reply.info.parentID).toBe(msgID)
          expect(seenTexts).toEqual(["BA03_OB1", "BA03_OB2", "BA03_OB3"])
        },
      })
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()))
    }
  }, 25000)

  test("BA-04 & BA-05: TypeScript LSP resolves configured sibling files on first call and reports true scope totalErrors independent of limit", async () => {
    await using project = await tmpdir({ git: true })
    await fs.writeFile(
      path.join(project.path, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { noEmit: true, strict: true, types: [] }, include: ["*.ts"] }),
      "utf8",
    )
    await fs.writeFile(path.join(project.path, "shared.ts"), "const baShared = 7\n", "utf8")
    await fs.writeFile(path.join(project.path, "symbols.ts"), "const baUse: string = baShared\n", "utf8")
    await fs.writeFile(
      path.join(project.path, "errors.ts"),
      'export const a: number = "bad"\nexport const b: boolean = "bad"\n',
      "utf8",
    )
    await fs.writeFile(path.join(project.path, "sample.ts"), "export const item: string = 'ok'\n", "utf8")

    try {
      // BA-04: First diagnostics/definition/hover call sees shared.ts without prior workspace scan!
      const firstDiag = TypeScriptService.diagnostics(project.path, path.join(project.path, "symbols.ts"))
      expect(firstDiag.map((d) => d.code)).toEqual([2322])

      const firstDef = TypeScriptService.definition(project.path, path.join(project.path, "symbols.ts"), 1, 25)
      expect(firstDef.length).toBe(1)
      expect(firstDef[0]!.path).toBe("shared.ts")

      const firstHover = TypeScriptService.hover(project.path, path.join(project.path, "symbols.ts"), 1, 25)
      expect(firstHover.found).toBe(true)
      expect(firstHover.contents).toContain("const baShared: 7")

      // BA-05: Requested paths scope cleanly and limit=1 preserves full totalErrors count
      const cleanSample = await TypeScriptService.workspaceProblems(project.path, {
        paths: [path.join(project.path, "sample.ts")],
      })
      expect(cleanSample.files).toEqual([])
      expect(cleanSample.totalErrors).toBe(0)

      const limitedErrors = await TypeScriptService.workspaceProblems(project.path, {
        paths: [path.join(project.path, "errors.ts")],
        limit: 1,
      })
      expect(limitedErrors.files.length).toBe(1)
      expect(limitedErrors.files[0]!.diagnostics.length).toBe(1)
      expect(limitedErrors.files[0]!.errors).toBe(2)
      expect(limitedErrors.totalErrors).toBe(2)

      const fullWorkspace = await TypeScriptService.workspaceProblems(project.path, { limit: 1 })
      expect(fullWorkspace.totalErrors).toBe(3)
      expect(fullWorkspace.files.reduce((sum, f) => sum + f.diagnostics.length, 0)).toBe(1)
    } finally {
      TypeScriptService.disposeWorkspace(project.path)
    }
  })

  test("BA-07: scoped POST /session/:id/abort rejects incompatible clearInbox: true with HTTP 400", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BA-07 Abort Scope" })
        const app = Server.App()
        const res = await app.request(`/session/${session.id}/abort`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-opencorvus-directory": project.path },
          body: JSON.stringify({
            expectedInputMessageID: Identifier.ascending("message"),
            clearInbox: true,
          }),
        })
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(JSON.stringify(body)).toContain("clearInbox")
      },
    })
  })

  test("BB-01, BB-04, BB-05: CLI rejects repeated --answers, repeated --timeout/--max-turns=1, and invalid/conflicting --archived", async () => {
    // BB-01: repeated --answers fails locally before JSON.parse
    expect(() => parseQuestionAnswers(["[[\"A\"", "\"B\"]]"])).toThrow(/one non-empty JSON string/i)
    let questionErr: unknown
    try {
      await yargs(["question", "reply", "que_test", "--answers", '[["A"', "--answers", '"B"]]'])
        .command(QuestionCommand)
        .exitProcess(false)
        .fail((_msg, err) => {
          throw err ?? new Error(_msg)
        })
        .parseAsync()
    } catch (err) {
      questionErr = err
    }
    expect(questionErr).toBeInstanceOf(Error)
    expect(String(questionErr)).toContain("--answers")

    // BB-04: repeated --timeout 150 --timeout 1 and --max-turns 1 --max-turns 1 fail cleanly (no increment to 151 / 2)
    expect(parseCliPositiveInt("150", "--timeout")).toBe(150)
    expect(() => parseCliPositiveInt(["150", "1"], "--timeout")).toThrow(/only be specified once/i)
    let runErr: unknown
    try {
      await yargs(["--timeout", "150", "--timeout", "1"])
        .options(turnOptions)
        .exitProcess(false)
        .fail((_msg, err) => {
          throw err ?? new Error(_msg)
        })
        .parseAsync()
    } catch (err) {
      runErr = err
    }
    expect(runErr).toBeInstanceOf(Error)
    expect(String(runErr)).toContain("--timeout")

    let maxTurnsErr: unknown
    try {
      await yargs(["--max-turns", "1", "--max-turns", "1"])
        .options(turnOptions)
        .exitProcess(false)
        .fail((_msg, err) => {
          throw err ?? new Error(_msg)
        })
        .parseAsync()
    } catch (err) {
      maxTurnsErr = err
    }
    expect(maxTurnsErr).toBeInstanceOf(Error)
    expect(String(maxTurnsErr)).toContain("--max-turns")

    // BB-05: --archived validates strictly against true/false and rejects contradictions
    expect(() => assertValidCliBooleanFlags(["mission", "list", "--archived=garbage"])).toThrow(/Invalid --archived/)
    expect(() => assertValidCliBooleanFlags(["mission", "list", "--archived=1"])).toThrow(/Invalid --archived/)
    expect(() => assertValidCliBooleanFlags(["mission", "list", "--archived", "--no-archived"])).toThrow(/Conflicting --archived/)
    const requests: Array<{ path: string; archived: string | null }> = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        requests.push({ path: url.pathname, archived: url.searchParams.get("archived") })
        return Response.json([])
      },
    })
    try {
      for (const archived of [true, false]) {
        const args = ["mission", "list", `--archived=${archived}`, "--url", server.url.origin, "--format", "json"]
        assertValidCliBooleanFlags(args)
        const parsed = await yargs(args).command(MissionCommand).exitProcess(false).strict().parseAsync()
        expect(parsed.archived).toBe(archived)
      }
      expect(requests).toEqual([
        { path: "/mission", archived: "true" },
        { path: "/mission", archived: "false" },
      ])
    } finally {
      await server.stop(true)
    }
  })

  test("BB-02, BB-03, BB-07, BB-08: whitespace hook command rejected, blank Space selectors return 400, RSI events query is strict, Usage rejects numeric offsets", async () => {
    // BB-02: whitespace-only fail_closed hook command rejected by schema
    const blankHook = DeclarativeHookEntrySchema.safeParse({ command: "   ", fail_closed: true })
    expect(blankHook.error?.issues).toContainEqual({
      code: "custom", path: ["command"], message: "command hook requires a non-empty 'command' field",
    })
    const validHook = DeclarativeHookEntrySchema.parse({ command: "  echo ok", fail_closed: true })
    expect(validHook.command).toBe("  echo ok")

    // BB-03: blank Artifact Space scope selectors return 400 on both list and detail routes
    const app = Server.App()
    const spaceBlankProj = await app.request("/space/artifacts?projectID=%20%20")
    expect(spaceBlankProj.status).toBe(400)
    const spaceBlankDir = await app.request("/space/artifacts?directory=%20")
    expect(spaceBlankDir.status).toBe(400)
    const spaceDetailBlankProj = await app.request("/space/artifacts/ia%3Ases_test%3Aart_test?projectID=%20")
    expect(spaceDetailBlankProj.status).toBe(400)
    expect(ArtifactSpace.list({ projectID: "   " }).items).toEqual([])

    // BB-07: RSI events rejects misspelled query keys like projectId or cursor with HTTP 400
    const rsiMisspelledProj = await app.request("/global/rsi/events?projectId=prj_test")
    expect(rsiMisspelledProj.status).toBe(400)
    const rsiMisspelledCursor = await app.request("/global/rsi/events?limit=1&cursor=1")
    expect(rsiMisspelledCursor.status).toBe(400)
    const rsiValid = await app.request("/global/rsi/events?limit=1")
    expect(rsiValid.status).toBe(200)

    // BB-08: Usage rejects fixed numeric offsets while keeping named IANA zones & Etc/GMT
    expect(UsageStats.isValidNamedIanaTimeZone("+23:59")).toBe(false)
    expect(UsageStats.isValidNamedIanaTimeZone("+0530")).toBe(false)
    expect(UsageStats.isValidNamedIanaTimeZone("-04:00")).toBe(false)
    expect(UsageStats.isValidNamedIanaTimeZone("UTC")).toBe(true)
    expect(UsageStats.isValidNamedIanaTimeZone("America/New_York")).toBe(true)
    expect(UsageStats.isValidNamedIanaTimeZone("Etc/GMT+12")).toBe(true)

    const usageOffset = await app.request("/global/usage?period=day&timeZone=%2B23:59")
    expect(usageOffset.status).toBe(400)
    const usageNamed = await app.request("/global/usage?period=day&timeZone=Etc%2FGMT%2B12")
    expect(usageNamed.status).toBe(200)
  })

  test("BB-06: ACP embedded resource with invalid base64 throws JSON-RPC -32602 Invalid params", async () => {
    class ProbeAcpAgent extends AcpPromptAgent {
      protected override async loadPrimarySurface(): Promise<never> {
        throw new Error("should fail validation before surface load")
      }
    }
    const agent = Object.create(ProbeAcpAgent.prototype) as ProbeAcpAgent
    Object.assign(agent as unknown as Record<string, unknown>, {
      prompts: new Map(),
      eventAbort: new AbortController(),
    })

    let caught: unknown
    try {
      await agent.prompt({
        sessionId: Identifier.ascending("session"),
        prompt: [{ type: "resource", resource: { uri: "file:///bb", blob: "***" } }],
      })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(RequestError)
    expect((caught as RequestError).code).toBe(-32602)
    expect((caught as RequestError).message).toContain("Invalid params")
  })
})
