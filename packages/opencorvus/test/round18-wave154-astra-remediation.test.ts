import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Bus } from "../src/bus"
import { Config } from "../src/config/config"
import { hasDispatchLineageForToolExecution } from "../src/engine/dispatch-lineage"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { Database } from "../src/storage/db"
import { planReplace } from "../src/file/replace-plan"
import { Ripgrep } from "../src/file/ripgrep"
import { Identifier } from "../src/id/id"
import * as TypeScriptService from "../src/lsp/typescript-service"
import { PermissionAuthority } from "../src/permission/authority"
import {
  hasUndecidedStandalonePermissionWait,
  permissionRecoveryDisposition,
} from "../src/permission/authority-continuations"
import { Instance } from "../src/project/instance"
import { splitGlobQuery } from "../src/server/routes/file"
import {
  executePublicSessionPrompt,
  publicSessionExecutionFingerprint,
} from "../src/server/routes/session/execution-replay"
import { Session } from "../src/session"
import { SessionInbox } from "../src/session/inbox"
import { terminalizeRecoveredIncompleteAssistant } from "../src/session/interrupted-assistant-recovery"
import { MessageStore } from "../src/session/message-store"
import { SessionPromptState } from "../src/session/prompt/state"

afterEach(async () => {
  TypeScriptService.disposeAll()
  await SessionPromptState.retireIdleStandbyPrompts()
  await Instance.disposeAll()
})

