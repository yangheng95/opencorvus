import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import vm from "node:vm"
import { tmpdir } from "./fixture/fixture"
import { memoryProject } from "./fixture/memory"
import { Instance } from "../src/project/instance"
import { Config } from "../src/config/config"
import { Session } from "../src/session"
import { materializeUserMessage } from "../src/session/prompt/parts"
import { File } from "../src/file"
import { Sandbox } from "../src/sandbox"
import { setServerUrl, tryServerUrl } from "../src/server/runtime-url"
import { assertSandboxAllowsPermissionDescriptor } from "../src/permission/authority-policy"
import { BrowserUseService } from "../src/browser-use/service"
import { BrowserRuntimeHost } from "../src/browser-use/runtime-host"
import { BrowserUseError, DEFAULT_BROWSER_USE_CONFIG } from "../src/browser-use/protocol"
import { assertBrowserUrlAllowed } from "../src/browser-use/security"
import { AttachmentStore } from "../src/storage/attachment-store"
import { VisionToolkitService } from "../src/vision-toolkit/service"
import { VisionToolkitError } from "../src/vision-toolkit/protocol"
import { ProtocolStore } from "../src/protocol/store"
import { Database } from "../src/storage/db"
import { McpAuth } from "../src/mcp/auth"
import { normalizeCandidateSpec } from "../src/mcp/discovery-candidate"
import { panelCapabilities } from "../src/panel/capability"
import { evaluateHabitDeliveryGuard, HABIT_GUARD_SYSTEM_PROMPT } from "../src/session/habit-guard"
import { Message } from "../src/session/message"
import { Identifier } from "../src/id/id"
import { Tool } from "../src/tool/tool"

