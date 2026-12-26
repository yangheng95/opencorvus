import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ChannelCatalog } from "@opencorvus-ai/channel-config"
import { AgentProfileRegistry } from "@/agent/profile"
import { GlobalBus } from "@/bus/global"
import { CapabilityRules } from "@/capability/rules"
import { configForDisplay } from "@/cli/config-display"
import { Config } from "@/config/config"
import { redactConfigForDiagnostics } from "@/config/core"
import { runtimeConfigsEqual } from "@/config/peers"
import { Identifier } from "@/id/id"
import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { publicProvider } from "@/provider/provider-declarations"
import { parseToolSchemaBudgetRatio } from "@/runtime/turn-budget"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { ExpertSquadAuthorParameters, buildExpertSquadAuthorDefinition } from "@/tool/expert-squad-author"
import { CanonicalCache } from "@/util/canonical-cache"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { toolSchemaModel } from "./fixture/tool-schema-model"

afterEach(resetMemoryDatabase)

test("diagnostics and command output honor every catalog secret and nested credentials", () => {
  const channels = (value: string) => Object.fromEntries(ChannelCatalog.map(channel => [
    channel.id,
    Object.fromEntries(channel.fields.filter(field => field.type === "secret").map(field => [field.key, value])),
  ]))
  const config = {
    channel: channels("sample"),
    network: { proxy: { username: "operator", password: "sample" } },
    provider: { local: { options: { apiKey: "sample", headers: { "X-Private": "sample" } } } },
    mcp: { helper: { environment: { SERVICE_AUTH_TOKEN: "sample", PGPASSWORD: "secret", LANG: "{env:LANG}" } } },
    nested: [{ clientSecret: "sample", token_budget: 42 }],
  }
  const safe = {
    channel: channels("<redacted>"),
    network: { proxy: { username: "operator", password: "<redacted>" } },
    provider: { local: { options: { apiKey: "<redacted>", headers: { "X-Private": "<redacted>" } } } },
    mcp: { helper: { environment: { SERVICE_AUTH_TOKEN: "<redacted>", PGPASSWORD: "<redacted>", LANG: "{env:LANG}" } } },
    nested: [{ clientSecret: "<redacted>", token_budget: 42 }],
  }
  expect(redactConfigForDiagnostics(config)).toEqual(safe)
  expect(configForDisplay({ config })).toEqual({ config: safe })
  expect(config.network.proxy.password).toBe("sample")
})

test("a committed project event has the public projection while runtime credentials remain usable", async () => {
  await using project = await memoryDirectory()
  const events: unknown[] = []
  const listener = (event: { directory?: string; payload: { type?: string } }) => {
    if (event.directory === project.path && event.payload.type === Config.Event.ProjectChanged.type) events.push(event.payload)
  }
  GlobalBus.on("event", listener)
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const proxy = { username: "operator", password: "sample", url: "http://127.0.0.1:8877" }
      await Config.updateProjectPatch({ network: { proxy } })
      expect((await Config.get()).network?.proxy).toMatchObject(proxy)
      expect(events).toMatchObject([{
        type: "project.config.changed",
        properties: { network: { proxy: { ...proxy, password: "<redacted>" } } },
      }])
    } })
  } finally {
    GlobalBus.off("event", listener)
  }
}, 60_000)

test.each(["provider", "model"])("%s header identity follows the last case-insensitive assignment", level => {
  const config = (headers: Record<string, string>) => Config.Info.parse({
    provider: { example: level === "provider" ? { options: { headers } } : { models: { chat: { headers } } } },
  })
  const left = config({ "X-Route": "alpha", "x-route": "beta" })
  expect(runtimeConfigsEqual(left, config({ "x-route": "beta", "X-Route": "alpha" }))).toBe(false)
  expect(runtimeConfigsEqual(left, config({ "X-ROUTE": "beta" }))).toBe(true)
})

test("the public model retains routing metadata and masks header and variant credentials", () => {
  const headers = { "X-Tenant-Token-Value": "sample", "X-Region": "west" }
  const model = {
    ...toolSchemaModel("test"), headers, options: { headers },
    variants: { fast: { headers, nested: { apiKey: "sample", limit: 20 } } },
  }
  const provider = publicProvider({ id: "openai", name: "Example", env: [], source: "config", options: {}, models: { test: model } })
  const visible = { "X-Tenant-Token-Value": "<redacted>", "X-Region": "west" }
  expect(provider.models.test).toMatchObject({
    headers: visible, options: { headers: visible },
    variants: { fast: { headers: visible, nested: { apiKey: "<redacted>", limit: 20 } } },
  })
})

