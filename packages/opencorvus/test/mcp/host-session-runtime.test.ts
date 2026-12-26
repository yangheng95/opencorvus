import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { ensureMissionSession } from "@/mission/session"
import type { MCP } from "@/mcp"
import * as ScopedTools from "@/mcp/scoped-tools"
import * as ScopedConnections from "@/mcp/scoped-connections"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { SessionProcessor } from "@/session/processor"
import { EngineService } from "@/task-api"
import { Worktree } from "@/worktree"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { resolveTestCapabilityTools } from "../fixture/capability-occurrence"

function providerModel(): Provider.Model {
  return {
    id: "host-session-runtime-model",
    providerID: "host-session-runtime-provider",
    name: "Host Session Runtime Model",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { id: "host-session-runtime-model", npm: "@ai-sdk/anthropic" },
    options: {},
  } as Provider.Model
}

const SAMPLE_MCP_CONFIG = {
  alpha_mcp: {
    type: "remote" as const,
    transport: "streamable-http" as const,
    url: "https://alpha.example.test/mcp",
    enabled: true,
  },
  beta_mcp: {
    type: "remote" as const,
    transport: "streamable-http" as const,
    url: "https://beta.example.test/mcp",
    enabled: true,
  },
}

const localServer = (...names: string[]) => ({
  type: "local" as const,
  command: [
    process.execPath,
    "-e",
    `
    import readline from "node:readline"
    const tools = ${JSON.stringify(names)}.map(name => ({ name, inputSchema: { type: "object" } }))
    readline.createInterface({ input: process.stdin }).on("line", line => {
      const { id, method } = JSON.parse(line)
      if (id === undefined) return
      const result = method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : { tools }
      console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
    })
  `,
  ],
})

const localCatalog = { alpha_mcp: localServer("ping"), beta_mcp: localServer("status", "query") }

