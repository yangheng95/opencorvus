import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SkillMount } from "@/skill/mounts"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function read(directory: string, route: string) {
  const response = await Server.App().request(route, { headers: { "x-opencorvus-directory": directory } })
  expect(response.status).toBe(200)
  return response.json()
}

test("F-64 projects adapter declarations and prospective eligibility for the exact role before assignment", async () => {
  await using project = await memoryProject()
  const root = path.join(project.path, ".opencorvus")
  const skills = {
    "ready-method": ["read"],
    "restricted-method": [],
    "missing-method": ["unprojected_dependency"],
    "browser-method": ["browser_session"],
  }
  for (const [name, tools] of Object.entries(skills)) {
    const directory = path.join(root, "skill", name)
    await fs.mkdir(directory, { recursive: true })
    await fs.writeFile(path.join(directory, "SKILL.md"),
      `---\nname: ${name}\ndescription: Check an assignment\nrequired_tools: ${JSON.stringify(tools)}\n---\nCheck the evidence.`)
  }
  await fs.writeFile(path.join(root, "opencorvus.jsonc"), JSON.stringify({
    prompt_profile: { active: "advanced" },
    browser: { enabled: false },
    skill_policy: { "*-method": "allow", "restricted-method": "deny" },
  }))
  const matrix = SkillMount.Matrix.parse(await read(project.path, "/skill/mounts?expertSquadID=advanced"))
  const agentID = "requirement-engineer"
  const grants = matrix.matrix.find(row => row.agent_id === agentID)!.grants
  const role = await read(project.path, `/expert-squad/capabilities?expertSquadID=advanced&agentID=${agentID}`)
  expect(role).toMatchObject({
    active_profile: "advanced", scope: "project", grants,
    agent: {
      agent_id: agentID, stage: { dispatch_adapter_id: "requirements", tools: [
        { tool_id: "register_requirement", permission_bearing: false, binding: "declared" },
        { tool_id: "register_decision", permission_bearing: true, binding: "declared" },
        { tool_id: "finalize_requirements", permission_bearing: false, binding: "declared" },
      ] },
    },
  })
  const ready = grants.find(grant => grant.name === "ready-method")!
  expect(ready).toMatchObject({ effective: false, enabled: null, eligible: true })
  expect(grants.find(grant => grant.name === "restricted-method")).toMatchObject({
    effective: false, eligible: false, reason: "permission_denied",
  })
  expect(grants.find(grant => grant.name === "missing-method")).toMatchObject({
    effective: false, eligible: false, reason: "missing_required_tool",
    prerequisites: [{ tool_id: "skill", status: "available" }, { tool_id: "unprojected_dependency", status: "not_projected" }],
  })
  const implementation = matrix.matrix.find(row => row.agent_id === "implementation-engineer")!
  expect(implementation.grants.find(grant => grant.name === "browser-method")).toMatchObject({
    effective: false, eligible: false,
    prerequisites: [{ tool_id: "skill", status: "available" }, { tool_id: "browser_session", status: "runtime_unavailable" }],
  })
  const mounted = await Instance.provide({ directory: project.path, fn: () => SkillMount.setOverride({
    scope: "project", expertSquadID: "advanced", agentID, defaultSkillRef: ready.ref, override: true,
  }) })
  expect(mounted.matrix.find(row => row.agent_id === agentID)?.grants.find(grant => grant.ref === ready.ref))
    .toMatchObject({ effective: true, enabled: true, eligible: true })
  const session = await Instance.provide({ directory: project.path, fn: () => Session.create({
    kind: "assistant", title: "Restricted session", permission: [{ permission: "read", pattern: "*", action: "deny" }],
  }) })
  const restricted = SkillMount.Matrix.parse(await read(project.path, `/skill/mounts?sessionID=${session.id}`))
  expect(restricted.matrix.find(row => row.agent_id === agentID)?.grants.find(grant => grant.ref === ready.ref))
    .toMatchObject({
      effective: true, enabled: false, eligible: false,
      prerequisites: [{ tool_id: "skill", status: "available" }, { tool_id: "read", status: "permission_denied" }],
    })
}, 60_000)

test("F-64 Research Studio distinguishes report rendering and independent review from ordinary analysis", async () => {
  await using project = await memoryProject()
  const matrix = SkillMount.Matrix.parse(await read(project.path, "/skill/mounts?expertSquadID=research-studio"))
  const role = (id: string) => matrix.agents.find(agent => agent.agent_id === id)!
  expect(role("research-studio-writer").browser_visible_report).toEqual({
    preview: { tool_id: "browser_preview", status: "available" },
    capture: { tool_id: "browser_preview_capture", status: "available" },
  })
  expect(role("orchestrator").browser_visible_report.capture.status).toBe("available")
  const analyst = role("research-studio-analyst")
  expect(analyst.browser_visible_report.capture.status).toBe("not_projected")
  const grants = matrix.matrix.find(row => row.agent_id === analyst.agent_id)!.grants
  expect(grants.find(grant => grant.name === "analysis-report-quality")).toMatchObject({
    manifest_grant: true, eligible: true, enabled: true, prerequisites: [{ tool_id: "skill", status: "available" }],
  })
}, 60_000)
