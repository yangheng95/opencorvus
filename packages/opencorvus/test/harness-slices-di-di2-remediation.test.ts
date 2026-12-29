import { afterEach, describe, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { parseConfigPath, assertNoAmbiguousDottedKey, hasConfigPath, readConfigPath } from "@/cli/config-path"
import { ConfigCommand } from "@/cli/cmd/config"
import { exportSession } from "@/cli/execution/export"
import { CapabilityRules } from "@/capability/rules"
import { Config } from "@/config/config"
import { requireTask } from "@/engine"
import { configureTaskIngressRunner } from "@/engine/task-root-ingress-delivery"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { EngineService } from "@/task-api"
import { Identifier } from "@/id/id"
import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { MCP } from "@/mcp"
import { taskOrchestratorSession } from "@/orchestrator/task-session"
import { PermissionAuthority } from "@/permission/authority"
import { readPermissionRequestFacts } from "@/permission/ledger-facts"
import { PermissionLedgerTable, PermissionNestedOwnerTable } from "@/permission/permission.sql"
import { Instance } from "@/project/instance"
import { AutomationService } from "@/scheduler/automation-service"
import {
  AutomationFireFrontierTable,
  AutomationRunReceiptTable,
  AutomationRunTable,
  AutomationTable,
} from "@/scheduler/automation.sql"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionSnapshotAttachmentError } from "@/session/snapshot-transfer"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database, eq } from "@/storage/db"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { DATABASE_APPLICATION_ID, migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { SCHEMA_DDL } from "@/storage/ddl"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function runCliConfig(argv: string[]) {
  const chunks: string[] = []
  const origWrite = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  const errs: string[] = []
  const prevExitCode = process.exitCode
  process.exitCode = 0
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    errs.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stderr.write
  try {
    const yargs = (await import("yargs")).default
    let invoked = false
    const parser = yargs(["config", ...argv])
      .scriptName("opencorvus")
      .exitProcess(false)
      .command({
        ...ConfigCommand,
        handler: async (args) => {
          invoked = true
          await ConfigCommand.handler(args as never)
        },
      })
      .fail((msg, err) => {
        throw err ?? new Error(msg)
      })
    await parser.parseAsync()
    if (!invoked) throw new Error("ConfigCommand handler did not run")
    return {
      exitCode: process.exitCode ?? 0,
      stdout: chunks.join(""),
      stderr: errs.join(""),
    }
  } finally {
    process.stdout.write = origWrite
    process.stderr.write = origErr
    process.exitCode = prevExitCode ?? 0
  }
}

describe("Round 25 Slices DI & DI-2 positive contract tests", () => {
  test("DI-01 & DI-02: literal config path handles dotted model IDs without creating phantom parents and absent unset leaves catalog untouched", async () => {
    const parsedBracket = parseConfigPath('provider.di2.models["v1.5"]')
    expect(parsedBracket.segments.map((s) => s.key)).toEqual(["provider", "di2", "models", "v1.5"])
    const parsedEscape = parseConfigPath(String.raw`provider.di2.models.v1\.5`)
    expect(parsedEscape.segments.map((s) => s.key)).toEqual(["provider", "di2", "models", "v1.5"])

    const tree = { provider: { di2: { models: { "v1.5": { name: "Version 1.5" } } } } }
    expect(readConfigPath(tree, parsedBracket)).toEqual({ name: "Version 1.5" })
    expect(hasConfigPath(tree, parsedBracket)).toBe(true)
    expect(() => assertNoAmbiguousDottedKey(tree, parseConfigPath("provider.di2.models.v1.5"))).toThrow(/v1\.5/)

    await using project = await memoryProject("di01-di02-config")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          provider: {
            di2: {
              npm: "@ai-sdk/openai-compatible",
              options: { baseURL: "http://127.0.0.1:18812/v1" },
              models: {
                "di-model": { name: "Base", limit: { context: 8192, output: 1024 } },
                "v1.5": { name: "Version 1.5", limit: { context: 8192, output: 1024 } },
              },
            },
          },
        })
      },
    })

    // Ambiguous bare dotted path must fail explicitly and leave config untouched
    const ambiguous = await runCliConfig(["unset", "provider.di2.models.v1.5", "--project", "--json", "--dir", project.path])
    expect(ambiguous.exitCode).toBe(1)
    const ambiguousPayload = JSON.parse(ambiguous.stdout) as { error?: { data?: { message?: string } } }
    expect(ambiguousPayload.error?.data?.message).toContain('provider.di2.models["v1.5"]')

    // Literal bracket path reads and removes ONLY v1.5 without adding phantom "v1"
    const got = await runCliConfig(["get", 'provider.di2.models["v1.5"]', "--project", "--json", "--dir", project.path])
    expect(got.exitCode).toBe(0)
    expect(JSON.parse(got.stdout)).toMatchObject({ name: "Version 1.5" })

    const unsetDot = await runCliConfig(["unset", 'provider.di2.models["v1.5"]', "--project", "--json", "--dir", project.path])
    expect(unsetDot.exitCode).toBe(0)

    const afterDot = await runCliConfig(["get", "provider.di2.models", "--project", "--json", "--dir", project.path])
    expect(afterDot.exitCode).toBe(0)
    expect(Object.keys(JSON.parse(afterDot.stdout))).toEqual(["di-model"])

    // DI-02: Unsetting a nonexistent nested key must NOT register an empty provider
    const unsetAbsent = await runCliConfig([
      "unset",
      "provider.not-installed.models.ghost",
      "--project",
      "--json",
      "--dir",
      project.path,
    ])
    expect(unsetAbsent.exitCode).toBe(0)
    const phantomRead = await runCliConfig(["get", "provider.not-installed", "--project", "--json", "--dir", project.path])
    expect(phantomRead.exitCode).toBe(0)
    expect(JSON.parse(phantomRead.stdout)).toBeNull()
  }, 30_000)

  test("DI-03, DI-04 & DI-05: skill mutation routes reject ?scope=project, OpenAPI declares /skill/remove 409 and global 403 RequestOriginForbiddenError", async () => {
    await using project = await memoryProject("di03-di05-skill-openapi")
    const app = Server.App()
    const headers = {
      "x-opencorvus-directory": project.path,
      "Content-Type": "application/json",
    }

    for (const [route, body] of [
      ["/skill/install?scope=project", { kind: "path", value: project.path }],
      ["/skill/policy?scope=project", { name: "nonexistent", action: "deny" }],
      ["/skill/remove?scope=project", { kind: "path", source: project.path }],
    ] as const) {
      const res = await app.request(route, { method: "POST", headers, body: JSON.stringify(body) })
      expect(res.status).toBe(400)
      const payload = (await res.json()) as { success?: boolean; error?: Array<{ code?: string }> }
      expect(payload.success).toBe(false)
      expect(payload.error?.[0]?.code).toBe("unrecognized_keys")
    }

    const docRes = await app.request("/doc")
    expect(docRes.status).toBe(200)
    const spec = (await docRes.json()) as {
      components: { schemas: Record<string, unknown> }
      paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }>>
    }
    expect(spec.components.schemas.RequestOriginForbiddenError).toBeDefined()

    // DI-04: /skill/remove documents 409 SkillOwnershipError
    const remove409 = spec.paths["/skill/remove"]?.post?.responses?.["409"]
    expect(remove409).toBeDefined()
    expect(JSON.stringify(remove409)).toContain("SkillOwnershipError")

    // DI-05: ordinary operations declare 403 RequestOriginForbiddenError and /attachment merges it into a union with AttachmentProjectBoundaryError
    const config403 = spec.paths["/config"]?.get?.responses?.["403"]
    expect(JSON.stringify(config403)).toContain("RequestOriginForbiddenError")
    const attachment403 = spec.paths["/attachment/{projectID}/{name}"]?.get?.responses?.["403"]
    const attachment403Json = JSON.stringify(attachment403)
    expect(attachment403Json).toContain("AttachmentProjectBoundaryError")
    expect(attachment403Json).toContain("RequestOriginForbiddenError")
  }, 30_000)

  test("DI-06 & DI-07: missing attachment bytes produce typed SessionSnapshotAttachmentError and notebook@1 exports readable Markdown and code cells", async () => {
    await using project = await memoryProject("di06-di07-export")
    let sessionID = ""
    let attachmentUrl = ""
    let attachmentAbs = ""
    let artifactID = ""

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Notebook & Missing Blob Export" })
        sessionID = session.id
        const stored = await AttachmentStore.write(
          Instance.project.id,
          Buffer.from("# Hello\nbody\n"),
          "text/markdown",
          "note.md",
        )
        attachmentUrl = stored.url
        const located = AttachmentStore.nameFromUrl(stored.url)!
        attachmentAbs = AttachmentStore.resolveAbsolute(located.projectID, located.name)!

        const userMsg: Message.User = {
          id: Identifier.ascending("message"),
          sessionID,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: "test", modelID: "test" },
        }
        await Session.updateMessage(userMsg)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID,
          messageID: userMsg.id,
          type: "file",
          mime: stored.mime,
          filename: "note.md",
          url: stored.url,
        })

        const asstMsg: Message.Assistant = {
          id: Identifier.ascending("message"),
          sessionID,
          parentID: userMsg.id,
          role: "assistant",
          author: "assistant",
          time: { created: Date.now() },
          modelID: "test",
          providerID: "test",
          mode: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        }
        await Session.updateMessage(asstMsg)
        const artifact = await publishInteractiveArtifact({
          sessionID,
          messageID: asstMsg.id,
          payload: {
            schemaVersion: "1",
            renderer: "notebook@1",
            title: "DI notebook@1",
            cells: [
              { kind: "markdown", markdown: "Report summary paragraph" },
              {
                kind: "code",
                language: "python",
                source: "print(42)",
                executionCount: 1,
                outputs: [{ kind: "text", name: "stdout", text: "42\n" }],
              },
            ],
          },
        })
        artifactID = artifact.id
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID,
          messageID: asstMsg.id,
          type: "interactive-artifact",
          artifactID,
        })
        await Session.updateMessage({ ...asstMsg, finish: "stop", time: { ...asstMsg.time, completed: Date.now() } })
      },
    })

    // Exercise via local Target facade using Server.App()
    const app = Server.App()
    const { createOpenCorvusClient } = await import("@opencorvus-ai/sdk")
    const sdk = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:4096",
      directory: project.path,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init)
        return Promise.resolve(app.fetch(req))
      }) as typeof fetch,
    })

    // DI-07: Markdown and text export render notebook markdown cells, code cells, outputs, and keep artifact ID
    const mdOut = await exportSession({ sdk, remote: false }, sessionID, "md")
    expect(mdOut).toContain("### DI notebook@1 (notebook@1)")
    expect(mdOut).toContain(`Artifact ID: ${artifactID}`)
    expect(mdOut).toContain("Report summary paragraph")
    expect(mdOut).toContain("```python\nprint(42)\n```")
    expect(mdOut).toContain("42")

    const textOut = await exportSession({ sdk, remote: false }, sessionID, "text")
    expect(textOut).toContain("Report summary paragraph")
    expect(textOut).toContain("print(42)")

    // DI-06: Deleting backing blob while metadata remains produces identical typed SessionSnapshotAttachmentError locally and attached
    const backup = await fs.readFile(attachmentAbs)
    await fs.unlink(attachmentAbs)
    try {
      const localErr = await Instance.provide({
        directory: project.path,
        fn: () => exportSession({ sdk, remote: false }, sessionID, "json").catch((e) => e),
      })
      expect(SessionSnapshotAttachmentError.isInstance(localErr)).toBe(true)
      expect((localErr as InstanceType<typeof SessionSnapshotAttachmentError>).data.missingUrls).toEqual([attachmentUrl])

      const remoteErr = await exportSession({ sdk, remote: true }, sessionID, "json").catch((e) => e)
      expect(SessionSnapshotAttachmentError.isInstance(remoteErr)).toBe(true)
      expect((remoteErr as InstanceType<typeof SessionSnapshotAttachmentError>).data.missingUrls).toEqual([attachmentUrl])
    } finally {
      await fs.writeFile(attachmentAbs, backup)
    }
  })

  test("DI-08: POST /mcp/connect returns typed 502 MCPConnectionFailedError with mcpName and diagnosticID matching status", async () => {
    await using project = await memoryProject("di08-mcp-connect")
    const app = Server.App()
    const headers = {
      "x-opencorvus-directory": project.path,
      "Content-Type": "application/json",
    }

    const addRes = await app.request("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "fail-crash",
        config: {
          type: "local",
          command: [process.execPath, "-e", "process.exit(17)"],
          enabled: false,
          timeout: 1500,
        },
      }),
    })
    expect(addRes.status).toBe(200)

    const connectRes = await app.request("/mcp/connect", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "fail-crash" }),
    })
    const connectBody = (await connectRes.json()) as {
      name: string
      data: { mcpName?: string; status?: string; message: string; diagnosticID?: string }
    }
    expect({ status: connectRes.status, body: connectBody }).toMatchObject({
      status: 502,
      body: {
        name: "MCPConnectionFailedError",
        data: {
          mcpName: "fail-crash",
          status: "failed",
        },
      },
    })
    expect(connectBody.data.diagnosticID).toMatch(/^[0-9a-f-]{36}$/i)

    const statusRes = await app.request("/mcp", { headers })
    expect(statusRes.status).toBe(200)
    const statusMap = (await statusRes.json()) as Record<string, { status: string; error?: string }>
    expect(statusMap["fail-crash"]?.status).toBe("failed")
    expect(statusMap["fail-crash"]?.error).toContain(connectBody.data.diagnosticID!)

    const docRes = await app.request("/doc")
    const spec = (await docRes.json()) as {
      paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>
    }
    expect(JSON.stringify(spec.paths["/mcp/connect"]?.post?.responses?.["502"])).toContain("MCPConnectionFailedError")
  }, 30_000)

  test("DI2-01: nested run_script permissions persist parent ToolPart ownership, retire cleanly on completion, settle safely when parent dies, and migrate pre-v42 rows", async () => {
    await using project = await memoryProject("di2-01-nested-perm")

    // Part 1: Verify OCV2 v42 migration backfills pre-v42 `:ptc:` permission_ledger rows preserving all data
    const tmpDir = await fs.mkdtemp(path.join(project.path, "v42-mig-"))
    const dbPath = path.join(tmpDir, "legacy-v41.db")
    const sqlite = new SQLite(dbPath)
    try {
      // Construct an authentic OCV2 v41 schema database (SCHEMA_DDL without v42 permission_nested_owner)
      sqlite.exec(SCHEMA_DDL)
      sqlite.exec(`DROP TABLE "permission_nested_owner";`)
      sqlite.exec(`PRAGMA user_version = 41; PRAGMA application_id = ${DATABASE_APPLICATION_ID};`)
      expect(schemaVersion(sqlite)).toBe(41)
      const now = Date.now()
      sqlite.run(
        `INSERT INTO project (id, worktree, time_created, time_updated, sandboxes, generation) VALUES ('prj_1', ?, ?, ?, '[]', '11111111-1111-4111-8111-111111111111')`,
        [project.path, now, now],
      )
      sqlite.run(
        `INSERT INTO session (id, project_id, slug, directory, title, version, kind, time_created, time_updated) VALUES ('ses_1', 'prj_1', 's1', ?, 't', '1', 'assistant', ?, ?)`,
        [project.path, now, now],
      )
      sqlite.run(
        `INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES ('msg_1', 'ses_1', ?, ?, ?)`,
        [now, now, JSON.stringify({ role: "assistant", time: { created: now } })],
      )
      sqlite.run(
        `INSERT INTO tool_part_request (id, message_id, data, time_created) VALUES ('prt_1', 'msg_1', ?, ?)`,
        [JSON.stringify({ type: "tool-request", callID: "call_outer", tool: "run_script", input: {}, time: { start: now } }), now],
      )
      sqlite.run(
        `INSERT INTO permission_ledger (id, request_id, project_id, session_id, message_id, tool_call_id, event_type, mode, policy_revision, provider_kind, provider_id, provider_digest, tool_name, effect_class, scope_version, scope, fingerprint, summary, time_created) VALUES ('per_ev1', 'per_legacy1', 'prj_1', 'ses_1', 'msg_1', 'call_outer:ptc:1', 'requested', 'ask', 'rev1', 'builtin', 'builtin', 'dig1', 'write', 'write_local', '3', ?, 'fp1', 'write file', ?)`,
        [
          JSON.stringify({
            provider_kind: "builtin",
            provider_id: "builtin",
            provider_digest: "dig1",
            tool_name: "write",
            effect_class: "write_local",
            resource: { scope_type: "filesystem", paths: ["a.txt"] },
            grant_pattern: null,
            grant_key: null,
          }),
          now,
        ],
      )
      migrateSchema({
        sqlite,
        databasePath: dbPath,
        migrations: DATABASE_MIGRATIONS,
        currentDDL: SCHEMA_DDL,
        skipRegistryReplay: true,
        applicationId: DATABASE_APPLICATION_ID,
        validate: () => {},
      })
      expect(schemaVersion(sqlite)).toBe(42)
      const ownerRow = sqlite
        .query(`SELECT request_id, parent_tool_call_id, parent_tool_name FROM permission_nested_owner WHERE request_id = 'per_legacy1'`)
        .get() as { request_id: string; parent_tool_call_id: string; parent_tool_name: string } | null
      expect(ownerRow).toEqual({
        request_id: "per_legacy1",
        parent_tool_call_id: "call_outer",
        parent_tool_name: "run_script",
      })
    } finally {
      sqlite.close()
    }

    // Part 2: Live nested approval persists PermissionNestedOwnerTable, completes, retires cleanly, and replays 0 across restarts
    let approvedReqID = ""
    let deadReqID = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Nested permission retirement" })
        const userMsg: Message.User = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: "test", modelID: "test" },
        }
        await Session.updateMessage(userMsg)
        const asstMsg: Message.Assistant = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: userMsg.id,
          role: "assistant",
          author: "assistant",
          time: { created: Date.now() },
          modelID: "test",
          providerID: "test",
          mode: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        }
        await Session.updateMessage(asstMsg)
        const callID = Identifier.ascending("call")
        const partID = Identifier.ascending("part")
        const toolStart = Date.now()
        await Session.updatePart({
          id: partID,
          sessionID: session.id,
          messageID: asstMsg.id,
          type: "tool",
          callID,
          tool: "run_script",
          state: { status: "running", input: { allow_mutations: true, code: "await tools.write(...)" }, time: { start: toolStart } },
        })

        const tool = await RunScriptTool.init()
        const runPromise = tool.execute(
          {
            allow_mutations: true,
            code: 'await tools.write({ filePath: "nested-ok.txt", content: "ok" }); return "done"',
          },
          {
            sessionID: session.id,
            messageID: asstMsg.id,
            callID,
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            metadata: async () => {},
            executionAuthority: await resolveSessionExecutionAuthority({
              sessionID: session.id,
              projectID: Instance.project.id,
              expected: { kind: "conversation" },
            }),
            executionSurface: Tool.executionSurface(["write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
          },
        )

        // Wait for nested permission request to appear
        const deadline = Date.now() + 10_000
        let pending = await PermissionAuthority.list()
        while (pending.length === 0 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25))
          pending = await PermissionAuthority.list()
        }
        expect(pending.length).toBe(1)
        const req = pending[0]!
        approvedReqID = req.id
        expect(req.parentToolCallID).toBe(callID)
        expect(req.parentToolName).toBe("run_script")

        const ownerRow = Database.use((db) =>
          db.select().from(PermissionNestedOwnerTable).where(eq(PermissionNestedOwnerTable.request_id, req.id)).get(),
        )
        expect(ownerRow?.parent_tool_call_id).toBe(callID)
        expect(ownerRow?.parent_tool_name).toBe("run_script")

        await PermissionAuthority.reply({ requestID: req.id, decision: "allow_once" })
        const scriptOut = await runPromise
        expect(scriptOut.output).toBe("Result:\ndone")
        expect(await fs.readFile(path.join(project.path, "nested-ok.txt"), "utf8")).toBe("ok")

        // Complete the outer run_script ToolPart and Assistant message -> retires nested permission cleanly
        await Session.updatePart({
          id: partID,
          sessionID: session.id,
          messageID: asstMsg.id,
          type: "tool",
          callID,
          tool: "run_script",
          state: {
            status: "completed",
            input: { allow_mutations: true, code: "await tools.write(...)" },
            title: scriptOut.title,
            output: scriptOut.output,
            metadata: scriptOut.metadata,
            time: { start: toolStart, end: Math.max(toolStart + 1, Date.now()) },
          },
        })
        await Session.updateMessage({ ...asstMsg, finish: "stop", time: { ...asstMsg.time, completed: Date.now() } })

        const factsAfterComplete = Database.use((db) => readPermissionRequestFacts(db, approvedReqID))
        expect(factsAfterComplete?.retirement).toBeDefined()

        // Restart recovery scans must converge to zero resumed/retryable work
        const firstScan = await PermissionAuthority.resumeApprovedContinuations()
        expect(firstScan).toEqual({ resumed: 0, live: 0, retired: 0, retryable: 0 })
        const secondScan = await PermissionAuthority.resumeApprovedContinuations()
        expect(secondScan).toEqual({ resumed: 0, live: 0, retired: 0, retryable: 0 })

        // Part 3: Simulate a crashed pending nested permission (no live waiter, interrupted outer run_script)
        const deadCallID = Identifier.ascending("call")
        const deadPartID = Identifier.ascending("part")
        const deadAsst: Message.Assistant = {
          ...asstMsg,
          id: Identifier.ascending("message"),
          time: { created: Date.now() },
        }
        await Session.updateMessage(deadAsst)
        await Session.updatePart({
          id: deadPartID,
          sessionID: session.id,
          messageID: deadAsst.id,
          type: "tool",
          callID: deadCallID,
          tool: "run_script",
          state: { status: "running", input: { allow_mutations: true, code: "dead" }, time: { start: Date.now() } },
        })
        const controller = new AbortController()
        const deadRun = tool
          .execute(
            { allow_mutations: true, code: 'await tools.write({ filePath: "dead.txt", content: "never" })' },
            {
              sessionID: session.id,
              messageID: deadAsst.id,
              callID: deadCallID,
              agent: "coding",
              abort: controller.signal,
              messages: [],
              metadata: async () => {},
              executionAuthority: await resolveSessionExecutionAuthority({
                sessionID: session.id,
                projectID: Instance.project.id,
                expected: { kind: "conversation" },
              }),
              executionSurface: Tool.executionSurface(["write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
            },
          )
          .catch(() => {})
        let deadPending = await PermissionAuthority.list()
        const deadDeadline = Date.now() + 10_000
        while (deadPending.length === 0 && Date.now() < deadDeadline) {
          await new Promise((r) => setTimeout(r, 25))
          deadPending = await PermissionAuthority.list()
        }
        expect(deadPending.length).toBe(1)
        deadReqID = deadPending[0]!.id
        // Abort local waiter without cancelling ledger row (mimics sudden process crash)
        controller.abort(new Error("simulated crash"))
        await deadRun

        // Answering dead nested request returns stale resolution without 500 or executing write
        const resolution = await PermissionAuthority.reply({ requestID: deadReqID, decision: "allow_once" })
        expect(resolution.outcomeStatus).toBe("stale")
        expect(resolution.decision).toBe("deny")
        expect(await PermissionAuthority.list()).toEqual([])
        expect(await fs.exists(path.join(project.path, "dead.txt"))).toBe(false)

        const scanAfterDead = await PermissionAuthority.resumeApprovedContinuations()
        expect(scanAfterDead).toEqual({ resumed: 0, live: 0, retired: 0, retryable: 0 })
      },
    })
  }, 30_000)

  test("DI2-02: taskOrchestratorSession binds to the Task root linked-worktree directory instead of primary Instance.directory", async () => {
    await using project = await memoryProject("di2-02-linked-worktree")
    const linkedDir = path.join(path.dirname(project.path), `${path.basename(project.path)}-wt-left`)
    execFileSync("git", ["worktree", "add", "-b", "wt-left", linkedDir], { cwd: project.path, stdio: "pipe" })
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          configureTaskIngressRunner(async () => {})
          const taskID = await EngineService.createTask(
            {
              requestID: "di2-02-linked-wt",
              title: "Linked worktree Task",
              request: "Verify orchestrator directory binding",
              directory: linkedDir,
              productPillar: "code",
              promptProfile: "dynamic",
            },
            { actor: "user" },
          )
          const row = requireTask(taskID)
          const orchestrator = await taskOrchestratorSession(row)
          expect(path.resolve(orchestrator.directory).toLowerCase()).toBe(path.resolve(linkedDir).toLowerCase())

          // Native process execution containment check succeeds for the bound orchestrator session
          const authority = await resolveSessionExecutionAuthority({
            sessionID: orchestrator.id,
            projectID: Instance.project.id,
            expected: { kind: "task", taskID },
          })
          expect(authority.kind).toBe("task")
          expect(path.resolve(authority.directory).toLowerCase()).toBe(path.resolve(linkedDir).toLowerCase())

          // Subsequent call reuses the same orchestrator session cleanly
          const reused = await taskOrchestratorSession(row)
          expect(reused.id).toBe(orchestrator.id)
        },
      })
    } finally {
      execFileSync("git", ["worktree", "remove", "--force", linkedDir], { cwd: project.path, stdio: "pipe" })
    }
  }, 30_000)

  test("DI2-03: run_script rejects on unhandled bridged tool rejections and detached async throws while permitting caught and late-handled rejections", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "run_script unhandled rejections" })
        const tool = await RunScriptTool.init()
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata: async () => {},
          executionAuthority: await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          }),
          executionSurface: Tool.executionSurface(["read", "run_script"], []),
        }

        // Unawaited failing bridged tool call must fail instead of returning "finished"
        await expect(
          tool.execute({ code: 'void tools.read({ filePath: "missing-di2.txt" }); return "finished";' }, ctx),
        ).rejects.toThrow(/File not found|missing-di2\.txt/i)

        // Detached async IIFE throw must fail instead of returning 12
        await expect(
          tool.execute(
            { code: 'void (async () => { await Promise.resolve(); throw new Error("DI2 detached boom"); })(); return 12;' },
            ctx,
          ),
        ).rejects.toThrow(/DI2 detached boom/)

        // Plain unhandled Promise.reject must fail
        await expect(
          tool.execute({ code: 'void Promise.reject(new Error("DI2 bare reject")); return 12;' }, ctx),
        ).rejects.toThrow(/DI2 bare reject/)

        // Caught rejection succeeds
        const caught = await tool.execute(
          { code: 'try { await tools.read({ filePath: "missing-di2.txt" }); } catch (e) { return "caught"; }' },
          ctx,
        )
        expect(caught.output).toBe("Result:\ncaught")

        // Late-attached catch before return succeeds
        const late = await tool.execute(
          {
            code: 'const p = Promise.reject(new Error("late")); await Promise.resolve(); p.catch(() => {}); return "late-ok";',
          },
          ctx,
        )
        expect(late.output).toBe("Result:\nlate-ok")
      },
    })
  }, 30_000)

  test("DI2-04: Automation pause during retry_wait returns 409 naming retry_wait, fireID, and retryAt instead of running", async () => {
    await using project = await memoryProject("di2-04-retry-wait")
    let automationID = ""
    let revisionID = ""
    const retryAt = Date.now() + 60_000

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const created = await AutomationService.create({
          name: "DI2 Retry Wait Test",
          prompt: "Check backoff conflict",
          recurrence: "DTSTART:20261229T090000Z\nRRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
          target: { scope: "project", projectIds: [Instance.project.id] },
        })
        automationID = created.id
        const defRow = Database.use((db) =>
          db.select().from(AutomationTable).where(eq(AutomationTable.definition_id, automationID)).get(),
        )!
        revisionID = defRow.id
        const now = Date.now()
        const frontierRow = Database.use((db) =>
          db
            .select()
            .from(AutomationFireFrontierTable)
            .where(eq(AutomationFireFrontierTable.definition_id, automationID))
            .get(),
        )!
        const fireID = frontierRow.fire_id
        const runID = Identifier.ascending("automation")
        const receiptID = Identifier.ascending("automation")
        Database.immediateTransaction((db) => {
          db.insert(AutomationRunTable)
            .values({
              id: runID,
              automation_revision_id: revisionID,
              fire_id: fireID,
              target_project_id: Instance.project.id,
              started_at: now,
            })
            .run()
          db.insert(AutomationRunReceiptTable)
            .values({
              id: receiptID,
              run_id: runID,
              outcome: "retry_wait",
              retry_at: retryAt,
              error: "HTTP 503",
              time_created: now,
            })
            .run()
        })

        const app = Server.App()
        const res = await app.request(`/global/automations/${automationID}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRevisionId: revisionID,
            status: "paused",
          }),
        })
        expect(res.status).toBe(409)
        const body = (await res.json()) as {
          name: string
          data: { automationID: string; fireID?: string; state?: string; retryAt?: number | null; message: string }
        }
        expect(body.name).toBe("AutomationRunningConflictError")
        expect(body.data.automationID).toBe(automationID)
        expect(body.data.fireID).toBe(fireID)
        expect(body.data.state).toBe("retry_wait")
        expect(body.data.retryAt).toBe(retryAt)
        expect(body.data.message).toContain("retry_wait")
        expect(body.data.message).toContain(fireID)
      },
    })
  })
})
