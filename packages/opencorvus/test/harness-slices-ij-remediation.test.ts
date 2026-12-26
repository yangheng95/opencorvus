import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionRewind } from "../src/session/rewind"
import { resolveSessionMessageIdentity } from "../src/session/message-identity"
import { SessionRuntimeContractMissingError } from "../src/session/runtime-contract-error"
import { PublicSessionKindAuthorityError } from "../src/mission/public-session-authority"
import { PermissionAuthority } from "../src/permission/authority"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { Identifier } from "../src/id/id"
import { Server } from "../src/server/server"
import { OverlayUI, freezeOverlayUiDirectory } from "../src/server/overlay-ui"
import { Config } from "../src/config/config"
import { Provider } from "../src/provider/provider"
import { Flag } from "../src/flag/flag"
import { AutomationService } from "../src/scheduler/automation-service"
import { Database } from "../src/storage/db"
import { Bus } from "../src/bus"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { RunScriptTool } from "../src/tool/run-script"
import { Tool } from "../src/tool/tool"
import { bindSurfaceTools } from "../src/tool/execution-surface"
import { withTimeout } from "../src/util/await-with-timeout"
import { AutomationFireTable, AutomationRunTable, AutomationTable } from "../src/scheduler/automation.sql"

describe("Harness Slices I–J real-machine audit positive contract regressions", () => {
  test("I-01: public POST /session rejects managed worker kinds with 400 and uncontracted worker continuation throws SessionRuntimeContractMissingError", async () => {
    await using tmp = await tmpdir({ git: true })
    const query = `directory=${encodeURIComponent(tmp.path)}`

    const buildRes = await Server.App().request(`/session?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "build", title: "Invalid public worker" }),
    })
    expect(buildRes.status).toBe(400)
    const buildBody = (await buildRes.json()) as { name: string; data: { kind: string; operation: string } }
    expect(buildBody).toMatchObject({
      name: PublicSessionKindAuthorityError.name,
      data: { kind: "build", operation: "session.create" },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const legacyWorker = await Session.create({ kind: "build", title: "Legacy uncontracted worker" })
        const cfg = await Config.get()
        const err = await resolveSessionMessageIdentity({
          session: legacyWorker,
          requestedAgentID: "build",
          config: cfg,
        }).catch((caught: unknown) => caught)
        expect(err).toBeInstanceOf(SessionRuntimeContractMissingError)

        const promptRes = await Server.App().request(`/session/${legacyWorker.id}/message?${query}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messageID: Identifier.ascending("message"),
            agent: "build",
            parts: [{ type: "text", text: "hello" }],
          }),
        })
        expect(promptRes.status).toBe(410)
        const promptBody = (await promptRes.json()) as { name: string }
        expect(promptBody.name).toBe(SessionRuntimeContractMissingError.name)
      },
    })
  }, 30_000)

  test("I-02: GET /permission/grants hydrates project_id, session_id, tool_name, scope, and fingerprint from the owning request", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Grant hydration" })
        const messageID = Identifier.ascending("message")
        const asked = Promise.withResolvers<PermissionAuthority.Request>()
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, (event) => {
          asked.resolve(event.properties)
        })
        const execution = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID,
            toolCallID: "call_grant_hydrate",
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "webfetch",
            args: { url: "https://example.test/hydrated-grant" },
          },
          async () => ({ output: "ok" }),
        )
        void execution.catch(() => undefined)
        const req = await withTimeout(asked.promise, 10_000, "permission asked").finally(stop)
        await PermissionAuthority.reply({
          requestID: req.id,
          decision: "allow_project",
          actorID: "operator",
          autoReply: false,
        })
        await execution

        const grants = await PermissionAuthority.grants()
        expect(grants).toHaveLength(1)
        const [grant] = grants
        expect(grant).toMatchObject({
          event_type: "grant_created",
          decision_scope: "project",
          request_id: req.id,
          project_id: Instance.project.id,
          session_id: session.id,
          tool_name: "webfetch",
          effect_class: req.effectClass,
          scope_version: req.scopeVersion,
          summary: req.summary,
        })
        expect(grant!.fingerprint).toBe(req.fingerprint)
        expect(grant!.scope).toEqual(req.scope)
      },
    })
  })

  test("I-04: run_script preserves structured host tool error identity across the worker RPC boundary", async () => {
    const SampleToolDeniedError = NamedError.create(
      "SampleToolDeniedError",
      z.object({ message: z.string(), reason: z.string() }),
    )
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "PTC structured error" })
        const tool = await RunScriptTool.init()
        const executionSurface = Tool.executionSurface(["run_script", "guarded_write"], [])
        bindSurfaceTools(executionSurface, [
          {
            name: "guarded_write",
            source: "extension",
            readonly: false,
            async invoke() {
              throw new SampleToolDeniedError({
                message: "Policy denied guarded_write",
                reason: "operator_denied",
              })
            },
          },
        ])
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "coding",
          abort: new AbortController().signal,
          callID: "call_ptc_structured_error",
          extra: {},
          messages: [],
          executionSurface,
          metadata() {},
          ask: async () => {},
        }
        const caught = await tool
          .execute({ code: "return await tools.guarded_write({});", allow_mutations: true }, ctx)
          .catch((error: unknown) => error)
        expect(caught).toBeInstanceOf(SampleToolDeniedError)
        expect((caught as Error).name).toBe("SampleToolDeniedError")
      },
    })
  })

  test("I-08: SessionRewind returns worktree-relative POSIX paths for checkpoint-only affectedFiles and skippedFiles", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Relative rewind paths" })
        const nestedDir = path.join(tmp.path, "sub")
        await fs.mkdir(nestedDir, { recursive: true })
        const targetFile = path.join(nestedDir, "notes.txt")
        await fs.writeFile(targetFile, "after-tool", "utf8")

        const msg1 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "test" },
          time: { created: 100 },
        })
        const msg2 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          parentID: msg1.id,
          providerID: "test",
          modelID: "test",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 110, completed: 120 },
          finish: "stop",
        })
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: msg2.id,
          tool: "write",
          files: [
            {
              filePath: targetFile,
              existedBefore: true,
              beforeBytes: Buffer.from("before-tool"),
              afterBytes: Buffer.from("after-tool"),
            },
          ],
        })
        try {
          const preview = await SessionRewind.preview(session.id, msg1.id)
          expect(preview.affectedFiles).toEqual(["sub/notes.txt"])

          await fs.writeFile(targetFile, "external-edit", "utf8")
          const applied = await SessionRewind.rewindAndFork({
            sessionID: session.id,
            targetMessageID: msg1.id,
            applyFiles: true,
            expectedPreviewToken: preview.previewToken,
          })
          expect(applied.affectedFiles).toEqual(["sub/notes.txt"])
          expect(applied.skippedFiles).toEqual(["sub/notes.txt"])
        } finally {
          await FileCheckpoints.clearSession(session.id)
        }
      },
    })
  })

  test("I-12: OverlayUI returns 404 for missing file-extension assets, serves SPA fallback for extensionless paths, and sets security headers", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-overlay-headers-"))
    try {
      await fs.writeFile(path.join(root, "index.html"), "<!doctype html><html><body>ok</body></html>", "utf8")
      const source = freezeOverlayUiDirectory({ directory: root })
      const app = OverlayUI.routes(source)

      for (const missingPath of ["/manifest.json", "/favicon.ico", "/.vite/manifest.json", "/missing.js"]) {
        const res = await app.request(missingPath)
        expect(res.status).toBe(404)
      }

      const spaRes = await app.request("/deep/link")
      expect(spaRes.status).toBe(200)
      expect(spaRes.headers.get("content-type")).toContain("text/html")
      expect(spaRes.headers.get("x-content-type-options")).toBe("nosniff")
      expect(spaRes.headers.get("referrer-policy")).toBe("no-referrer")
      expect(spaRes.headers.get("x-frame-options")).toBe("SAMEORIGIN")
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  test("I-13: Basic Auth challenge returns JSON 401 with application/json content-type and WWW-Authenticate header", async () => {
    const previousPassword = Flag.OPENCORVUS_SERVER_PASSWORD
    ;(Flag as { OPENCORVUS_SERVER_PASSWORD: string | undefined }).OPENCORVUS_SERVER_PASSWORD = "slice-ij-secret"
    try {
      const res = await Server.App().request("/global/health")
      expect(res.status).toBe(401)
      expect(res.headers.get("content-type")).toContain("application/json")
      expect(res.headers.get("www-authenticate")).toContain("Basic realm=")
      const body = (await res.json()) as { name: string; data: { message: string } }
      expect(body).toEqual({ name: "UnauthorizedError", data: { message: "Unauthorized" } })
    } finally {
      ;(Flag as { OPENCORVUS_SERVER_PASSWORD: string | undefined }).OPENCORVUS_SERVER_PASSWORD = previousPassword
    }
  })

  test("I-16: overriding provider model capabilities in config without apiKey preserves env credential source", async () => {
    await using tmp = await tmpdir({
      git: true,
      config: {
        provider: {
          deepseek: {
            models: {
              "deepseek-flash": {
                limit: { output: 8192 },
              },
            },
          },
        },
      },
    })
    const prevKey = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = "sk-test-env-source-preserve"
    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const providers = await Provider.list()
          expect(providers.deepseek).toBeDefined()
          expect(providers.deepseek!.source).toBe("env")
        },
      })
    } finally {
      if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = prevKey
    }
  })

  test("J-12: AutomationService.listRuns projects trigger origin from automation_fire onto each run view", async () => {
    const now = Date.now()
    const defId = `aut_def_${Identifier.ascending("session")}`
    const revId = `aut_rev_${Identifier.ascending("session")}`
    const fireId = `aut_fire_${Identifier.ascending("session")}`
    const runId = `aut_run_${Identifier.ascending("session")}`
    Database.immediateTransaction((db) => {
      db.insert(AutomationTable)
        .values({
          id: revId,
          definition_id: defId,
          revision: 1,
          project_id: null,
          session_id: null,
          name: "Origin projection test",
          kind: "recurring",
          scope: "global",
          recurrence: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
          execution_mode: "local",
          model_provider_id: null,
          model_id: null,
          reasoning_effort: null,
          surface: null,
          prompt: "Check origin",
          agent: "default",
          status: "active",
          due_at: null,
          tool_part_id: null,
          tool_input_digest: null,
          time_created: now,
        })
        .run()
      db.insert(AutomationFireTable)
        .values({
          id: fireId,
          automation_revision_id: revId,
          origin: "manual_api",
          scheduled_due_at: now,
          tool_part_id: null,
          input_digest: null,
          time_created: now,
        })
        .run()
      db.insert(AutomationRunTable)
        .values({
          id: runId,
          automation_revision_id: revId,
          fire_id: fireId,
          target_project_id: null,
          target_project_generation: null,
          mission_opened_event_id: null,
          mission_disposition: null,
          mission_closure_event_id: null,
          started_at: now,
        })
        .run()
    })

    const runs = AutomationService.listRuns(defId)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      id: runId,
      fireId,
      origin: "manual_api",
    })
  })
})
