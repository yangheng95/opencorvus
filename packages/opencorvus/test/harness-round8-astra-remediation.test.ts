import { describe, expect, test } from "bun:test"
import path from "node:path"
import os from "node:os"
import yargs from "yargs"
import { Hono } from "hono"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import { SessionPromptState } from "@/session/prompt/state"
import { Message } from "@/session/message"
import { Identifier } from "@/id/id"
import { Bus } from "@/bus"
import { canonicalBrowserPreviewUrl } from "@/browser-preview/url-identity"
import { withAttachOptions } from "@/cli/cmd/attach-options"
import { assertSandboxAllowsPermissionDescriptor } from "@/permission/authority-policy"
import { Sandbox } from "@/sandbox"
import { assertBrowserDownloadDirAllowed } from "@/browser-use/browser-receipts"
import { BrowserUseError } from "@/browser-use/protocol"
import { BrowserRoutes } from "@/server/routes/browser"
import { AttachmentRoutes } from "@/server/routes/attachment"
import { Server } from "@/server/server"
import { AttachmentStore } from "@/storage/attachment-store"
import { serverErrorResponse } from "@/server/error-handler"
import { generateSpecs } from "hono-openapi"
import { MissionRoutes } from "@/server/routes/mission"
import { createProcessorToolState } from "@/session/processor-tool-state"
import { processorToolAccess } from "@/session/processor-tool-access"
import { createStagedCalls } from "@/session/processor-tool-batch"
import {
  assertNoRedactedSecretsInPatch,
  mergeConfigConcatArrays,
  redactConfigForDiagnostics,
} from "@/config/core"
import { parseSourceLayer } from "@/config/parse"
import { Info } from "@/config/schema"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { redactCommandPreview } from "@/mcp/discovery-candidate"

