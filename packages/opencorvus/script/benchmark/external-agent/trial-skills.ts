import z from "zod"
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import {
  automationBenchToolConfig,
  auditSkillProjection,
  AUTOMATIONBENCH_SKILL_NAME,
  AUTOMATIONBENCH_SKILL_REF,
  automationBenchSkillAgentIDs,
} from "./contract"
import { SCRIPT_DIRECTORY, type Profile } from "./trial-input"
import { requestJSON } from "./trial-transport"

export async function seedProject(input: { projectDirectory: string; socketPath: string }) {
  const skillDirectory = path.join(input.projectDirectory, ".opencorvus", "skill", AUTOMATIONBENCH_SKILL_NAME)
  const skillPath = path.join(skillDirectory, "SKILL.md")
  await fs.mkdir(skillDirectory, { recursive: true })
  const skillBytes = await fs.readFile(path.join(SCRIPT_DIRECTORY, "automationbench-api.SKILL.md"))
  await Promise.all([
    fs.copyFile(
      path.join(SCRIPT_DIRECTORY, "automationbench_tool.py"),
      path.join(input.projectDirectory, "automationbench_tool.py"),
    ),
    fs.writeFile(skillPath, skillBytes),
    fs.writeFile(
      path.join(input.projectDirectory, ".automationbench-tool.json"),
      JSON.stringify(automationBenchToolConfig(input.socketPath)) + "\n",
      "utf8",
    ),
    fs.writeFile(
      path.join(input.projectDirectory, "README.md"),
      "# AutomationBench trial workspace\n\nUse the explicitly requested `automationbench-api` Skill and project-local tool client.\n",
      "utf8",
    ),
  ])
  return {
    location: skillPath,
    sha256: crypto.createHash("sha256").update(skillBytes).digest("hex"),
    bytes: skillBytes.byteLength,
  }
}

/**
 * A projected Expert Squad agent sees only the Skills its package manifest grants plus explicit
 * operator mounts, so seeding `.opencorvus/skill/` alone leaves every worker's `skill` call with
 * zero matches. Mount the experimental Skill only on the profile's exact planning/execution/
 * readback owners through the same public operator route a user would use, then re-read the Host's
 * own matrix and refuse to create the Task unless that exact projection carries it.
 */
const SkillMatrixSchema = z.looseObject({
  agents: z.array(
    z.looseObject({ agent_id: z.string(), skill_mountable: z.boolean(), skill_tool_available: z.boolean() }),
  ),
  skills: z.array(z.looseObject({ ref: z.string(), location: z.string().optional() })),
  matrix: z.array(z.looseObject({ agent_id: z.string(), grants: z.array(z.looseObject({ ref: z.string() })) })),
})
export async function projectBenchmarkSkill(input: {
  profile: Profile
  skill: { location: string; sha256: string; bytes: number }
}) {
  const matrixRoute = `/skill/mounts?expertSquadID=${encodeURIComponent(input.profile)}&refresh=true`
  const discovered = await requestJSON(SkillMatrixSchema, matrixRoute)
  const requiredAgentIDs = automationBenchSkillAgentIDs(input.profile)
  const agentsByID = new Map((discovered.agents ?? []).map((agent) => [String(agent.agent_id ?? ""), agent]))
  for (const agentID of requiredAgentIDs) {
    const agent = agentsByID.get(agentID)
    if (!agent || agent.skill_mountable !== true || agent.skill_tool_available !== true) {
      throw new Error(`AutomationBench Skill owner ${input.profile}/${agentID} is not physically mountable`)
    }
    await requestJSON(SkillMatrixSchema, "/skill/mount", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "project",
        expertSquadID: input.profile,
        agentID,
        defaultSkillRef: AUTOMATIONBENCH_SKILL_REF,
        override: true,
      }),
    })
  }
  const projected = await requestJSON(
    SkillMatrixSchema,
    `/skill/mounts?expertSquadID=${encodeURIComponent(input.profile)}`,
  )
  const poolLocation = (projected.skills ?? []).find((skill) => skill.ref === AUTOMATIONBENCH_SKILL_REF)?.location
  const poolSHA256 =
    typeof poolLocation === "string"
      ? crypto
          .createHash("sha256")
          .update(await fs.readFile(poolLocation))
          .digest("hex")
      : undefined
  const audit = auditSkillProjection({
    profile: input.profile,
    matrix: projected,
    expectedLocation: input.skill.location,
    expectedSHA256: input.skill.sha256,
    poolSHA256,
  })
  if (!audit.passed) {
    throw new Error(`Experimental Skill projection failed fail-closed verification: ${JSON.stringify(audit)}`)
  }
  return {
    summary: {
      name: AUTOMATIONBENCH_SKILL_NAME,
      ref: AUTOMATIONBENCH_SKILL_REF,
      revision: 1,
      source: {
        location: `.opencorvus/skill/${AUTOMATIONBENCH_SKILL_NAME}/SKILL.md`,
        sha256: input.skill.sha256,
        bytes: input.skill.bytes,
      },
      projection: audit,
    },
    matrix: projected,
  }
}
