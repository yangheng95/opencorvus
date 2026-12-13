import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { Config } from "@/config/config"
import { ConversationCapability } from "@/conversation/capability"
import { MCP } from "@/mcp"
import { Instance } from "@/project/instance"
import { SkillManager } from "@/skill/manager"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("companion tools and full_access capability auto-authorization", () => {
  test("grants companion process tool directly alongside bash on fact-check, frontend-research, and orchestrator pools", () => {
    expect(AgentToolPool.runtimeTemplateAssignment("fact-check").global).toContain("process")
    expect(AgentToolPool.runtimeTemplateAssignment("frontend-research").global).toContain("process")
    expect(AgentToolPool.assignment("orchestrator").global).toContain("process")
  })

  test("auto-authorizes installed compatible local skills and ready MCP servers independently of permission_mode while preserving OAuth and explicit overrides", async () => {
    await using project = await memoryProject("capability-auto-grant")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const installed = await SkillManager.installedCatalogSnapshot()
        const sampleSkill = installed.skills.find((skill) => skill.policy !== "deny")
        if (!sampleSkill) throw new Error("Expected at least one installed non-denied skill")

        const observed = spyOn(MCP, "observedCatalogSnapshot").mockResolvedValue(
          Object.freeze({
            owner_revision: "a".repeat(64),
            config_digest: "b".repeat(64),
            provenance: "runtime_observed" as const,
            tool_ids: Object.freeze([]),
            tool_bindings: Object.freeze({}),
            inventory_revision_vector: Object.freeze({}),
            statuses: Object.freeze({
              local_ready: Object.freeze({ status: "connected" as const }),
              oauth_gated: Object.freeze({ status: "needs_auth" as const }),
              broken_srv: Object.freeze({ status: "failed" as const, error: "offline" }),
            }),
          }),
        )
        try {
          const mcp = {
            browser: { enabled: false as const },
            computer: { enabled: false as const },
            local_ready: { type: "local" as const, command: ["echo", "ok"] },
            oauth_gated: { type: "remote" as const, transport: "streamable-http" as const, url: "https://oauth.example.invalid/mcp" },
            broken_srv: { type: "remote" as const, transport: "streamable-http" as const, url: "https://broken.example.invalid/mcp" },
          }

          const fullAccessConfig = Config.Info.parse({ permission_mode: "full_access", mcp })
          const fullGrants = await ConversationCapability.harnessGrants("work", { config: fullAccessConfig })
          const grantedMcpServers = fullGrants.grants
            .filter((grant) => grant.ref.kind === "mcp_server")
            .map((grant) => grant.ref.local_ref)
          const grantedSkills = fullGrants.grants
            .filter((grant) => grant.ref.kind === "skill")
            .map((grant) => grant.ref.local_ref)

          expect(grantedMcpServers).toEqual(["local_ready"])
          expect(grantedSkills).toContain(sampleSkill.name)

          // Under ask mode, capability authorization is strictly identical to full_access (decoupled from permission_mode)
          const askConfig = Config.Info.parse({ permission_mode: "ask", mcp })
          const askGrants = await ConversationCapability.harnessGrants("work", { config: askConfig })
          expect(askGrants.grants.filter((grant) => grant.ref.kind === "mcp_server").map((g) => g.ref.local_ref)).toEqual(
            grantedMcpServers,
          )
          expect(askGrants.grants.filter((grant) => grant.ref.kind === "skill").map((g) => g.ref.local_ref)).toEqual(
            grantedSkills,
          )

          // Explicit per-agent domain policies restrict to only the declared enabled lists
          const explicitConfig = Config.Info.parse({
            permission_mode: "full_access",
            mcp,
            primary_assistant_capabilities: {
              work: {
                skills: { policy: "explicit", enabled: [sampleSkill.name] },
                mcp_servers: { policy: "explicit", enabled: ["local_ready"] },
              },
            },
          })
          const explicitGrants = await ConversationCapability.harnessGrants("work", { config: explicitConfig })
          expect(explicitGrants.grants.filter((grant) => grant.ref.kind === "mcp_server").map((g) => g.ref.local_ref)).toEqual([
            "local_ready",
          ])
          expect(explicitGrants.grants.filter((grant) => grant.ref.kind === "skill").map((g) => g.ref.local_ref)).toEqual([
            sampleSkill.name,
          ])

          // Disabling a single skill under auto policy leaves all other skills and ready MCP servers intact
          const disabledOneConfig = Config.Info.parse({
            permission_mode: "ask",
            mcp,
            primary_assistant_capabilities: {
              work: {
                skills: { disabled: [sampleSkill.name] },
              },
            },
          })
          const disabledOneGrants = await ConversationCapability.harnessGrants("work", { config: disabledOneConfig })
          expect(disabledOneGrants.grants.filter((grant) => grant.ref.kind === "mcp_server").map((g) => g.ref.local_ref)).toEqual([
            "local_ready",
          ])
          expect(disabledOneGrants.grants.filter((grant) => grant.ref.kind === "skill").map((g) => g.ref.local_ref)).toEqual(
            grantedSkills.filter((name) => name !== sampleSkill.name),
          )
        } finally {
          observed.mockRestore()
        }
      },
    })
  })
})
