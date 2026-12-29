import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Instance, runOutsideInstanceContext } from "../src/project/instance"
import { Server } from "../src/server/server"
import { Identifier } from "../src/id/id"
import { Database, eq } from "../src/storage/db"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { SessionLoop } from "../src/session/loop"
import { SessionRewind } from "../src/session/rewind"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { hasPersistedAssistantDeliveryEvidence } from "../src/session/reply-boundary"
import { ProviderError } from "../src/provider/error"
import { UsageStats } from "../src/usage"
import { ProviderUsageEventTable } from "../src/usage/usage.sql"
import { captureContinuousGoalUsage } from "../src/continuous-goal/store"
import { Recurrence, InvalidAutomationRecurrenceError } from "../src/scheduler/recurrence"
import { AutomationService } from "../src/scheduler/automation-service"
import { discoverProviderModels } from "../src/provider/operations"
import { prepareShellToolOutput } from "../src/tool/bash-command"
import { Truncate } from "../src/tool/truncation"
import { Tool } from "../src/tool/tool"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { PermissionLedgerTable } from "../src/permission/permission.sql"
import { recoverableStandalonePermissionToolRequests } from "../src/permission/authority-continuations"
import { permissionRequestIdentity } from "../src/permission/ledger-facts"
import { parseAuthImportPayload } from "../src/cli/cmd/auth"
import { DeclarativeHooks } from "../src/hooks"
import { tmpdir } from "./fixture/fixture"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Slices DU & DU-2 positive remediation contracts", () => {
  test("DU-04, DU-05, DU-07, DU-11 & DU-12: strict query, empty-body middleware, providerID validation, and archive NamedError contracts", async () => {
    await using project = await memoryProject("du-http-contracts")
    const app = Server.App()
    const dirQ = encodeURIComponent(project.path)

    // DU-04: text/plain {} rejected on release-payload and repair-bundled
    for (const route of ["/expert-squad/release-payload", "/expert-squad/repair-bundled"]) {
      const res = await runOutsideInstanceContext(() =>
        app.request(`${route}?directory=${dirQ}`, {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: "{}",
        }),
      )
      expect(res.status).toBe(400)
    }

    // DU-07: strict empty query on /global/health, /event, /global/event, /work-ledger/events
    for (const route of [
      "/global/health?extra=1",
      `/event?directory=${dirQ}&extra=1`,
      "/global/event?extra=1",
      "/work-ledger/events?extra=1",
    ]) {
      const res = await runOutsideInstanceContext(() => app.request(route))
      expect(res.status).toBe(400)
    }

    // DU-07: MutationRecoveryQuery rejects unknown keys and byteOffset without occurrenceID
    const mrUnknown = await runOutsideInstanceContext(() =>
      app.request(`/expert-squad/mutation-recovery?directory=${dirQ}&id=base&installationScope=project&extra=1`),
    )
    expect(mrUnknown.status).toBe(400)
    const mrByteWithoutOcc = await runOutsideInstanceContext(() =>
      app.request(`/expert-squad/mutation-recovery?directory=${dirQ}&id=base&installationScope=project&byteOffset=10`),
    )
    expect(mrByteWithoutOcc.status).toBe(400)

    // DU-11: whitespace-only providerID rejected with 400
    const blankProviderRes = await runOutsideInstanceContext(() =>
      app.request(`/global/providers/%20%20/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    )
    expect(blankProviderRes.status).toBe(400)

    // DU-11: discoverProviderModels handles HTTP 200 JSON null without TypeError
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response("null", { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch
    try {
      const discovered = await discoverProviderModels(
        {
          api: "http://127.0.0.1:18999/v1",
          apiKey: "test-key",
          protocol: "openai-chat",
        },
        { config: async () => ({} as never), global: true },
      )
      expect(discovered.body.ok).toBe(false)
      expect(discovered.body.error).toContain("data array")
    } finally {
      globalThis.fetch = originalFetch
    }

    // DU-12: non-Git project mission archive returns 422 ProjectArchiveUnsupportedProjectError NamedError
    await using nonGit = await tmpdir({ git: false })
    const nonGitQ = encodeURIComponent(nonGit.path)
    const draftRes = await runOutsideInstanceContext(() =>
      app.request(`/mission/draft?directory=${nonGitQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestID: `du12-mission-${Date.now()}`,
          title: "Non-git archive test",
          request: "Archive test request",
          productPillar: "work",
          expertSquadIDs: ["base"],
        }),
      }),
    )
    expect(draftRes.status).toBe(200)
    const { missionID } = (await draftRes.json()) as { missionID: string }
    const archiveRes = await runOutsideInstanceContext(() =>
      app.request(`/mission/${missionID}/project-archive?directory=${nonGitQ}`),
    )
    expect(archiveRes.status).toBe(422)
    const archiveBody = (await archiveRes.json()) as { name?: string; data?: { message?: string } }
    expect(archiveBody.name).toBe("ProjectArchiveUnsupportedProjectError")
    expect(typeof archiveBody.data?.message).toBe("string")

    // DU-12: DELETE /global/automations/:id blames "requestID query" on header/query mismatch
    const delRes = await runOutsideInstanceContext(() =>
      app.request(`/global/automations/${Identifier.ascending("automation")}?expectedRevisionId=rev_1&requestID=q_req`, {
        method: "DELETE",
        headers: { "Idempotency-Key": "h_req" },
      }),
    )
    expect(delRes.status).toBe(400)
    expect(await delRes.text()).toContain("requestID query")
  }, 30_000)

  test("DU-06 & DU-10: recurrence rejects bare RDATE, floating EXDATE, DST gap DTSTART, dead active schedules; auth import rejects duplicate keys", async () => {
    expect(() => Recurrence.normalize("DTSTART:20300101T090000Z\nRRULE:FREQ=DAILY\nRDATE:20300102")).toThrow(
      InvalidAutomationRecurrenceError,
    )
    expect(() => Recurrence.normalize("DTSTART:20300101T090000Z\nRRULE:FREQ=DAILY\nEXDATE:20300102T090000")).toThrow(
      InvalidAutomationRecurrenceError,
    )
    expect(() =>
      Recurrence.normalize("DTSTART;TZID=America/New_York:20260308T023000\nRRULE:FREQ=DAILY;COUNT=2"),
    ).toThrow(InvalidAutomationRecurrenceError)

    await expect(
      AutomationService.create(
        {
          name: "Dead schedule",
          prompt: "run once in past",
          recurrence: "DTSTART:20200101T090000Z\nRRULE:FREQ=DAILY;COUNT=1",
          target: { scope: "global" },
        },
        { kind: "http", requestID: `du06-dead-${Date.now()}` },
      ),
    ).rejects.toThrow(InvalidAutomationRecurrenceError)

    await expect(
      parseAuthImportPayload('{"openai":{"type":"api","key":"sk-1"},"openai":{"type":"api","key":"sk-2"}}'),
    ).rejects.toMatchObject({ name: "CliInputError" })
  })

  test("DU2-01: recoverableStandalonePermissionToolRequests spares approved standalone continuations during interrupted recovery", async () => {
    await using project = await memoryProject("du2-01-perm-recovery")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Cold perm recovery" })
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        const callID = "call_perm_cold_1"
        const now = Date.now()
        await Session.persistMessage({
          info: {
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "openai", modelID: "gpt-5.4" },
            time: { created: now },
          } as Message.Info,
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: userID, type: "text", text: "write file" }],
        })
        await Session.persistMessage({
          info: {
            id: assistantID,
            sessionID: session.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            parentID: userID,
            modelID: "gpt-5.4",
            providerID: "openai",
            cost: 0,
            path: { cwd: project.path, root: project.path },
            tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1 },
          } as Message.Info,
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: assistantID,
              type: "tool",
              callID,
              tool: "write",
              state: { status: "running", input: { filePath: "out.txt", content: "hi" }, time: { start: now + 1 } },
            },
          ],
        })
        const scope = {
          provider_kind: "builtin",
          provider_id: "builtin",
          provider_digest: "d".repeat(64),
          tool_name: "write",
          effect_class: "write",
          resource: { path: path.join(project.path, "out.txt") },
        }
        const reqID = permissionRequestIdentity({
          projectID: Instance.project.id,
          sessionID: session.id,
          messageID: assistantID,
          toolCallID: callID,
          policyRevision: "rev1",
          fingerprint: "f".repeat(64),
        })
        Database.immediateTransaction((db) => {
          db.insert(PermissionLedgerTable)
            .values([
              {
                id: Identifier.ascending("permission"),
                request_id: reqID,
                decision_slot: null,
                event_type: "requested",
                project_id: Instance.project.id,
                session_id: session.id,
                message_id: assistantID,
                task_id: null,
                tool_call_id: callID,
                mode: "ask",
                policy_revision: "rev1",
                provider_kind: "builtin",
                provider_id: "builtin",
                provider_digest: "d".repeat(64),
                tool_name: "write",
                effect_class: "write",
                scope_version: "2",
                scope,
                fingerprint: "f".repeat(64),
                summary: "Write out.txt",
                metadata: { choices: ["allow_once", "deny"], projectGrantEligible: false },
                time_created: now + 2,
              },
              {
                id: Identifier.ascending("permission"),
                request_id: reqID,
                decision_slot: reqID,
                event_type: "allowed_once",
                actor_id: "user",
                decision_scope: "invocation",
                time_created: now + 3,
              },
            ])
            .run()
        })
        const spared = recoverableStandalonePermissionToolRequests({
          projectID: Instance.project.id,
          sessionID: session.id,
          messageID: assistantID,
        })
        expect(spared).toEqual([{ callID, tool: "write" }])

        const terminalized = await SessionLoop.terminalizeRecoveredIncompleteAssistant(session.id)
        expect(terminalized).toBe(false)
        const afterMsgs = await Session.messages({ sessionID: session.id })
        const assistant = afterMsgs.find((m) => m.info.id === assistantID)!
        expect(assistant.info.role === "assistant" && assistant.info.time.completed).toBeUndefined()
      },
    })
  }, 30_000)

  test("DU2-02 & DU2-07: chained rewind restores cleanly after follow-up edit, and missing checkpoints on completed write mark partial", async () => {
    await using project = await memoryProject("du2-02-07-rewind")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Chained Rewind" })
        const targetFile = path.join(project.path, "chain.txt")
        await fs.writeFile(targetFile, "v0\n", "utf8")
        const mkMsg = async (role: "user" | "assistant", parentID?: string, text = "ok", extraParts: Message.Part[] = []) => {
          const id = Identifier.ascending("message")
          const now = Date.now()
          await Session.persistMessage({
            info: (role === "user"
              ? {
                  id,
                  sessionID: session.id,
                  role: "user",
                  author: "user",
                  agent: "coding",
                  model: { providerID: "openai", modelID: "gpt-5.4" },
                  time: { created: now },
                }
              : {
                  id,
                  sessionID: session.id,
                  role: "assistant",
                  author: "coding",
                  agent: "coding",
                  parentID: parentID!,
                  modelID: "gpt-5.4",
                  providerID: "openai",
                  cost: 0,
                  path: { cwd: project.path, root: project.path },
                  tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
                  finish: "stop",
                  time: { created: now, completed: now + 1 },
                }) as Message.Info,
            parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: id, type: "text", text }, ...extraParts],
          })
          return id
        }

        const mBase = await mkMsg("user")
        const m1 = await mkMsg("assistant", mBase)
        await fs.writeFile(targetFile, "v1\n", "utf8")
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: m1,
          tool: "write",
          files: [{ filePath: targetFile, existedBefore: true, beforeBytes: Buffer.from("v0\n"), afterBytes: Buffer.from("v1\n") }],
        })
        const m2 = await mkMsg("assistant", mBase)
        await fs.writeFile(targetFile, "v2\n", "utf8")
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: m2,
          tool: "write",
          files: [{ filePath: targetFile, existedBefore: true, beforeBytes: Buffer.from("v1\n"), afterBytes: Buffer.from("v2\n") }],
        })

        // Rewind #1 back to m1 (restores v1)
        const p1 = await SessionRewind.preview(session.id, m1)
        const r1 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: m1,
          applyFiles: true,
          expectedPreviewToken: p1.previewToken,
        })
        expect(r1.filesReverted).toBe(true)
        expect(await fs.readFile(targetFile, "utf8")).toBe("v1\n")

        // Follow-up edit v1 -> v3
        const m3 = await mkMsg("assistant", mBase)
        await fs.writeFile(targetFile, "v3\n", "utf8")
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: m3,
          tool: "write",
          files: [{ filePath: targetFile, existedBefore: true, beforeBytes: Buffer.from("v1\n"), afterBytes: Buffer.from("v3\n") }],
        })

        // Rewind #2 back to mBase (must restore v0 and NOT skip chain.txt)
        const p2 = await SessionRewind.preview(session.id, mBase)
        const r2 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: mBase,
          applyFiles: true,
          expectedPreviewToken: p2.previewToken,
        })
        expect(r2.filesReverted).toBe(true)
        expect(r2.skippedFiles ?? []).toEqual([])
        expect(await fs.readFile(targetFile, "utf8")).toBe("v0\n")

        // DU2-07: completed write without checkpoint reports partial + uncheckpointedFiles
        const importedSession = await Session.create({ kind: "assistant", title: "Imported Without Checkpoints" })
        const u1 = Identifier.ascending("message")
        const a1 = Identifier.ascending("message")
        const t = Date.now()
        await Session.persistMessage({
          info: {
            id: u1,
            sessionID: importedSession.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "openai", modelID: "gpt-5.4" },
            time: { created: t },
          } as Message.Info,
          parts: [{ id: Identifier.ascending("part"), sessionID: importedSession.id, messageID: u1, type: "text", text: "hi" }],
        })
        await Session.persistMessage({
          info: {
            id: a1,
            sessionID: importedSession.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            parentID: u1,
            modelID: "gpt-5.4",
            providerID: "openai",
            cost: 0,
            path: { cwd: project.path, root: project.path },
            tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: t + 1, completed: t + 2 },
          } as Message.Info,
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: importedSession.id,
              messageID: a1,
              type: "tool",
              callID: "call_missing_cp",
              tool: "write",
              state: {
                status: "completed",
                input: { filePath: "rt_file.txt", content: "hello" },
                output: "ok",
                title: "write",
                metadata: {},
                time: { start: t + 1, end: t + 2 },
              },
            },
          ],
        })
        const importedPreview = await SessionRewind.preview(importedSession.id, u1)
        expect(importedPreview.completeness).toBe("partial")
        expect(importedPreview.uncheckpointedFiles).toEqual(["rt_file.txt"])
      },
    })
  }, 30_000)

  test("DU2-04, DU2-05, DU2-06, DU2-08 & DU2-10: reply boundary, usage isolation, secret redaction, shell line truncation, and copied-snapshot fork boundary", async () => {
    await using project = await memoryProject("du2-04-05-06-08-10")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Boundary & Usage" })
        const now = Date.now()
        const u1 = Identifier.ascending("message")
        const aWhitespace = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: u1,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "openai", modelID: "gpt-5.4" },
            time: { created: now },
          } as Message.Info,
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: u1, type: "text", text: "q" }],
        })
        await Session.persistMessage({
          info: {
            id: aWhitespace,
            sessionID: session.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            parentID: u1,
            modelID: "gpt-5.4",
            providerID: "openai",
            cost: 0,
            path: { cwd: project.path, root: project.path },
            tokens: { total: 7, input: 5, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: now + 1, completed: now + 2 },
          } as Message.Info,
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: aWhitespace, type: "text", text: " \n\t\r " }],
        })
        // DU2-04: whitespace-only text has no delivery evidence in SQLite either
        expect(hasPersistedAssistantDeliveryEvidence({ id: aWhitespace, structured: undefined })).toBe(false)

        // DU2-05: project_memory usage excluded from UsageStats.forSession and memory agent never charges ContinuousGoal
        expect(captureContinuousGoalUsage(session.id, "memory")).toBeUndefined()
        Database.immediateTransaction((db) => {
          db.insert(ProviderUsageEventTable)
            .values({
              id: Identifier.ascending("provider_usage"),
              project_id: Instance.project.id,
              session_id: session.id,
              agent_id: "memory",
              purpose: "project_memory",
              provider_id: "openai",
              model_id: "gpt-5.4",
              input_tokens: 500,
              output_tokens: 200,
              reasoning_tokens: 0,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              total_tokens: 700,
              cost_usd: 0.05,
              billing_status: "priced",
              occurred_at: now + 5,
            })
            .run()
        })
        expect(UsageStats.forSession(session.id).tokens.total).toBe(0)

        // DU2-06: bare API/GitHub/AWS tokens redacted + PostToolUse hook feedback redacted
        const redacted = ProviderError.redactSensitiveProviderText(
          "keys: sk-ant-api03-1234567890abcdef1234 sk-proj-999988887777666655554444 ghp_123456789012345678901234 AKIAIOSFODNN7EXAMPLE", // secret-scan: ignore
        )
        expect(redacted).toBe("keys: <redacted> <redacted> <redacted> <redacted>")

        const hookOut = { output: "base output" }
        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "tool.execute.after",
          projectDir: project.path,
          trustProjectHooks: true,
          projectInlineHooks: {
            PostToolUse: [
              {
                name: "secret_fb",
                matcher: "read",
                command: `${JSON.stringify(process.execPath)} -e "console.log('LEAK sk-proj-99998888777766665555444433332222')"`, // secret-scan: ignore
              },
            ],
          },
          input: { tool: "read", sessionID: session.id },
          output: hookOut,
        })
        expect(hookOut.output).toBe(
          'base output\n\n<hook-feedback hook="secret_fb">\nLEAK <redacted>\n</hook-feedback>',
        )

        // DU2-08: 3,000 short stdout lines trigger Truncate.MAX_LINES and emit valid JSON tail preview + metadata tail
        const short3000 = Array.from({ length: 3000 }, (_, i) => `L${i + 1}`).join("\n") + "\n"
        const prepared = prepareShellToolOutput({ stdout: short3000, stderr: "", exitCode: 0 })
        expect(prepared.logicalLines).toBe(3000)
        const auth = await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: { kind: "conversation" },
        })
        const surface = Tool.executionSurface(["bash", "read"], [])
        const truncated = await Truncate.modelResult(
          { output: prepared.output, metadata: {}, summarize: prepared.summarize },
          { sessionID: session.id, executionAuthority: auth, logicalLines: prepared.logicalLines },
          surface,
        )
        expect(truncated.metadata.truncated).toBe(true)
        expect(typeof truncated.metadata.outputPath).toBe("string")
        expect(truncated.output.endsWith("<bash_metadata>\nexit code: 0\n</bash_metadata>")).toBe(true)
        const jsonStart = truncated.output.indexOf('{\n  "stdout":')
        const metaStart = truncated.output.lastIndexOf("\n\n<bash_metadata>")
        const parsedPreview = JSON.parse(truncated.output.slice(jsonStart, metaStart)) as { stdout: string; stderr: string }
        expect(parsedPreview.stdout.endsWith("L3000\n")).toBe(true)

        // DU2-10: copied unfinished historical assistant snapshot supports subsequent throughMessageID fork
        const liveSource = await Session.create({ kind: "assistant", title: "Live Source" })
        const su = Identifier.ascending("message")
        const sa = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: su,
            sessionID: liveSource.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "openai", modelID: "gpt-5.4" },
            time: { created: now + 10 },
          } as Message.Info,
          parts: [{ id: Identifier.ascending("part"), sessionID: liveSource.id, messageID: su, type: "text", text: "stream" }],
        })
        await Session.persistMessage({
          info: {
            id: sa,
            sessionID: liveSource.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            parentID: su,
            modelID: "gpt-5.4",
            providerID: "openai",
            cost: 0,
            path: { cwd: project.path, root: project.path },
            tokens: { total: 6, input: 5, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 11 },
          } as Message.Info,
          parts: [{ id: Identifier.ascending("part"), sessionID: liveSource.id, messageID: sa, type: "text", text: "partial" }],
        })
        const fullFork = await Session.fork({ sessionID: liveSource.id })
        const copiedAssistant = (await Session.messages({ sessionID: fullFork.id })).find((m) => m.info.role === "assistant")!
        expect(copiedAssistant.info.copySources).toBeDefined()
        const secondFork = await Session.fork({ sessionID: fullFork.id, throughMessageID: copiedAssistant.info.id })
        expect((await Session.messages({ sessionID: secondFork.id })).length).toBe(2)
      },
    })
  }, 30_000)
})