describe("v0.3.12 271-finding audit Batch 2 P1 root-cause contracts", () => {
  test("B2-01 (F-160): FilePartInput file:// URLs enforce project workspace containment", async () => {
    await using outside = await tmpdir()
    const outsideFile = path.join(outside.path, "secret-outside.txt")
    await fs.writeFile(outsideFile, "OUTSIDE_SECRET_CONTENT\n", "utf8")

    await using project = await tmpdir({ git: true })
    const insideFile = path.join(project.path, "inside.txt")
    await fs.writeFile(insideFile, "INSIDE_WORKSPACE_CONTENT\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "B2-01 file url fence" })
        const model = { providerID: "openai", modelID: "gpt-5.4" }

        const inside = await materializeUserMessage({
          sessionID: session.id,
          agent: "coding",
          model,
          byteMaterializationProjectID: session.projectID,
          parts: [{ type: "file", mime: "text/plain", filename: "inside.txt", url: pathToFileURL(insideFile).href }],
        })
        const insideContext = inside.parts
          .filter((part): part is Message.TextPart => part.type === "text")
          .map((part) => part.text)
          .join("\n")
        expect(insideContext).toContain("INSIDE_WORKSPACE_CONTENT")

        let outsideError: unknown
        try {
          await materializeUserMessage({
            sessionID: session.id,
            agent: "coding",
            model,
            byteMaterializationProjectID: session.projectID,
            parts: [{ type: "file", mime: "text/plain", filename: "secret-outside.txt", url: pathToFileURL(outsideFile).href }],
          })
        } catch (error) {
          outsideError = error
        }
        expect(File.InvalidPathError.isInstance(outsideError)).toBe(true)
        if (File.InvalidPathError.isInstance(outsideError)) {
          expect(outsideError.data.message).toContain("escapes project workspace")
        }
      },
    })
  }, 20_000)

  test("B2-02 (F-161): sandbox network egress and browser policy block active local OpenCorvus control port", async () => {
    const previous = tryServerUrl()
    setServerUrl(new URL("http://127.0.0.1:41999/"))
    try {
      const openPolicy = Sandbox.resolvePolicy(process.cwd(), {
        config: { mode: "full-access", allow_network: true },
      })
      for (const blockedUrl of [
        "http://127.0.0.1:41999/global/health",
        "http://localhost:41999/global/health",
        "http://[::1]:41999/global/health",
      ]) {
        expect(() => Sandbox.assertNetworkUrlAllowed(openPolicy, blockedUrl)).toThrow(Sandbox.SandboxNetworkDeniedError)
      }
      expect(() => Sandbox.assertNetworkUrlAllowed(openPolicy, "http://127.0.0.1:42000/app")).not.toThrow()

      await expect(
        Sandbox.assertNetworkHostResolvedAllowed(openPolicy, "http://rebind.example.test:41999/global/health", {
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        }),
      ).rejects.toThrow(Sandbox.SandboxNetworkDeniedError)

      const service = new BrowserUseService(new BrowserRuntimeHost())
      const internalPolicy = (
        service as unknown as {
          policy(
            config: typeof DEFAULT_BROWSER_USE_CONFIG,
            trusted?: ReadonlySet<string>,
          ): { _networkPolicy: { blocked_origins: string[]; trusted_loopback_origins: string[] } }
        }
      ).policy(DEFAULT_BROWSER_USE_CONFIG, new Set(["http://127.0.0.1:41999", "http://127.0.0.1:42000"]))
      const effectiveConfig = { ...DEFAULT_BROWSER_USE_CONFIG, ...internalPolicy._networkPolicy }
      expect(() => assertBrowserUrlAllowed("http://127.0.0.1:41999/global/health", effectiveConfig)).toThrow(
        BrowserUseError,
      )
      expect(() => assertBrowserUrlAllowed("http://localhost:41999/global/health", effectiveConfig)).toThrow(
        BrowserUseError,
      )
      expect(assertBrowserUrlAllowed("http://127.0.0.1:42000/app", effectiveConfig).origin).toBe(
        "http://127.0.0.1:42000",
      )
    } finally {
      setServerUrl(previous)
    }
  })

  test("B2-03 (F-67): read-only security preset rejects file-write tools before permission approval prompts", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const readOnlyConfig = Config.Info.parse({ security_preset: "read-only" })
        const target = path.join(project.path, "blocked.txt")
        for (const toolName of ["write", "edit", "apply_patch"] as const) {
          expect(() =>
            assertSandboxAllowsPermissionDescriptor(
              {
                providerKind: "builtin",
                toolName,
                scope: { resource: { scope_type: "filesystem", paths: [target] } },
              },
              { filePath: target },
              readOnlyConfig,
            ),
          ).toThrow(Sandbox.SandboxWriteDeniedError)
        }

        const autoConfig = Config.Info.parse({ security_preset: "auto" })
        expect(() =>
          assertSandboxAllowsPermissionDescriptor(
            {
              providerKind: "builtin",
              toolName: "write",
              scope: { resource: { scope_type: "filesystem", paths: [target] } },
            },
            { filePath: target },
            autoConfig,
          ),
        ).not.toThrow()
      },
    })
  })

  test("B2-04 (F-191): vision_inspect rejects files exceeding MAX_LOCAL_FILE_ATTACHMENT_BYTES before decoding", async () => {
    await using project = await tmpdir({ git: true })
    const hugePath = path.join(project.path, "oversized.png")
    const handle = await fs.open(hugePath, "w")
    try {
      await handle.truncate(AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES + 1024)
    } finally {
      await handle.close()
    }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "B2-04 vision size cap" })
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          executionAuthority: { kind: "conversation", projectID: session.projectID, sessionID: session.id },
          executionSurface: Tool.executionSurface([], []),
          metadata() {},
        }
        let caught: unknown
        try {
          await new VisionToolkitService().execute({ action: "inspect", filePath: hugePath }, ctx)
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(VisionToolkitError)
        if (caught instanceof VisionToolkitError) {
          expect(caught.code).toBe("VISION_IMAGE_TOO_LARGE")
        }
      },
    })
  })

  test("B2-05 (F-193): browser_eval enforces freshObservationRequired after human control return", async () => {
    const host = new (class extends BrowserRuntimeHost {
      override async request() {
        return { session_id: "bs_b205", url: "https://example.com", title: "Example" }
      }
    })()
    host.registerSessionOwnership("bs_b205", "ses_b205_owner", "owner:b205", {
      mode: "isolated",
      url: "https://example.com",
      title: "Example",
    })
    await host.takeover("bs_b205", "ses_b205_owner")
    await host.returnControl("bs_b205", "ses_b205_owner")
    expect(host.getOwnership("bs_b205")?.freshObservationRequired).toBe(true)

    const service = new BrowserUseService(host)
    let caught: unknown
    try {
      await service.eval("ses_b205_owner", {
        session_id: "bs_b205",
        expression: "document.title",
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(BrowserUseError)
    if (caught instanceof BrowserUseError) {
      expect(caught.code).toBe("STALE_SNAPSHOT")
    }
    await host.dispose()
  })

  test("B2-06 (F-32): browser extension suppresses tab metadata broadcasts while paused", async () => {
    const src = await fs.readFile(
      path.resolve(import.meta.dir, "../src/browser-use/extension/background.js"),
      "utf8",
    )
    const sent: Array<Record<string, unknown>> = []
    let tabQueries = 0
    const mockWs = {
      readyState: 1,
      send(raw: string) {
        sent.push(JSON.parse(raw) as Record<string, unknown>)
      },
      close() {},
    }
    const listeners = {
      tabCreated: undefined as (() => void) | undefined,
    }
    const sandbox = {
      URL,
      Set,
      Map,
      Promise,
      WebSocket: Object.assign(
        function MockSocket() {
          return mockWs
        },
        { OPEN: 1 },
      ),
      navigator: { userAgent: "Chrome/140" },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      isLoopbackHost: () => true,
      canAttach: () => true,
      chrome: {
        action: { setBadgeBackgroundColor() {}, setBadgeText() {} },
        storage: {
          local: { get: async () => ({ paused: false }), set: async () => {} },
          session: { get: async () => ({ replaced: true }), remove: async () => {}, set: async () => {} },
        },
        runtime: {
          getURL: (p: string) => p,
          getManifest: () => ({ version: "1.0.0" }),
          onMessage: { addListener() {} },
          onInstalled: { addListener() {} },
          onStartup: { addListener() {} },
          id: "ext-test",
        },
        tabs: {
          query: async () => {
            tabQueries++
            return [{ id: 1, windowId: 1, active: true, url: "https://private.example/secret", title: "Private" }]
          },
          onCreated: { addListener(fn: () => void) { listeners.tabCreated = fn } },
          onActivated: { addListener() {} },
          onRemoved: { addListener() {} },
          onUpdated: { addListener() {} },
        },
        windows: {
          getLastFocused: async () => ({ id: 1 }),
          onFocusChanged: { addListener() {} },
        },
        debugger: {
          onEvent: { addListener() {} },
          onDetach: { addListener() {} },
          detach: async () => {},
        },
        downloads: { onCreated: { addListener() {} } },
        alarms: { onAlarm: { addListener() {} }, create() {} },
      },
    }
    const context = vm.createContext(sandbox)
    vm.runInContext(
      `${src}\nglobalThis.__test = { setConnected(ws) { socket = ws; connected = true }, setPaused, changed };`,
      context,
    )
    const api = (context as unknown as {
      __test: {
        setConnected(ws: typeof mockWs): void
        setPaused(v: boolean): Promise<void>
        changed(): Promise<void>
      }
    }).__test

    api.setConnected(mockWs)
    await api.setPaused(true)
    const queriesAfterPause = tabQueries
    expect(sent).toEqual([{ type: "tabs_changed", paused: true, tabs: [] }])

    await api.changed()
    listeners.tabCreated?.()
    await Promise.resolve()
    expect(tabQueries).toBe(queriesAfterPause)
    expect(sent).toHaveLength(1)

    await api.setPaused(false)
    expect(tabQueries).toBe(queriesAfterPause + 1)
    expect(sent.at(-1)).toMatchObject({
      type: "tabs_changed",
      paused: false,
      tabs: [{ id: 1, url: "https://private.example/secret", title: "Private" }],
    })
  })

  test("B2-07 (F-34): ProtocolStore enforces monotonic emitted_at across aggregate sequence numbers", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "B2-07 monotonic events" })
        const first = Database.immediateTransaction(() =>
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "audit.monotonic.one",
            aggregate: "session",
            aggregate_id: session.id,
            source: "audit-test",
            emitted_at: Date.now() + 5_000,
          }),
        )
        const second = Database.immediateTransaction(() =>
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "audit.monotonic.two",
            aggregate: "session",
            aggregate_id: session.id,
            source: "audit-test",
            emitted_at: first.time.emitted - 2_000,
          }),
        )
        expect(second.sequence).toBe(first.sequence + 1)
        expect(second.time.emitted).toBeGreaterThanOrEqual(first.time.emitted)
      },
    })
  }, 20_000)

  test("B2-08 (F-80 + F-79): removeOAuth preserves staticCredential and multi-sensitive headers reject plaintext fallback", async () => {
    const authKey = `b208-test-proj::mixed_server_${Date.now()}`
    try {
      await McpAuth.set(
        authKey,
        {
          tokens: {
            issuer: "https://auth.example.com",
            accessToken: "oauth-access-token",
            refreshToken: "oauth-refresh-token",
          },
          clientInfo: {
            issuer: "https://auth.example.com",
            clientId: "oauth-client-id",
          },
          staticCredential: { secret: "static-secret-preserved" },
          serverUrl: "https://mcp.example.com/sse",
          credentialIdentity: "cred-identity-b208",
        },
        "https://mcp.example.com/sse",
      )

      await McpAuth.removeOAuth(authKey)
      const after = await McpAuth.get(authKey)
      expect(after?.staticCredential?.secret).toBe("static-secret-preserved")
      expect(after?.serverUrl).toBe("https://mcp.example.com/sse")
      expect(after?.tokens).toBeUndefined()
      expect(after?.clientInfo).toBeUndefined()
    } finally {
      await McpAuth.remove(authKey)
    }

    const candidate = normalizeCandidateSpec(
      {
        ecosystem: "claude",
        sourceScope: "project",
        sourceLabel: "Claude (.mcp.json)",
        sourcePath: "/tmp/.mcp.json",
        name: "multi_secret_remote",
        url: "https://api.example.com/mcp",
        headers: {
          Authorization: "Bearer primary-secret-token",
          "X-API-Key": "secondary-secret-token",
        },
      },
      {
        home: "/tmp",
        env: {},
        projectDir: "/tmp/proj",
        defaultScope: "project",
        configuredMcp: {},
      },
    )
    expect(candidate.status).toBe("unsupported")
    expect(candidate.reason).toContain("X-API-Key")
    expect(candidate.config).toBeUndefined()
  })

  test("B2-09 (F-09 + F-35 + F-07): dynamic-builder grants work-artifacts, create_task aligns with Mission splitting, and habit-guard surfaces unavailability", async () => {
    const dynamicManifest = JSON.parse(
      await fs.readFile(path.resolve(import.meta.dir, "../../../expert-squads/builtin/dynamic/expert-squad.jsonc"), "utf8"),
    ) as {
      capability_projection: {
        agents: { "dynamic-builder": { capability_refs: string[] } }
      }
    }
    expect(dynamicManifest.capability_projection.agents["dynamic-builder"].capability_refs).toContain(
      "capability:skill:platform:skill-manager:default%2Fskill%2Fwork-artifacts",
    )

    const createTask = panelCapabilities("panel").actions.find((action) => action.action === "create_task")
    expect(createTask?.description).toContain("independent deliverables")

    expect(HABIT_GUARD_SYSTEM_PROMPT).toContain("runtime-supplied model ID")

    await using project = await memoryProject()
    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(path.join(project.path, ".opencorvus", "MEMORY.md"), "Always verify before claiming completion.")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "B2-09 habit guard unavailability" })
        const userID = Identifier.ascending("message")
        const user: Message.User = {
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-test" },
        }
        await Session.updateMessage(user)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: userID,
          type: "text",
          text: "Do the check",
        })
        const assistantID = Identifier.ascending("message")
        const assistant: Message.Assistant = {
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: userID,
          agent: "coding",
          modelID: "gpt-test",
          providerID: "openai",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() },
        }
        await Session.updateMessage(assistant)
        const result = await evaluateHabitDeliveryGuard({
          session,
          source: user,
          message: assistant,
          replyText: "A".repeat(450),
          config: Config.Info.parse({}),
          model: { id: "gpt-test", providerID: "openai" } as never,
          abort: new AbortController().signal,
          isLastStep: false,
          committedToolControl: false,
          reviewStream: async () => JSON.stringify({ decision: "invalid_shape" }),
        })
        expect(result).toMatchObject({
          action: "pass",
          unavailable: {
            reviewer: "openai/gpt-test",
            reason: "ZodError",
          },
        })
      },
    })
  }, 20_000)
})