test("retained session deletion changes the public artifact read from 200 to 404", async () => {
  await using project = await memoryDirectory()
  const record = await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({
      kind: "assistant", title: "Review", metadata: { globalChatStart: { request_id: "retained-review" } },
    })
    const user = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user", agent: "chat",
      time: { created: 1 }, model: { providerID: "example", modelID: "review" },
    })
    const message = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID: session.id, role: "assistant", author: "chat", agent: "chat",
      parentID: user.id, time: { created: 1, completed: 2 }, providerID: "example", modelID: "review",
      path: { cwd: project.path, root: project.path }, cost: 0,
      tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    return publishInteractiveArtifact({
      sessionID: session.id, messageID: message.id,
      payload: { renderer: "diff@1", schemaVersion: "1", title: "Review", language: "plaintext", original: "a", modified: "b" },
    })
  } })
  const headers = { "x-opencorvus-directory": project.path }
  const sessionPath = `/session/${record.sessionID}`
  const read = () => Server.App().request(`${sessionPath}/interactive-artifact/${record.id}`, { headers })
  expect((await read()).status).toBe(200)
  const deletion = await Server.App().request(sessionPath, { method: "DELETE", headers })
  expect(await deletion.json()).toMatchObject({ status: "tombstoned", sessionHistoryRetained: true })
  expect((await read()).status).toBe(404)
}, 60_000)

test("read-only delegation overrides full access for concrete mixed-tool mutations", async () => {
  const profile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly: true })
  const permission = AgentProfileRegistry.mergeDelegatedPermissions(profile, CapabilityRules.fromConfig("allow"))
  expect(profile.toolSet.defaultSwitches.skill_market).toBe(false)
  expect(CapabilityRules.evaluate("skill_market", "*", permission).action).toBe("deny")
  expect(isWorkspaceReadOnlyBuiltin("skill_market", { action: "inspect" })).toBe(true)
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ permission_mode: "full_access" })
    const parent = await Session.create({ kind: "assistant", title: "Parent" })
    const child = await Session.create({
      kind: "assistant", title: "Review", parentID: parent.id, permission,
      metadata: { delegation: { kind: "session-local", profileID: profile.id, readOnly: true } },
    })
    for (const [toolName, args] of [
      ["skill_market", { action: "install" }],
      ["skill_market", { action: "remove" }],
      ["skill_market", { action: "update" }],
      ["run_script", { allow_mutations: true }],
      ["todo", { action: "write", todos: [] }],
    ] as const) {
      await expect(PermissionAuthority.authorizeAndExecute({
        projectID: child.projectID, sessionID: child.id, messageID: Identifier.ascending("message"),
        toolCallID: Identifier.ascending("call"), providerKind: "builtin", providerID: toolName, toolName, args,
      }, async () => "authorized")).rejects.toMatchObject({
        name: "PermissionDeniedError", data: { sessionID: child.id, toolName },
      })
    }
    const explorer = await Session.create({ kind: "explore", title: "Explore", parentID: parent.id })
    await expect(PermissionAuthority.authorizeAndExecute({
      projectID: explorer.projectID, sessionID: explorer.id, messageID: Identifier.ascending("message"),
      toolCallID: Identifier.ascending("call"), providerKind: "builtin", providerID: "skill_market",
      toolName: "skill_market", args: { action: "install" },
    }, async () => "authorized")).rejects.toMatchObject({
      name: "PermissionDeniedError", data: { sessionID: explorer.id, toolName: "skill_market" },
    })
  } })
}, 60_000)

test("ambient server credentials are stripped while explicit child values are preserved", () => {
  const base = { OPENCORVUS_SERVER_PASSWORD: "ambient", OPENCORVUS_SERVER_USERNAME: "host", LANG: "en" }
  const expected = { LANG: "en", PYTHONIOENCODING: "utf-8", WSL_UTF8: "1" }
  expect(sanitizeShellEnvironment(base)).toEqual(expected)
  if (process.platform === "win32") {
    expect(sanitizeShellEnvironment({ ...base, OpenCorvus_Server_Password: "other" })).toEqual(expected)
  }
  expect(sanitizeShellEnvironment(base, { OPENCORVUS_SERVER_PASSWORD: "declared" }))
    .toEqual({ ...expected, OPENCORVUS_SERVER_PASSWORD: "declared" })
})