describe("Round 8 Astra real-machine remediation contracts", () => {
  test(
    "Y-01: accepted preparing execution occurrence projects streaming status until settled",
    async () => {
      await using project = await tmpdir({ git: true })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Round 8 Y-01" })
          const userMessage: Message.User = {
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: "openai", modelID: "gpt-5" },
          }
          await Session.updateMessage(userMessage)
          const owner = SessionPromptState.start(session.id, project.path)!
          try {
            SessionPromptState.beginExecutionOccurrence(session.id, userMessage.id, owner)
            expect(SessionStatus.executionOccurrence(session.id)?.status).toBeUndefined()
            expect(SessionStatus.get(session.id)).toEqual({ type: "streaming" })
            expect(SessionStatus.getExecution(session.id, userMessage.id)).toEqual({ type: "streaming" })
            expect(SessionStatus.list()[session.id]).toEqual({ type: "streaming" })
            expect(SessionStatus.isActive(session.id)).toBe(true)
          } finally {
            await SessionPromptState.finish(session.id, owner, project.path)
          }
          expect(SessionStatus.get(session.id)).toEqual({ type: "idle" })
          expect(SessionStatus.getExecution(session.id, userMessage.id)).toEqual({ type: "idle" })
        },
      })
    },
    30_000,
  )

  test(
    "Y-02: POST /browser/sessions/open rejects nonexistent and invalid sessions without opening browsers",
    async () => {
      await using project = await tmpdir({ git: true })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const app = new Hono().route("/browser", BrowserRoutes())
          app.onError(serverErrorResponse)

          const missingID = Identifier.ascending("session")
          const missingResp = await app.fetch(
            new Request("http://opencorvus.test/browser/sessions/open", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ sessionID: missingID, mode: "isolated" }),
            }),
          )
          expect(missingResp.status).toBe(404)

          const invalidResp = await app.fetch(
            new Request("http://opencorvus.test/browser/sessions/open", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ sessionID: "not-a-valid-session-id", mode: "isolated" }),
            }),
          )
          expect(invalidResp.status).toBe(400)
        },
      })
    },
    30_000,
  )

  test(
    "Y-03: webfetch blocked by read-only sandbox throws SandboxNetworkDeniedError before permission prompt",
    async () => {
      await using project = await tmpdir({ git: true })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const descriptor = { providerKind: "builtin", toolName: "webfetch" } as const
          const targetUrl = "http://127.0.0.1:18126/sample"
          const readOnly = { security_preset: "read-only", permission_mode: "ask", prompt_profile: { active: "base" } } as const
          expect(Sandbox.resolvePolicy(Instance.directory, { securityPreset: readOnly.security_preset }))
            .toMatchObject({ mode: "read-only", allowNetwork: false })
          let caught: unknown
          try {
            assertSandboxAllowsPermissionDescriptor(descriptor, { url: targetUrl }, readOnly)
          } catch (error) {
            caught = error
          }
          expect(caught).toBeInstanceOf(Sandbox.SandboxNetworkDeniedError)
          expect(caught).toMatchObject({
            code: "SANDBOX_NETWORK_DENIED", mode: "read-only", hostname: "127.0.0.1", targetUrl,
          })

          const fullAccess = { ...readOnly, security_preset: "full-access" } as const
          assertSandboxAllowsPermissionDescriptor(descriptor, { url: "https://example.com/docs" }, fullAccess)
          expect(Sandbox.resolvePolicy(Instance.directory, { securityPreset: fullAccess.security_preset }))
            .toMatchObject({ mode: "full-access", allowNetwork: true })
        },
      })
    },
    30_000,
  )

  test(
    "Y-04: promoting a pending tool draft to running reuses its ID directly without emitting PartRemoved",
    async () => {
      await using project = await tmpdir({ git: true })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Round 8 Y-04" })
          const userMsg: Message.User = {
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: "openai", modelID: "gpt-5" },
          }
          await Session.updateMessage(userMsg)
          const assistantMsg: Message.Assistant = {
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "agent",
            parentID: userMsg.id,
            time: { created: Date.now() },
            modelID: "gpt-5",
            providerID: "openai",
            agent: "build",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          }
          await Session.updateMessage(assistantMsg)

          const removedIDs: string[] = []
          const updatedStatuses: Array<{ id: string; status: string }> = []
          const unsubRemoved = Bus.subscribe(Message.Event.PartRemoved, (event) => {
            if (event.properties.sessionID === session.id) removedIDs.push(event.properties.partID)
          })
          const unsubUpdated = Bus.subscribe(Message.Event.PartUpdated, (event) => {
            if (event.properties.part.sessionID === session.id && event.properties.part.type === "tool") {
              updatedStatuses.push({ id: event.properties.part.id, status: event.properties.part.state.status })
            }
          })
          try {
            const abort = new AbortController()
            const toolState = createProcessorToolState({
              assistantMessage: assistantMsg,
              sessionID: session.id,
              model: { id: "gpt-5", providerID: "openai" } as never,
              abort: abort.signal,
            })
            const directPartID = Identifier.ascending("part")
            const directDraft: Message.ToolPart = {
              id: directPartID,
              sessionID: session.id,
              messageID: assistantMsg.id,
              type: "tool",
              callID: "call_direct_1",
              tool: "list",
              state: { status: "pending", input: {}, raw: "", time: { start: Date.now() } },
            }
            toolState.activeToolParts.set("call_direct_1", directDraft)
            await toolState.publishToolInputDraft(directDraft)

            const access = processorToolAccess(
              {
                assistantMessage: assistantMsg,
                sessionID: session.id,
                model: { id: "gpt-5", providerID: "openai" } as never,
                abort: abort.signal,
              },
              toolState,
              () => ({ resolveStagedPart: () => undefined, onDurableToolRequestPersisted: () => {} }) as never,
            )
            const promotedDirect = await access.ensureToolPart("call_direct_1", "list", { path: "." })
            expect(promotedDirect.id).toBe(directPartID)
            expect(promotedDirect.state.status).toBe("running")

            const batchPartID = Identifier.ascending("part")
            const batchDraft: Message.ToolPart = {
              id: batchPartID,
              sessionID: session.id,
              messageID: assistantMsg.id,
              type: "tool",
              callID: "call_batch_1",
              tool: "read",
              state: { status: "pending", input: { filePath: "a.txt" }, raw: "", time: { start: Date.now() } },
            }
            toolState.activeToolParts.set("call_batch_1", batchDraft)
            await toolState.publishToolInputDraft(batchDraft)
            const staging = createStagedCalls(
              {
                assistantMessage: assistantMsg,
                sessionID: session.id,
                model: { id: "gpt-5", providerID: "openai" } as never,
                abort: abort.signal,
              },
              toolState,
            )
            staging.stagedCalls.set("call_batch_1", { request: batchDraft, draft: batchDraft })
            await staging.commitStagedPhase1ToolParts()

            expect(removedIDs).toEqual([])
            expect(updatedStatuses).toEqual([
              { id: directPartID, status: "pending" },
              { id: directPartID, status: "running" },
              { id: batchPartID, status: "pending" },
              { id: batchPartID, status: "running" },
            ])
          } finally {
            unsubRemoved()
            unsubUpdated()
          }
        },
      })
    },
    30_000,
  )

  test("Y-05: canonicalBrowserPreviewUrl rejects port 0 regardless of scheme spelling", () => {
    expect(canonicalBrowserPreviewUrl("127.0.0.1:0/")).toBeUndefined()
    expect(canonicalBrowserPreviewUrl("http://127.0.0.1:0/")).toBeUndefined()
    expect(canonicalBrowserPreviewUrl("https://localhost:0/test")).toBeUndefined()
    expect(canonicalBrowserPreviewUrl("0.0.0.0:3000/app")).toBe("http://127.0.0.1:3000/app")
    expect(canonicalBrowserPreviewUrl("http://0.0.0.0:3000/app")).toBe("http://127.0.0.1:3000/app")
  })

  test("Z-03: Mission archive, abort, and delete OpenAPI 409 contracts declare MissionExecutionClosingError", async () => {
    const app = new Hono().route("/mission", MissionRoutes())
    const spec = await generateSpecs(app, {
      documentation: { info: { title: "test", version: "1.0.0" } },
    })
    const paths = spec.paths ?? {}
    const archive409 = JSON.stringify(paths["/mission/{missionID}/archive"]?.put?.responses?.["409"] ?? paths["/mission/{missionID}/archive"]?.patch?.responses?.["409"] ?? paths["/mission/{missionID}/archive"]?.post?.responses?.["409"] ?? {})
    const abort409 = JSON.stringify(paths["/mission/{missionID}/abort"]?.post?.responses?.["409"] ?? {})
    const delete409 = JSON.stringify(paths["/mission/{missionID}"]?.delete?.responses?.["409"] ?? {})
    expect(archive409).toContain("MissionExecutionClosingError")
    expect(abort409).toContain("MissionExecutionClosingError")
    expect(delete409).toContain("MissionExecutionClosingError")
  })

  test("Z-07: attach-options accepts both --attach and --url aliases identically", async () => {
    const parsedAttach = await withAttachOptions(yargs(["--attach", "127.0.0.1:18122", "--format", "json"]))
      .strict()
      .fail((msg) => {
        throw new Error(msg)
      })
      .parseAsync()
    const parsedUrl = await withAttachOptions(yargs(["--url", "http://127.0.0.1:18122", "--format", "json"]))
      .strict()
      .fail((msg) => {
        throw new Error(msg)
      })
      .parseAsync()
    expect(parsedAttach.url).toBe("http://127.0.0.1:18122/")
    expect(parsedUrl.url).toBe("http://127.0.0.1:18122/")
    expect(parsedAttach.format).toBe("json")
  })

  test(
    "BR-13: browser download destination_dir enforces Sandbox.assertFileWriteAllowed",
    async () => {
      await using project = await tmpdir({ git: true })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const inside = path.join(project.path, "downloads")
          const allowed = assertBrowserDownloadDirAllowed(inside, { security_preset: "auto", permission_mode: "ask", prompt_profile: { active: "base" } })
          expect(allowed).toBe(path.resolve(inside))

          const protectedDir = path.join(project.path, ".opencorvus", "downloads")
          let protectedErr: unknown
          try {
            assertBrowserDownloadDirAllowed(protectedDir, { security_preset: "auto", permission_mode: "ask", prompt_profile: { active: "base" } })
          } catch (error) {
            protectedErr = error
          }
          expect(protectedErr).toBeInstanceOf(BrowserUseError)
          expect((protectedErr as BrowserUseError).details.code).toBe("download_sandbox_denied")

          // Host-managed default download directory is permitted only when explicitly passed as managedDefaultDir under writable modes.
          expect(
            assertBrowserDownloadDirAllowed(protectedDir, { security_preset: "auto", permission_mode: "ask", prompt_profile: { active: "base" } }, { managedDefaultDir: protectedDir }),
          ).toBe(path.resolve(protectedDir))

          const outside = path.join(os.homedir(), "round8-outside-download-dir")
          let outsideErr: unknown
          try {
            assertBrowserDownloadDirAllowed(outside, { security_preset: "auto", permission_mode: "ask", prompt_profile: { active: "base" } })
          } catch (error) {
            outsideErr = error
          }
          expect(outsideErr).toBeInstanceOf(BrowserUseError)
          expect((outsideErr as BrowserUseError).details.code).toBe("download_sandbox_denied")

          let readOnlyErr: unknown
          try {
            assertBrowserDownloadDirAllowed(inside, { security_preset: "read-only", permission_mode: "ask", prompt_profile: { active: "base" } })
          } catch (error) {
            readOnlyErr = error
          }
          expect(readOnlyErr).toBeInstanceOf(BrowserUseError)
          expect((readOnlyErr as BrowserUseError).details.code).toBe("download_sandbox_denied")
        },
      })
    },
    30_000,
  )

  test(
    "AA-B1: POST /attachment enforces AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES with HTTP 413",
    async () => {
      await using project = await tmpdir({ git: true })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const app = new Hono().route("/attachment", AttachmentRoutes())
          app.onError(serverErrorResponse)

          const okResp = await app.fetch(
            new Request("http://opencorvus.test/attachment?filename=sample.txt", {
              method: "POST",
              headers: { "content-type": "text/plain" },
              body: "hello round 8",
            }),
          )
          expect(okResp.status).toBe(200)

          const tooLargeHeaderResp = await app.fetch(
            new Request("http://opencorvus.test/attachment?filename=huge.bin", {
              method: "POST",
              headers: {
                "content-type": "application/octet-stream",
                "content-length": String(AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES + 1),
              },
              body: "x",
            }),
          )
          expect(tooLargeHeaderResp.status).toBe(413)
        },
      })
    },
    30_000,
  )

  test(
    "Z-04: deleting a session publishes Session.Event.Deleted with a single canonical event occurrence",
    async () => {
      await using project = await tmpdir({ git: true })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Round 8 Z-04" })
          const seen: string[] = []
          const unsub = Bus.subscribe(Session.Event.Deleted, (event) => {
            if (event.properties.info.id === session.id) seen.push(event.properties.info.id)
          })
          try {
            const resp = await Server.App().request(
              `http://opencorvus.test/session/${session.id}?directory=${encodeURIComponent(project.path)}`,
              { method: "DELETE" },
            )
            expect(resp.status).toBe(200)
            await new Promise((resolve) => setTimeout(resolve, 150))
          } finally {
            unsub()
          }
          expect(seen).toEqual([session.id])
        },
      })
    },
    30_000,
  )

  test("Z-01: full higher-layer MCP definition replaces lower-layer headers, environment, and flags without cross-scope bleed", () => {
    const globalCfg = Info.parse({
      mcp: {
        zhttp: {
          type: "remote",
          url: "http://127.0.0.1:18127/global-scope",
          transport: "streamable-http",
          headers: { "X-Global": "global-secret" },
          enabled: false,
        },
        shared: {
          type: "remote",
          url: "http://127.0.0.1:18127/shared",
          transport: "streamable-http",
          headers: { "X-Shared": "keep" },
          enabled: true,
        },
        toggled: {
          type: "local",
          command: ["node", "global.js"],
          environment: { GLOBAL_ENV: "keep" },
          enabled: true,
        },
      },
    })

    const projectRaw = {
      mcp: {
        zhttp: {
          type: "remote" as const,
          url: "http://127.0.0.1:18127/mcp",
          transport: "streamable-http" as const,
          headers: { "X-Lab": "project-secret" },
        },
        toggled: { enabled: false as const },
      },
    }
    const projectLayer = parseSourceLayer(projectRaw, "project.jsonc", globalCfg)
    const effective = mergeConfigConcatArrays(globalCfg, projectLayer)

    expect(effective.mcp?.zhttp).toEqual({
      type: "remote",
      url: "http://127.0.0.1:18127/mcp",
      transport: "streamable-http",
      headers: { "X-Lab": "project-secret" },
    })
    expect(effective.mcp?.shared).toEqual(globalCfg.mcp?.shared)
    expect(effective.mcp?.toggled).toEqual({
      type: "local",
      command: ["node", "global.js"],
      environment: { GLOBAL_ENV: "keep" },
      enabled: false,
    })

    // Replacing a global remote MCP with a project local MCP validates cleanly with zero leftover remote keys.
    const switchedLayer = parseSourceLayer(
      { mcp: { zhttp: { type: "local", command: ["node", "local.js"], environment: { LAB: "1" } } } },
      "project.jsonc",
      globalCfg,
    )
    const switched = mergeConfigConcatArrays(globalCfg, switchedLayer)
    expect(switched.mcp?.zhttp).toEqual({
      type: "local",
      command: ["node", "local.js"],
      environment: { LAB: "1" },
    })
  })

  test("Z-02: config projection and CLI preview share one parser for paired MCP command flags and withhold literal MCP environment values", () => {
    const command = [
      "/usr/local/bin/node",
      "server.js",
      "--api-key",
      "synthetic-api-val",
      "--token",
      "synthetic-tok-val",
      "--client-secret=synthetic-cs-val",
      "--safe-flag",
      "visible-arg",
      "--ref-token",
      "{env:SAFE_REF}",
    ]
    const config = {
      mcp: {
        local: {
          type: "local",
          command,
          environment: {
            PGPASSWORD: "synthetic-pg-password",
            GITHUB_PAT: "synthetic-gh-pat",
            CUSTOM_SECRET: "synthetic-arbitrary",
            TEMPLATE_VAR: "{env:HOST_TOKEN}",
          },
        },
      },
      local_environment: {
        variables: {
          PGPASSWORD: "synthetic-pg-password",
          GITHUB_PAT: "synthetic-gh-pat",
          PATH: "/usr/bin",
        },
      },
    }
    const projected = redactConfigForDiagnostics(config)
    expect(projected.mcp.local.command).toEqual([
      "/usr/local/bin/node",
      "server.js",
      "--api-key",
      "<redacted>",
      "--token",
      "<redacted>",
      "--client-secret=<redacted>",
      "--safe-flag",
      "visible-arg",
      "--ref-token",
      "{env:SAFE_REF}",
    ])
    expect(projected.mcp.local.environment).toEqual({
      PGPASSWORD: "<redacted>",
      GITHUB_PAT: "<redacted>",
      CUSTOM_SECRET: "<redacted>",
      TEMPLATE_VAR: "{env:HOST_TOKEN}",
    })
    expect(projected.local_environment.variables).toEqual({
      PGPASSWORD: "<redacted>",
      GITHUB_PAT: "<redacted>",
      PATH: "/usr/bin",
    })
    expect(redactCommandPreview(command)).toBe("node server.js --api-key <redacted> --token …")
  })

  test("Z-05: redacted URL query/userinfo credentials, command flags, and MCP environment placeholders are rejected symmetrically on patch", () => {
    const displayed = redactConfigForDiagnostics({
      network: { proxy: { url: "http://user:pass@127.0.0.1:8877/proxy?api_key=real-key&region=west" } },
      provider: { demo: { options: { apikey: "k1", clientsecret: "s1" } } },
      mcp: {
        local: {
          type: "local",
          command: ["node", "srv.js", "--api-key", "real-cli-key", "--token=real-cli-tok"],
          environment: { PGPASSWORD: "real-pg-password" },
        },
      },
    })

    const expectRejected = (patch: unknown, expectedField: string) => {
      let caught: unknown
      try {
        assertNoRedactedSecretsInPatch(patch)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ConfigCandidateValidationError)
      expect((caught as Error).message).toContain(expectedField)
    }

    expectRejected({ network: { proxy: { url: displayed.network.proxy.url } } }, "network.proxy.url")
    expectRejected({ network: { proxy: { url: "http://127.0.0.1:8877/?api_key=%3Credacted%3E&region=west" } } }, "network.proxy.url")
    expectRejected({ provider: { demo: { options: { apikey: displayed.provider.demo.options.apikey } } } }, "provider.demo.options.apikey")
    expectRejected({ provider: { demo: { options: { clientsecret: displayed.provider.demo.options.clientsecret } } } }, "provider.demo.options.clientsecret")
    expectRejected({ mcp: { local: { command: displayed.mcp.local.command } } }, "mcp.local.command[3]")
    expectRejected({ mcp: { local: { environment: displayed.mcp.local.environment } } }, "mcp.local.environment.PGPASSWORD")

    // Clearing via null, preserving env templates, and saving clean URLs succeed.
    const clean = {
      network: { proxy: { url: "http://127.0.0.1:8877/?region=west", password: null } },
      mcp: { local: { environment: { PGPASSWORD: "{env:PGPASSWORD}" }, command: ["node", "srv.js", "--api-key", "{env:KEY}"] } },
    }
    assertNoRedactedSecretsInPatch(clean)
    expect(redactConfigForDiagnostics(clean)).toStrictEqual(clean)
  })
})