const ownerID = (sessionID: string, serverName: string) => `session:${sessionID}:mcp:${serverName}`

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("host-owned native Session MCP composition", () => {
  test("publishes external project MCP inventory through independent owners for one native Session", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionID = "ses_host_native_mcp"
        try {
          await Config.updateProjectPatch({ mcp: localCatalog })
          const config = await Config.get()
          await HostSessionMcpRuntime.prepareCatalog(config, sessionID, ["alpha_mcp", "beta_mcp"])
          const discoveredServers = HostSessionMcpRuntime.catalogSnapshots(sessionID).flatMap(({ owner }) =>
            owner.entries.map((entry) => ({ key: entry.server_id, connectionIdentity: entry.connection_identity })),
          )
          const names = HostSessionMcpRuntime.catalogSnapshots(sessionID)
            .flatMap((snapshot) => Object.keys(snapshot.tool_bindings))
            .sort()
          expect(names).toEqual(["alpha_mcp_ping", "beta_mcp_query", "beta_mcp_status"])
          expect(discoveredServers).toEqual([
            { key: "alpha_mcp", connectionIdentity: ownerID(sessionID, "alpha_mcp") },
            { key: "beta_mcp", connectionIdentity: ownerID(sessionID, "beta_mcp") },
          ])
        } finally {
          await HostSessionMcpRuntime.dispose(sessionID)
        }
      },
    })
  }, 60_000)

  test("ensures exact Host Session MCP parents without closing an already recovered sibling", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionID = "ses_host_exact_recovery"
        try {
          await Config.updateProjectPatch({ mcp: localCatalog })
          const config = await Config.get()
          await HostSessionMcpRuntime.prepareCatalog(config, sessionID, ["alpha_mcp", "beta_mcp"])
          const originals = new Map(
            HostSessionMcpRuntime.catalogSnapshots(sessionID).map((snapshot) => [snapshot.owner.owner_id, snapshot]),
          )
          const originalAlpha = originals.get(ownerID(sessionID, "alpha_mcp"))
          const originalBeta = originals.get(ownerID(sessionID, "beta_mcp"))
          if (!originalAlpha || !originalBeta) throw new Error("Host Session MCP owners were not prepared.")

          await HostSessionMcpRuntime.dispose(sessionID)
          await HostSessionMcpRuntime.ensureCatalog(config, sessionID, ["alpha_mcp"])
          const afterAlpha = HostSessionMcpRuntime.catalogSnapshots(sessionID).map((item) => item.owner.owner_id)
          await HostSessionMcpRuntime.ensureCatalog(config, sessionID, ["beta_mcp"])

          expect({
            afterAlpha,
            afterDisposeAndPrepare: HostSessionMcpRuntime.catalogSnapshots(sessionID).map((item) => ({
              ownerID: item.owner.owner_id,
              revision: item.owner_revision,
              toolIDs: item.tool_ids,
            })),
          }).toEqual({
            afterAlpha: [ownerID(sessionID, "alpha_mcp")],
            afterDisposeAndPrepare: expect.arrayContaining([
              {
                ownerID: ownerID(sessionID, "alpha_mcp"),
                revision: originalAlpha.owner_revision,
                toolIDs: originalAlpha.tool_ids,
              },
              {
                ownerID: ownerID(sessionID, "beta_mcp"),
                revision: originalBeta.owner_revision,
                toolIDs: originalBeta.tool_ids,
              },
            ]),
          })
        } finally {
          await HostSessionMcpRuntime.dispose(sessionID)
        }
      },
    })
  }, 60_000)

  test("resolves a real native Mission through the host Session MCP owner", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ mcp: SAMPLE_MCP_CONFIG })
        const model = providerModel()
        const config = await Config.get()
        const mission = await ensureMissionSession({
          missionID: "native-host-session-mcp",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "user",
          author: "mission",
          agent: "mission",
          time: { created: Date.now() },
          model: { providerID: model.providerID, modelID: model.id },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: user.id,
          type: "text",
          text: "Resolve the exact native Mission Tool surface.",
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: user.id,
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          agent: "mission",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        })
        if (assistant.role !== "assistant") throw new Error("Expected the Mission assistant message")
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: mission.id,
          model,
          abort: new AbortController().signal,
        })
        const resolved: Array<{ key: string; connectionIdentity: string | undefined }> = []
        const native = spyOn(ScopedTools, "inspectScopedCapabilitySnapshot").mockImplementation(async (input) => {
          resolved.push({ key: input.key, connectionIdentity: input.connectionIdentity })
          return {
            tool_definitions: [],
            prompt_definitions: [],
            resource_definitions: [],
            inventory_revision: "2".repeat(64),
          }
        })
        try {
          const runtime = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("mission", { config }))
          const { tools } = await resolveTestCapabilityTools({
            agent: runtime,
            agentID: "mission",
            model,
            session: mission,
            assistant,
            processor,
            messages: await Session.messages({ sessionID: mission.id }),
            config,
            activeLocalRefs: ["wait"],
          })
          expect(resolved.map((entry) => entry.key).sort()).toEqual(["alpha_mcp", "beta_mcp"])
          expect(
            HostSessionMcpRuntime.catalogSnapshots(mission.id)
              .map((snapshot) => snapshot.owner.owner_id)
              .sort(),
          ).toEqual([ownerID(mission.id, "alpha_mcp"), ownerID(mission.id, "beta_mcp")].sort())
          expect(Object.keys(tools)).toEqual(
            expect.arrayContaining(["apply_patch", "bash", "capability_search", "wait"]),
          )
        } finally {
          native.mockRestore()
        }
      },
    })
  }, 60_000)

  test("deleting a cross-directory Session tree settles each exact active runtime owner", async () => {
    await using project = await memoryProject()
    const nestedDirectory = await Instance.provide({
      directory: project.path,
      fn: async () => (await Worktree.create({ name: "cross-directory-runtime" })).directory,
    })
    const closed = new Map<string, number>()
    const owners = new Map<string, MCP.ScopedConnectionOwner>()
    const createOwner = spyOn(ScopedConnections, "createScopedConnectionOwner").mockImplementation((id) => {
      const owner: MCP.ScopedConnectionOwner = {
        id,
        catalogSnapshot() {
          return { owner_id: id, owner_revision: "0".repeat(64), entries: [] }
        },
        async close() {
          closed.set(id, (closed.get(id) ?? 0) + 1)
        },
      }
      owners.set(id, owner)
      return owner
    })
    const inspect = spyOn(ScopedTools, "inspectScopedCapabilitySnapshot").mockResolvedValue({
      tool_definitions: [],
      prompt_definitions: [],
      resource_definitions: [],
      inventory_revision: "3".repeat(64),
    })
    try {
      const root = await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({ mcp: SAMPLE_MCP_CONFIG })
          const session = await Session.create({ kind: "root", title: "Cross-directory runtime root" })
          await HostSessionMcpRuntime.prepareCatalog(await Config.get(), session.id, ["alpha_mcp"])
          return session
        },
      })
      const { child, unrelated } = await Instance.provide({
        directory: nestedDirectory,
        fn: async () => {
          await Config.updateProjectPatch({ mcp: SAMPLE_MCP_CONFIG })
          const child = await Session.create({
            kind: "assistant",
            parentID: root.id,
            title: "Cross-directory runtime child",
          })
          const unrelated = await Session.create({ kind: "root", title: "Unrelated retained runtime" })
          const config = await Config.get()
          await HostSessionMcpRuntime.prepareCatalog(config, child.id, ["alpha_mcp"])
          await HostSessionMcpRuntime.prepareCatalog(config, unrelated.id, ["alpha_mcp"])
          return { child, unrelated }
        },
      })

      await Instance.provide({
        directory: project.path,
        fn: () => EngineService.deleteSession(root.id, { projectID: root.projectID }),
      })

      expect(
        [root.id, child.id, unrelated.id].map((id) => ({
          owner: ownerID(id, "alpha_mcp"),
          closed: closed.get(ownerID(id, "alpha_mcp")) ?? 0,
        })),
      ).toEqual([
        { owner: ownerID(root.id, "alpha_mcp"), closed: 1 },
        { owner: ownerID(child.id, "alpha_mcp"), closed: 1 },
        { owner: ownerID(unrelated.id, "alpha_mcp"), closed: 0 },
      ])

      await Instance.provide({
        directory: nestedDirectory,
        fn: async () => {
          const before = owners.size
          await HostSessionMcpRuntime.prepareCatalog(await Config.get(), unrelated.id, ["alpha_mcp"])
          expect(owners.size).toBe(before)
          await HostSessionMcpRuntime.dispose(unrelated.id)
        },
      })
      expect(closed.get(ownerID(unrelated.id, "alpha_mcp"))).toBe(1)
    } finally {
      inspect.mockRestore()
      createOwner.mockRestore()
    }
  }, 60_000)
})

