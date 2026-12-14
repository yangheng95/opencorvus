import { afterEach, describe, expect, test } from "bun:test"
import { Server } from "../../src/server/server"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { Instance } from "../../src/project/instance"
import { Config } from "../../src/config/config"
import { CapabilityRules } from "../../src/capability/rules"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { ConversationCapability } from "../../src/conversation/capability"
import { HostSessionMcpRuntime } from "../../src/mcp/host-session-runtime"
import { BROWSER_USE_TOOL_IDS } from "../../src/browser-use/protocol"
import { COMPUTER_USE_TOOL_IDS } from "../../src/computer-use/protocol"
import { prepareConversationMcpCatalog } from "../fixture/conversation-mcp"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

describe("native conversation capability routes", () => {
  test("projects truthful default auto-authorized skills and MCP servers for Chat and Work", async () => {
    await using project = await memoryProject()
    const headers = { "x-opencorvus-directory": project.path }
    const [workResponse, chatResponse] = await Promise.all([
      Server.App().request("/work/capability", { headers }),
      Server.App().request("/chat/capability", { headers }),
    ])

    expect(workResponse.status).toBe(200)
    expect(chatResponse.status).toBe(200)
    const workSettings = (await workResponse.json()) as {
      scope: { kind: string; directory: string }
      agent_id: string
      tools: { declared: string[] }
      skills: {
        policy: string
        effective_refs: string[]
        items: Array<{ ref: string; effective: boolean; override: string; source: string }>
        installed: Array<{ name: string }>
      }
      mcp: {
        policy: string
        effective_server_refs: string[]
        items: Array<{ ref: string; effective: boolean; override: string; source: string }>
        configured_server_refs: string[]
      }
    }
    const chatSettings = (await chatResponse.json()) as {
      agent_id: string
      skills: { policy: string; effective_refs: string[] }
      mcp: { policy: string; effective_server_refs: string[]; configured_server_refs: string[] }
    }
    expect(workSettings).toMatchObject({
      scope: { kind: "project", directory: project.path },
      agent_id: "work",
      skills: { policy: "auto" },
      mcp: { policy: "auto" },
    })
    expect(chatSettings).toMatchObject({
      agent_id: "chat",
      skills: { policy: "auto" },
      mcp: { policy: "auto" },
    })
    expect(workSettings.skills.effective_refs).toEqual(
      expect.arrayContaining(["work-artifacts", "design-taste-frontend", "web-artifacts-builder", "research-report"]),
    )
    expect(chatSettings.skills.effective_refs).toEqual(
      expect.arrayContaining(["design-taste-frontend", "web-artifacts-builder", "research-report"]),
    )
    expect(workSettings.skills.installed.map((skill) => skill.name)).toContain("work-artifacts")
    expect(workSettings.mcp.configured_server_refs).toEqual([])
    expect(workSettings.mcp.effective_server_refs).toEqual([])
    expect(chatSettings.mcp.configured_server_refs).toEqual([])
    expect(chatSettings.mcp.effective_server_refs).toEqual([])
    expect(workSettings.tools.declared).toEqual(
      expect.arrayContaining([
        "skill",
        ...BROWSER_USE_TOOL_IDS,
        ...COMPUTER_USE_TOOL_IDS,
        "work_artifact_inspect",
        "work_artifact_author",
        "work_artifact_validate",
        "work_artifact_deliver",
      ]),
    )
    // Switching MCP policy to explicit empties effective MCP servers cleanly while leaving skills untouched.
    const explicitPatch = await Server.App().request("/work/capability", {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ kind: "policy", domain: "mcp_servers", policy: "explicit" }),
    })
    expect(explicitPatch.status).toBe(200)
    const explicitWork = (await explicitPatch.json()) as typeof workSettings
    expect(explicitWork.mcp.policy).toBe("explicit")
    expect(explicitWork.mcp.effective_server_refs).toEqual([])
    expect(explicitWork.skills.effective_refs).toEqual(workSettings.skills.effective_refs)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const catalog = await prepareConversationMcpCatalog(config, "work", "explicit-work-catalog")
        expect(catalog.names).toEqual([])
      },
    })
  }, 90_000)

  test("live MCP edits require an existing connection even when its name was once built in", async () => {
    await using project = await memoryProject()
    const headers = { "content-type": "application/json", "x-opencorvus-directory": project.path }
    const patch = (path: string, input: unknown) => Server.App().request(path, {
      method: "PATCH", headers, body: JSON.stringify(input),
    })
    const assign = (ref: string) => patch("/work/capability", { kind: "mcp_server", ref, state: "disabled" })
    const missing = await assign("browser")
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({
      data: { message: "work mcp_servers references an unknown MCP server: browser" },
    })
    const connection = { type: "local", command: ["vendor", "serve"], enabled: false }
    expect((await patch("/config", { mcp: { computer: connection } })).status).toBe(200)
    expect((await assign("computer")).status).toBe(200)
    const conflict = await patch("/config", { mcp: { computer: null } })
    expect(conflict.status).toBe(400)
    expect(await conflict.json()).toMatchObject({
      data: { message: "work mcp_servers references an unknown MCP server: computer" },
    })
    expect(await Config.snapshotForProject(project.path)).toMatchObject({
      mcp: { computer: connection }, primary_assistant_capabilities: { work: { mcp_servers: { disabled: ["computer"] } } },
    })
    const removed = await patch("/config", {
      mcp: { computer: null }, primary_assistant_capabilities: { work: { mcp_servers: { disabled: [] } } },
    })
    expect(removed.status).toBe(200)
    const current = await Config.snapshotForProject(project.path)
    expect(current.primary_assistant_capabilities?.work?.mcp_servers?.disabled).toEqual([])
    const agent = await PrimaryAssistantRegistry.get("work", { config: current })
    for (const tool of ["browser_observe", "computer_observe"]) {
      expect(CapabilityRules.evaluate(tool, "*", agent.permission).action).toBe("allow")
    }
  }, 60_000)

  test("persists explicit project-owned Work MCP assignments", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: () =>
        Config.updateProjectPatch({
          mcp: {
            docs_mcp: { type: "remote", transport: "streamable-http", url: "https://docs.example.test/mcp", enabled: true },
            metrics_mcp: { type: "remote", transport: "streamable-http", url: "https://metrics.example.test/mcp", enabled: true },
          },
        }),
    })
    const headers = {
      "content-type": "application/json",
      "x-opencorvus-directory": project.path,
    }
    const policyRes = await Server.App().request("/work/capability", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ kind: "policy", domain: "mcp_servers", policy: "explicit" }),
    })
    expect(policyRes.status).toBe(200)
    for (const ref of ["docs_mcp", "metrics_mcp"]) {
      const update = await Server.App().request("/work/capability", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ kind: "mcp_server", ref, state: "enabled" }),
      })
      expect(update.status).toBe(200)
    }

    const read = await Server.App().request("/work/capability", { headers })
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual(
      expect.objectContaining({
        agent_id: "work",
        mcp: expect.objectContaining({
          policy: "explicit",
          effective_server_refs: ["docs_mcp", "metrics_mcp"],
        }),
      }),
    )
  }, 90_000)

  test("validates native MCP assignments against the original connection reference", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: () => Config.updateProjectPatch({
        mcp: {
          "review-tools": { enabled: false },
          " review-tools ": { enabled: false },
          "": { enabled: false },
        },
      }),
    })
    const headers = {
      "content-type": "application/json",
      "x-opencorvus-directory": project.path,
    }
    const update = (experience: "chat" | "work", ref: string) => Server.App().request(`/${experience}/capability`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ kind: "mcp_server", ref, state: "enabled" }),
    })
    for (const experience of ["chat", "work"] as const) {
      const padded = await update(experience, " review-tools ")
      expect(padded.status).toBe(400)
      expect(await padded.json()).toEqual({
        success: false,
        data: { message: "Request validation failed" },
        error: [{
          code: "custom",
          path: ["ref"],
          message: "An MCP assignment requires a connection name without leading or trailing whitespace.",
        }],
      })

      const empty = await update(experience, "")
      expect(empty.status).toBe(400)
      expect(await empty.json()).toMatchObject({
        success: false,
        error: [{ code: "too_small", path: ["ref"] }],
      })

      const exact = await update(experience, "review-tools")
      expect(exact.status).toBe(200)
      const exactBody = (await exact.json()) as {
        agent_id: string
        mcp: {
          configured_server_refs: string[]
          items: Array<{ ref: string; effective: boolean; override: string; source: string }>
        }
      }
      expect(exactBody.agent_id).toBe(experience)
      expect(exactBody.mcp.configured_server_refs).toEqual(["", " review-tools ", "review-tools"])
      expect(exactBody.mcp.items.find((item) => item.ref === "review-tools")).toEqual({
        ref: "review-tools",
        effective: false,
        override: "enabled",
        source: "disabled_in_mcp_config",
      })
    }
  }, 90_000)

  test("exposes native Browser and Computer tools in Work without external MCP server bloat", async () => {
    await using project = await memoryProject()
    const headers = {
      "content-type": "application/json",
      "x-opencorvus-directory": project.path,
    }
    const response = await Server.App().request("/work/capability", { headers })
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      tools: { declared: string[] }
      mcp: { configured_server_refs: string[]; effective_server_refs: string[] }
    }
    expect(body.tools.declared).toEqual(expect.arrayContaining([...BROWSER_USE_TOOL_IDS, ...COMPUTER_USE_TOOL_IDS]))
    expect(body.mcp.configured_server_refs).toEqual([])
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionID = "default-browser-computer-catalog"
        try {
          const catalog = await prepareConversationMcpCatalog(await Config.get(), "work", sessionID)
          expect(catalog.names).toEqual([])
        } finally {
          await HostSessionMcpRuntime.dispose(sessionID)
        }
      },
    })
  }, 90_000)

  test("toggling a single Work Skill via the production route modifies only that skill and leaves other skills and MCP servers untouched", async () => {
    await using project = await memoryProject()
    const headers = {
      "content-type": "application/json",
      "x-opencorvus-directory": project.path,
    }
    const beforeRes = await Server.App().request("/work/capability", { headers })
    expect(beforeRes.status).toBe(200)
    const before = (await beforeRes.json()) as {
      agent_id: string
      skills: { effective_refs: string[]; items: Array<{ ref: string; effective: boolean; override: string; source: string }> }
      mcp: { effective_server_refs: string[] }
    }
    expect(before.skills.effective_refs).toContain("research-report")
    expect(before.mcp.effective_server_refs).toEqual([])

    const disableRes = await Server.App().request("/work/capability", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ kind: "skill", ref: "research-report", state: "disabled" }),
    })
    expect(disableRes.status).toBe(200)
    const disabled = (await disableRes.json()) as typeof before
    expect(disabled.skills.effective_refs).toEqual(
      before.skills.effective_refs.filter((ref) => ref !== "research-report"),
    )
    expect(disabled.mcp.effective_server_refs).toEqual(before.mcp.effective_server_refs)
    expect(disabled.skills.items.find((item) => item.ref === "research-report")).toEqual({
      ref: "research-report",
      effective: false,
      override: "disabled",
      source: "explicit_disabled",
    })

    const reenableRes = await Server.App().request("/work/capability", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ kind: "skill", ref: "research-report", state: "inherit" }),
    })
    expect(reenableRes.status).toBe(200)
    const restored = (await reenableRes.json()) as typeof before
    expect(restored.skills.effective_refs).toEqual(before.skills.effective_refs)
    expect(restored.mcp.effective_server_refs).toEqual(before.mcp.effective_server_refs)
  }, 90_000)
})
