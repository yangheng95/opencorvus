import { expect, test } from "bun:test"
import { Skill } from "@/skill"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { MissionSkillTool, SkillTool } from "@/tool/skill"
import { Tool } from "@/tool/tool"

function mount(name: string, reason?: string) {
  const skill = Skill.Info.parse({
    name,
    description: `Instructions for ${name}`,
    location: `builtin:${name}`,
    content: `# ${name}`,
    required_tools: [],
  })
  return { name, description: skill.description, location: skill.location, skill, enabled: !reason, reason }
}

const turn = {
  agent: "work",
  base_role: "general",
  scope: "session",
  family: "production",
  tool_id: "skill",
  tool_available: true,
  unmounted_pool_count: 3,
  skills: [mount("draft"), mount("review", "permission_denied")],
} satisfies ResolvedSkillSurface

async function loader(skillSurface: ResolvedSkillSurface) {
  const family = skillSurface.family === "production" ? SkillTool : MissionSkillTool
  const tool = await family.init({ skillSurface })
  const context: Tool.Context = {
    sessionID: "surface",
    messageID: "turn",
    agent: skillSurface.agent,
    abort: new AbortController().signal,
    messages: [],
    executionSurface: Tool.executionSurface([family.id], []),
    metadata() {},
  }
  return (args: Parameters<typeof tool.execute>[0]) => tool.execute(args, context)
}

test("the current turn lists enabled names and distinguishes disabled mounts from missing names", async () => {
  const execute = await loader(turn)
  expect((await execute({})).metadata).toMatchObject({ names: ["draft"], total: 1, count: 1 })
  await expect(execute({ name: "review" })).rejects.toMatchObject({
    message: 'Skill "review" is disabled for work this turn (permission_denied).',
  })
  await expect(execute({ name: "other" })).rejects.toMatchObject({
    message: 'Skill "other" is not mounted for work this turn.',
  })
})

test("an empty enabled surface reports counts while exact requests retain their mount reason", async () => {
  const execute = await loader({ ...turn, skills: [mount("review", "missing_required_tool")] })
  const diagnostic = "No enabled skills are mounted for work this turn (1 disabled, 3 unmounted)."
  const search = await execute({ query: "review" })
  expect(search.metadata).toMatchObject({ names: [], total: 0, count: 0 })
  expect(search.output).toContain(`<diagnostic>${diagnostic}</diagnostic>`)
  await expect(execute({ name: "other" })).rejects.toMatchObject({ message: diagnostic })
  await expect(execute({ name: "review", file: "guide.md" })).rejects.toMatchObject({
    message: 'Skill "review" is disabled for work this turn (missing_required_tool).',
  })
})

test("Mission Skill uses the resolved grant reason for its own family", async () => {
  const execute = await loader({
    ...turn,
    agent: "mission",
    base_role: "mission",
    family: "mission",
    tool_id: "mission_skill",
    unmounted_pool_count: 0,
    skills: [mount("planning", "execution_not_granted")],
  })
  await expect(execute({ name: "planning" })).rejects.toMatchObject({
    message: 'Skill "planning" is disabled for mission this turn (execution_not_granted).',
  })
})

test("loader availability governs both search and exact loads", async () => {
  const execute = await loader({ ...turn, tool_available: false, skills: [] })
  const diagnostic = "skill is unavailable for work this turn (skill_tool_unavailable)."
  expect((await execute({})).output).toContain(`<diagnostic>${diagnostic}</diagnostic>`)
  await expect(execute({ name: "draft" })).rejects.toMatchObject({ message: diagnostic })
})
