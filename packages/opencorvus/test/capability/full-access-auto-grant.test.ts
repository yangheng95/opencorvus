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

  test("auto-authorizes installed compatible local skills and enabled non-auth MCP servers under full_access while preserving OAuth and ask boundaries", async () => {
    await using project = await memoryProject("full-access-auto-grant")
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

          // Under ask mode, grants match the exact declared ConversationCapability assignment
          const askConfig = Config.Info.parse({ permission_mode: "ask", mcp })
          const askAssignment = ConversationCapability.assignment(askConfig, "work")
          const askGrants = await ConversationCapability.harnessGrants("work", { config: askConfig })
          expect(askGrants.grants.filter((grant) => grant.ref.kind === "mcp_server").map((g) => g.ref.local_ref)).toEqual(
            askAssignment.mcp_server_refs,
          )
          expect(askGrants.grants.filter((grant) => grant.ref.kind === "skill").map((g) => g.ref.local_ref)).toEqual(
            [...askAssignment.skill_refs].sort(),
          )

          // Explicit per-agent primary_assistant_capabilities override wins even under full_access
          const explicitConfig = Config.Info.parse({
            permission_mode: "full_access",
            mcp,
            primary_assistant_capabilities: {
              work: { skill_refs: [sampleSkill.name], mcp_server_refs: ["local_ready"] },
            },
          })
          const explicitGrants = await ConversationCapability.harnessGrants("work", { config: explicitConfig })
          expect(explicitGrants.grants.filter((grant) => grant.ref.kind === "mcp_server").map((g) => g.ref.local_ref)).toEqual([
            "local_ready",
          ])
          expect(explicitGrants.grants.filter((grant) => grant.ref.kind === "skill").map((g) => g.ref.local_ref)).toEqual([
            sampleSkill.name,
          ])
        } finally {
          observed.mockRestore()
        }
      },
    })
  })
})