describe("Round 18 Wave 154 — Astra Slices BU/BV remediation contracts", () => {
  test("BU-01: undecided dispatch_agents permission blocks frontier replay during recovery and retires stale with zero workers", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const root = await Session.create({ kind: "assistant", title: "BU-01 task root" })
        const orchestrator = await Session.create({
          kind: "orchestrator",
          parentID: root.id,
          title: "BU-01 task orchestrator",
        })
        const taskID = Identifier.ascending("task")
        Database.immediateTransaction((db) =>
          db
            .insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: "BU-01 undecided dispatch recovery",
              request: "Inspect seed workspace",
              time_created: Date.now(),
            })
            .run(),
        )
        const task = { id: taskID }
        const userID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: userID,
          sessionID: orchestrator.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "orchestrator",
          model: { providerID: "test", modelID: "test-model" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: orchestrator.id,
          messageID: userID,
          type: "text",
          text: "Dispatch one inspector",
        })
        const assistantID = Identifier.ascending("message")
        await Session.updateMessage({
          id: assistantID,
          sessionID: orchestrator.id,
          role: "assistant",
          author: "orchestrator",
          parentID: userID,
          time: { created: now + 1 },
          modelID: "test-model",
          providerID: "test",
          mode: "orchestrator",
          agent: "orchestrator",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "tool-calls",
        })
        const callID = "call_bu01_undecided_dispatch"
        const toolPartID = Identifier.ascending("part")
        await Session.updatePart({
          id: toolPartID,
          sessionID: orchestrator.id,
          messageID: assistantID,
          type: "tool",
          callID,
          tool: "dispatch_agents",
          state: {
            status: "running",
            input: {
              assignments: [{ agent: "base-researcher", prompt: "inspect README.md" }],
            },
            time: { start: now + 2 },
          },
        })

        let resolveAsked!: (req: PermissionAuthority.Request) => void
        const asked = new Promise<PermissionAuthority.Request>((resolve) => {
          resolveAsked = resolve
        })
        const stopAsked = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
          if (properties.sessionID === orchestrator.id && properties.toolCallID === callID) resolveAsked(properties)
        })
        const pendingAuth = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: orchestrator.id,
            messageID: assistantID,
            toolCallID: callID,
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "dispatch_agents",
            args: {
              assignments: [{ agent: "base-researcher", prompt: "inspect README.md" }],
            },
          },
          async () => undefined,
        ).catch((error) => error)
        const request = await asked
        stopAsked()

        expect(
          permissionRecoveryDisposition({
            projectID: Instance.project.id,
            sessionID: orchestrator.id,
            messageID: assistantID,
            callID,
            tool: "dispatch_agents",
          }),
        ).toBe("blocked")
        expect(
          hasDispatchLineageForToolExecution({
            taskID: task.id,
            toolPartID,
            toolCallID: callID,
            toolName: "dispatch_agents",
          }),
        ).toBe(false)

        const terminalized = await terminalizeRecoveredIncompleteAssistant(orchestrator.id, undefined, [
          { messageID: assistantID, completedAt: now + 10 },
        ])
        expect(terminalized).toBe(true)

        const settledMessage = await MessageStore.get({ sessionID: orchestrator.id, messageID: assistantID })
        expect(settledMessage.info.role === "assistant" && settledMessage.info.time.completed !== undefined).toBe(true)
        const settledTool = settledMessage.parts.find((part) => part.type === "tool" && part.callID === callID)
        expect(settledTool?.type === "tool" && settledTool.state.status).toBe("error")

        const children = await Session.children(orchestrator.id)
        expect(children.length).toBe(0)

        const history = await PermissionAuthority.history(Instance.project.id)
        expect(history.some((ev) => ev.request_id === request.id && ev.event_type === "stale")).toBe(true)
        await pendingAuth
      },
    })
  })

  test("BU-02: direct follow-up during recovered standalone permission wait with empty inbox queues into next_turn and resolves cleanly once settled", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "ask",
          model: "test/test-model",
          enabled_providers: ["test"],
          provider: {
            test: {
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              options: { apiKey: "local-test-key" },
              models: {
                "test-model": {
                  name: "Test Model",
                  limit: { context: 16384, output: 2048 },
                  tool_call: true,
                },
              },
            },
          },
        })
        const session = await Session.create({ kind: "assistant", title: "BU-02 direct follow-up admission" })
        const origUserID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: origUserID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "coding",
          model: { providerID: "test", modelID: "test-model" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: origUserID,
          type: "text",
          text: "original blocked prompt",
        })
        const origAssistantID = Identifier.ascending("message")
        await Session.updateMessage({
          id: origAssistantID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: origUserID,
          time: { created: now + 1 },
          modelID: "test-model",
          providerID: "test",
          mode: "coding",
          agent: "coding",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "tool-calls",
        })
        const callID = "call_bu02_write"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: origAssistantID,
          type: "tool",
          callID,
          tool: "write",
          state: {
            status: "running",
            input: { filePath: "bu02.txt", content: "hi\n" },
            time: { start: now + 2 },
          },
        })
        let resolveAsked!: (req: PermissionAuthority.Request) => void
        const asked = new Promise<PermissionAuthority.Request>((resolve) => {
          resolveAsked = resolve
        })
        const stopAsked = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
          if (properties.sessionID === session.id && properties.toolCallID === callID) resolveAsked(properties)
        })
        const pendingAuth = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: origAssistantID,
            toolCallID: callID,
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "write",
            args: { filePath: "bu02.txt", content: "hi\n" },
          },
          async () => undefined,
        ).catch((error) => error)
        const request = await asked
        stopAsked()

        expect(SessionInbox.hasPending(session.id)).toBe(false)
        expect(hasUndecidedStandalonePermissionWait({ projectID: Instance.project.id, sessionID: session.id })).toBe(
          true,
        )

        const directMessageID = Identifier.ascending("message")
        const fingerprint = publicSessionExecutionFingerprint({
          parts: [{ type: "text", text: "direct follow-up during wait" }],
        })
        const directInput = {
          sessionID: session.id,
          messageID: directMessageID,
          agent: "coding",
          model: { providerID: "test", modelID: "test-model" },
          parts: [{ type: "text" as const, text: "direct follow-up during wait" }],
          extra: {
            publicSessionPromptIdentity: { version: 1, fingerprint },
          },
        }

        // Start direct follow-up AND concurrent same-ID retry while permission is undecided & inbox is empty.
        const directPromise = executePublicSessionPrompt(session.id, directInput)
        const retryPromise = executePublicSessionPrompt(session.id, directInput)

        // Wait briefly for enqueue to commit.
        let queued = SessionInbox.requestOccurrence(session.id, directMessageID)
        for (let i = 0; i < 40 && !queued; i++) {
          await Bun.sleep(25)
          queued = SessionInbox.requestOccurrence(session.id, directMessageID)
        }
        expect(queued?.disposition).toBe("pending")
        expect(SessionInbox.view(session.id).nextTurn.length).toBe(1)

        // Direct input must remain queued in SessionInbox rather than prematurely written to MessageTable ahead of the blocked turn.
        const durableMessagesBeforeDecision = await Session.messages({ sessionID: session.id })
        expect(durableMessagesBeforeDecision.map((m) => m.info.id)).toEqual([origUserID, origAssistantID])

        // Simulate durable settlement of directMessageID's own reply and verify BOTH callers resolve cleanly to it.
        await Session.updateMessage({
          id: directMessageID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: "test", modelID: "test-model" },
        })
        const directReplyID = Identifier.ascending("message")
        await Session.updateMessage({
          id: directReplyID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: directMessageID,
          acceptedInputMessageIDs: [directMessageID],
          time: { created: Date.now(), completed: Date.now() },
          modelID: "test-model",
          providerID: "test",
          mode: "coding",
          agent: "coding",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        })

        const [directReply, retryReply] = await Promise.all([directPromise, retryPromise])
        expect(directReply.info.id).toBe(directReplyID)
        expect(retryReply.info.id).toBe(directReplyID)

        await PermissionAuthority.reply({ requestID: request.id, decision: "deny", actorID: "test-user" })
        await pendingAuth
      },
    })
  })

  test("BV-01 & BV-02: embedded TypeScriptService invalidates transitive extends configs and discovers new .d.ts declarations on single-file reads", async () => {
    await using tmp = await tmpdir({ git: true })
    const basePath = path.join(tmp.path, "base.json")
    const tsconfigPath = path.join(tmp.path, "tsconfig.json")
    const strictPath = path.join(tmp.path, "strict.ts")
    const usePath = path.join(tmp.path, "use.ts")
    const extraDtsPath = path.join(tmp.path, "extra.d.ts")

    await fs.writeFile(basePath, JSON.stringify({ compilerOptions: { strictNullChecks: false } }, null, 2))
    await fs.writeFile(tsconfigPath, JSON.stringify({ extends: "./base.json", include: ["*.ts"] }, null, 2))
    await fs.writeFile(strictPath, "export const count: number = null;\n")
    await fs.writeFile(usePath, "export const out = BVExtra;\n")

    // BV-01 warm with strictNullChecks: false -> 0 errors.
    expect(TypeScriptService.documentDiagnostics(tmp.path, strictPath).length).toBe(0)

    // Flip inherited base.json to strictNullChecks: true without touching tsconfig.json -> immediate TS2322.
    await Bun.sleep(20)
    await fs.writeFile(basePath, JSON.stringify({ compilerOptions: { strictNullChecks: true } }, null, 2))
    const strictErrors = TypeScriptService.documentDiagnostics(tmp.path, strictPath)
    expect(strictErrors.some((diag) => diag.code === 2322)).toBe(true)

    // Flip inherited base.json back to strictNullChecks: false -> immediate 0 errors.
    await Bun.sleep(20)
    await fs.writeFile(basePath, JSON.stringify({ compilerOptions: { strictNullChecks: false } }, null, 2))
    expect(TypeScriptService.documentDiagnostics(tmp.path, strictPath).length).toBe(0)

    // BV-02 warm workspace before extra.d.ts exists -> TS2304 and empty definition.
    const beforeDecl = TypeScriptService.documentDiagnostics(tmp.path, usePath)
    expect(beforeDecl.some((diag) => diag.code === 2304)).toBe(true)
    expect(TypeScriptService.definition(tmp.path, usePath, 1, 21)).toEqual([])

    // Create extra.d.ts directly on disk -> diagnostics, hover, and definition immediately recognize BVExtra without workspaceProblems scan.
    await fs.writeFile(extraDtsPath, "declare const BVExtra: string;\n")
    expect(TypeScriptService.documentDiagnostics(tmp.path, usePath).length).toBe(0)
    const hoverInfo = TypeScriptService.hover(tmp.path, usePath, 1, 21)
    expect(hoverInfo.found).toBe(true)
    expect(hoverInfo.contents).toContain("BVExtra: string")
    const defs = TypeScriptService.definition(tmp.path, usePath, 1, 21)
    expect(defs.some((def) => def.path === "extra.d.ts")).toBe(true)
  })

  test("BV-03: splitGlobQuery preserves bracket character classes with commas and integrates with real ripgrep search and replace-plan", async () => {
    expect(splitGlobQuery("audit[,]bv.txt")).toEqual(["audit[,]bv.txt"])
    expect(splitGlobQuery("[a,b].txt")).toEqual(["[a,b].txt"])
    expect(splitGlobQuery("{a,b}.txt")).toEqual(["{a,b}.txt"])
    expect(splitGlobQuery("a.txt,b.txt")).toEqual(["a.txt", "b.txt"])
    expect(splitGlobQuery("{src/[a,b],lib/[c,d]}.ts,README.md")).toEqual([
      "{src/[a,b],lib/[c,d]}.ts",
      "README.md",
    ])
    expect(splitGlobQuery("src\\a.ts,src\\b.ts")).toEqual(["src\\a.ts", "src\\b.ts"])
    expect(splitGlobQuery("a\\,b.txt,c.txt")).toEqual(["a\\,b.txt", "c.txt"])

    await using tmp = await tmpdir({ git: true })
    const targetFile = path.join(tmp.path, "audit,bv.txt")
    await fs.writeFile(targetFile, "alpha BV_TOKEN omega\n")

    const globs = splitGlobQuery("audit[,]bv.txt")
    const matches = await Ripgrep.searchHost({
      cwd: tmp.path,
      pattern: "BV_TOKEN",
      fixedStrings: true,
      glob: globs,
    })
    expect(matches.length).toBe(1)
    expect(matches[0]?.path.text).toBe("audit,bv.txt")

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const sub = matches[0]!.submatches[0]!
        const plan = await planReplace(
          {
            scope: "matches",
            pattern: "BV_TOKEN",
            replacement: "BV_REPLACED",
            regex: false,
            caseSensitive: true,
            glob: "audit[,]bv.txt",
            targets: [
              {
                path: "audit,bv.txt",
                matches: [
                  {
                    lineNumber: matches[0]!.line_number,
                    startByte: sub.start,
                    endByte: sub.end,
                    text: sub.match.text,
                  },
                ],
                excludedLines: [],
              },
            ],
          },
          tmp.path,
          globs,
        )
        expect(plan.files.length).toBe(1)
        expect(plan.files[0]?.path).toBe("audit,bv.txt")
        expect(plan.files[0]?.nextContent).toBe("alpha BV_REPLACED omega\n")
      },
    })
  })
})