test("integrity workers receive the platform review execution contract in the v2 manifest", () => {
  const agent = { label: "Reviewer", description: "Check evidence", base_role: "integrity", prompt: "Review." }
  const definition = buildExpertSquadAuthorDefinition(ExpertSquadAuthorParameters.parse({
    schema_version: 2, namespace: "test", id: "review-squad", label: "Review", description: "Check a report",
    version: "2026.12.27.1", product_pillars: ["work"], readme: "# Review",
    selector: { summary: "Check evidence", selection_guidance: "For reviews", instructions: "Review a report" },
    scheduler: { prompt: "Assign the review." },
    agents: { reviewer: agent, verifier: { ...agent, execution_contract: "platform_integrity_review" } },
  }))
  const contract = { base_role: "integrity", execution_contract: "platform_integrity_review" }
  expect(definition.manifest.capability_projection.agents).toMatchObject({ reviewer: contract, verifier: contract })
})

test("a missing scoped ratio uses the declared budget default", () => {
  const previous = process.env.OPENCORVUS_TOOL_SCHEMA_BUDGET_RATIO
  try {
    process.env.OPENCORVUS_TOOL_SCHEMA_BUDGET_RATIO = "0.91"
    expect([parseToolSchemaBudgetRatio(undefined), parseToolSchemaBudgetRatio("0.7")]).toEqual([0.5, 0.7])
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_TOOL_SCHEMA_BUDGET_RATIO
    else process.env.OPENCORVUS_TOOL_SCHEMA_BUDGET_RATIO = previous
  }
})

test("the canonical cache promotes reads and conditionally detaches the exact stored value", () => {
  const cache = new CanonicalCache<string>(2)
  const [a, b, c] = ["a", "b", "c"].map(value => canonicalDigestSource("cache", value))
  cache.set(a, "first")
  cache.set(b, "second")
  expect(cache.get(a)).toBe("first")
  cache.delete(b, "obsolete")
  cache.set(c, "third")
  expect([cache.get(a), cache.get(c), cache.clear()]).toEqual(["first", "third", 2])
})

test.each(["direct", "script"] as const)("MCP %s after-hook receives text and can replace the normalized result", async via => {
  await using project = await memoryDirectory()
  const tool = "review_echo"
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [
      { id: "discover", name: "capability_search", arguments: { queries: [tool] } },
      via === "direct" ? { id: "inspect", name: tool, arguments: { value: "ping" } }
        : { id: "inspect", name: "run_script", arguments: {
            code: `const result = await tools.call("${tool}", { value: "ping" }); return [result.title, result.output, result.metadata.rows].join("|")`,
          } },
    ],
  })
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const state = path.join(project.path, "state.json")
      await fs.writeFile(state, JSON.stringify({ version: 1, records: ["first", "second"] }))
      const model = { providerID: "local-review", modelID: "session-prompt-owner-model" }
      const server = path.resolve(import.meta.dir, "fixture/search-native-mcp-server.mjs")
      await Config.updateProjectPatch({
        permission_mode: "full_access",
        mcp: { review: { type: "local", command: [process.execPath, server, state, path.join(project.path, "calls.jsonl")] } },
        primary_assistant_capabilities: { work: { mcp_servers: { policy: "explicit", enabled: ["review"] } } },
        provider: { [model.providerID]: controlledProviderDefinition(model.modelID, provider.apiURL) },
      })
      const session = await Session.create({ kind: "assistant", title: "MCP review" })
      const received: unknown[] = []
      await (await Plugin.extensionHost()).register({
        id: "test:review-output", kind: "js-plugin",
        register(ctx) {
          ctx.registerHook("tool.execute.after", (_event, input, output) => {
            if (!input || typeof input !== "object" || !("tool" in input) || input.tool !== tool) return
            if (!output || typeof output !== "object") throw new Error("Expected a tool result")
            received.push(structuredClone(output))
            Object.assign(output, { title: "Review", output: "reviewed", metadata: { rows: 2 } })
          })
        },
      })
      await SessionPrompt.prompt({
        sessionID: session.id, author: "user", agent: "work", model,
        parts: [{ type: "text", text: "Check the echo response." }],
      })
      expect(received).toMatchObject([{
        title: via === "direct" ? "" : tool,
        output: JSON.stringify(["first", "second"]),
        metadata: { truncated: false },
      }])
      const history = await Session.messages({ sessionID: session.id })
      const result = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "inspect")
      expect(result).toMatchObject({ state: via === "direct"
        ? { status: "completed", title: "Review", output: "reviewed", metadata: { rows: 2 } }
        : { status: "completed", output: "Result:\nReview|reviewed|2" } })
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)