test("session replacements publish whole generations and a rejected catalog preserves the committed prompts", async () => {
  const { default: path } = await import("node:path")
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const id = "ses_generation"
    const attach = (name: string, initialize?: () => Promise<() => void>) =>
      HostSessionMcpRuntime.attachSessionServers(id, {
        [name]: { type: "local", command: [process.execPath, path.join(import.meta.dir, "../fixture/acp-editor-mcp.ts"), name] },
      }, new AbortController().signal, initialize)
    const original = await attach("original")
    const snapshot = HostSessionMcpRuntime.catalogSnapshots(id)[0]!.owner.owner_id
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const replacing = attach("rejected", async () => {
      held.resolve()
      await release.promise
      expect(HostSessionMcpRuntime.attachedPrompts(id)["rejected:editor_report"]?.description).toBe("rejected")
      throw new Error("command catalog rejected")
    })
    await held.promise
    expect(HostSessionMcpRuntime.attachedServerNames(id)).toEqual(["original"])
    release.resolve()
    const rejection = await replacing.catch((error: unknown) => error)
    if (rejection instanceof AggregateError) throw rejection
    expect(rejection).toMatchObject({ message: "command catalog rejected" })
    expect(HostSessionMcpRuntime.catalogSnapshots(id).map(row => row.owner.owner_id)).toEqual([snapshot])
    const prompt = HostSessionMcpRuntime.attachedPrompts(id)["original:editor_report"]!
    expect((await prompt.read({ date: "2026-12-25" })).messages[0]?.content)
      .toMatchObject({ text: "Read the 2026-12-25 report for all topics." })
    const [alpha, beta] = await Promise.all([attach("alpha"), attach("beta")])
    await original()
    await alpha()
    expect(HostSessionMcpRuntime.attachedServerNames(id)).toEqual(["beta"])
    expect(Object.keys(HostSessionMcpRuntime.attachedPrompts(id))).toEqual(["beta:editor_report"])
    await beta()
    expect(HostSessionMcpRuntime.catalogSnapshots(id)).toEqual([])
  } })
}, 60_000)
