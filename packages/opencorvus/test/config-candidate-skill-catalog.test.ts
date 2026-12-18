import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { Skill } from "@/skill/skill"
import { SkillManager } from "@/skill/manager"
import { SkillReplacementPublication } from "@/skill/replacement-publication"
import { ConversationCapability } from "@/conversation/capability"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const globalFile = path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)
const baseline = { prompt_profile: { active: "base" }, permission_mode: "ask" }
const previousInline = process.env.OPENCORVUS_CONFIG_CONTENT

beforeEach(async () => {
  delete process.env.OPENCORVUS_CONFIG_CONTENT
  await fs.mkdir(Global.Path.config, { recursive: true })
  await fs.writeFile(globalFile, JSON.stringify(baseline))
  Config.global.reset()
  await Config.state.resetAll()
  await Skill.state.resetAll()
})
afterEach(async () => {
  if (previousInline === undefined) delete process.env.OPENCORVUS_CONFIG_CONTENT
  else process.env.OPENCORVUS_CONFIG_CONTENT = previousInline
  await resetMemoryDatabase()
})

async function skill(root: string, name: string) {
  const directory = path.join(root, name)
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(
    path.join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: Candidate source contract\n---\n\nUse the declared candidate source.\n`,
  )
  return directory
}
const assignment = (name: string) => ({
  chat: {
    skills: { policy: "explicit" as const, enabled: [name] },
    mcp_servers: { policy: "explicit" as const, enabled: [] },
  },
})
async function projectSource(directory: string, source: Record<string, unknown>) {
  const file = path.join(directory, ".opencorvus", ConfigPaths.CANONICAL_FILE_NAME)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(source))
  await Instance.provideProjectIdentity({ directory, fn: () => undefined })
}

test("a Skill scan binds configured paths and resource roots to one discovery choice", async () => {
  await using project = await memoryProject()
  const previous = process.env.OPENCORVUS_CONFIG_DIR
  const source = async (label: string) => {
    const directory = path.join(project.path, label)
    const declared = await skill(path.join(directory, "sources"), "via-config")
    const discovered = await skill(path.join(directory, "skill"), "via-directory")
    await fs.writeFile(path.join(directory, ConfigPaths.CANONICAL_FILE_NAME), JSON.stringify({ skills: { paths: [declared] } }))
    return { directory, files: [declared, discovered].map(root => path.join(root, "SKILL.md")) }
  }
  const first = await source("first")
  const second = await source("second")
  let reads = 0
  try {
    process.env.OPENCORVUS_CONFIG_DIR = first.directory
    await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
      using publications = spyOn(SkillReplacementPublication, "revision")
      Config.TestHooks.afterProjectConfigAdmission = async ({ directory }) => {
        if (directory === project.path && ++reads === 2) process.env.OPENCORVUS_CONFIG_DIR = second.directory
      }
      const locations = async () => {
        const entries = await Skill.all()
        return ["via-config", "via-directory"].map(name => entries.find(entry => entry.name === name)?.location)
      }
      expect({ files: await locations(), reads }).toEqual({ files: first.files, reads: 1 })
      expect(await locations()).toEqual(second.files)
      expect({ reads, revisions: publications.mock.calls.length }).toEqual({ reads: 2, revisions: 2 })
    } })
  } finally {
    Config.TestHooks.afterProjectConfigAdmission = undefined
    if (previous === undefined) delete process.env.OPENCORVUS_CONFIG_DIR
    else process.env.OPENCORVUS_CONFIG_DIR = previous
  }
})

test("first Skill discovery preserves warm configuration and scans newly created resource directories", async () => {
  await using neighbor = await memoryProject("catalog-neighbor")
  await using project = await memoryProject("catalog-reader")
  const readNeighbor = () => Instance.provideProjectIdentity({ directory: neighbor.path, fn: () => Config.get() })
  const other = await readNeighbor()
  const global = await Config.getGlobal()
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const current = await Config.get()
    const root = path.join(project.path, ".opencorvus", "skill")
    const source = await skill(root, "late-skill")
    const runtime = await Skill.get("late-skill")
    const candidate = await Skill.snapshotForConfig(current)
    const file = path.join(source, "SKILL.md")
    expect([runtime?.location, candidate.skills["late-skill"]?.location]).toEqual([file, file])
    expect({
      project: (await Config.get()) === current,
      global: (await Config.getGlobal()) === global,
    }).toEqual({ project: true, global: true })
    await fs.writeFile(Config.projectConfigFile(), JSON.stringify({ username: "changed-after-discovery" }))
    expect((await Config.get()).username).toBe("changed-after-discovery")
  } })
  expect((await readNeighbor()) === other).toBe(true)
})

test.each(["project", "global", "file"])("warmed Skill and role catalogs follow a committed %s source change", async scope => {
  await using project = await memoryProject()
  const name = "source-switch"
  const original = await skill(path.join(project.path, "original"), name)
  const replacement = await skill(path.join(project.path, "replacement"), name)
  const initial = { skills: { paths: [original] } }
  if (scope === "global") await fs.writeFile(globalFile, JSON.stringify({ ...baseline, ...initial }))
  await projectSource(project.path, {
    ...(scope === "global" ? {} : initial),
    primary_assistant_capabilities: assignment(name),
  })
  await Instance.provide({ directory: project.path, fn: async () => {
    const read = async () => {
      const config = await Config.get()
      const native = await PrimaryAssistantRegistry.get("chat", { config })
      const surface = await ConversationCapability.resolveSkillSurface({
        agentID: "chat", runtime: sessionRuntimeFromNativeAgent(native), config, scope: "project",
      })
      return {
        configured: config.skills?.paths,
        role: surface.skills.find(entry => entry.name === name)?.location,
        installed: (await SkillManager.installed()).find(entry => entry.name === name)?.location,
        runtime: (await Skill.get(name))?.location,
      }
    }
    const expected = (directory: string) => {
      const file = path.join(directory, "SKILL.md")
      return { configured: [directory], role: file, installed: file, runtime: file }
    }
    expect(await read()).toEqual(expected(original))
    const patch = { skills: { paths: [replacement] } }
    const target = scope === "global" ? globalFile : Config.projectConfigFile()
    if (scope === "project") await Config.updateProjectPatch(patch)
    else if (scope === "global") await Config.updateGlobalPatch(patch)
    else await fs.writeFile(target, JSON.stringify({ ...patch, primary_assistant_capabilities: assignment(name) }))
    expect(JSON.parse(await fs.readFile(target, "utf8"))).toMatchObject(patch)
    expect(await read()).toEqual(expected(replacement))
  } })
})

test.each(["~\\", "~/"])("configured Skill paths use the active home across catalog reads (%s)", async prefix => {
  await using project = await memoryProject()
  const previous = {
    OPENCORVUS_TEST_HOME: process.env.OPENCORVUS_TEST_HOME,
    OPENCORVUS_DISABLE_EXTERNAL_SKILLS: process.env.OPENCORVUS_DISABLE_EXTERNAL_SKILLS,
  }
  const name = "review-invoices"
  const pathSetting = prefix + name
  const raw = JSON.stringify({ ...baseline, skills: { paths: [pathSetting] } })
  await fs.writeFile(globalFile, raw)
  await skill(path.join(project.path, "~"), name)
  try {
    process.env.OPENCORVUS_DISABLE_EXTERNAL_SKILLS = "1"
    await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
      for (const folder of ["first", "second"]) {
        const home = path.join(project.path, folder)
        const source = await skill(home, name)
        const location = path.join(source, "SKILL.md")
        process.env.OPENCORVUS_TEST_HOME = home
        const current = await Skill.get(name)
        const candidate = await Skill.snapshotForConfig(await Config.getGlobal())
        const installed = (await SkillManager.installed()).find(entry => entry.name === name)
        expect([current?.location, candidate.skills[name]?.location, installed?.location]).toEqual([location, location, location])
        expect(installed).toMatchObject({ name, source_type: "config_path", source })
      }
      expect(await fs.readFile(globalFile, "utf8")).toBe(raw)
    } })
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("an expired conflict restores the remaining ordinary and Mission skill at its deadline", async () => {
  await using project = await memoryProject()
  const expires = Date.now() + 60_000
  const write = async (family: string, label: string, deadline: string) => {
    const dir = path.join(project.path, ".opencorvus", family, label)
    await fs.mkdir(dir, { recursive: true })
    const location = path.join(dir, "SKILL.md")
    await fs.writeFile(location, `---\nname: invoice-review\ndescription: ${label}\n${deadline}---\nCheck units.\n`)
    return location
  }
  const current = await write("skills", "current", "")
  const mission = await write("mission-skills", "current", "")
  for (const family of ["skills", "mission-skills"]) await write(family, "earlier", `expires_at: ${expires}\n`)
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    using clock = spyOn(Date, "now").mockReturnValue(expires - 1)
    expect(await Skill.warnings()).toContainEqual(expect.objectContaining({ kind: "duplicate_explicit_skill" }))
    expect(await MissionSkillCatalog.issues()).toContainEqual(expect.objectContaining({ kind: "duplicate_mission_skill" }))
    clock.mockReturnValue(expires)
    const normal = await Skill.get("invoice-review")
    const assigned = await MissionSkillCatalog.get("invoice-review")
    expect([normal?.location, assigned?.location]).toEqual([current, mission])
    expect((await SkillManager.installed()).find(item => item.name === "invoice-review")?.location).toBe(current)
    expect((await MissionSkillCatalog.settings()).mission_skills).toContainEqual(
      expect.objectContaining({ name: "invoice-review", source: "project", location: mission }),
    )
  } })
})

test("installed Skill source and policy use one global read when a peer changes both", async () => {
  await using project = await memoryProject()
  const name = "switched-global"
  const version = async (label: string, policy: "allow" | "deny") => {
    const source = await skill(path.join(project.path, label), name)
    return {
      json: JSON.stringify({ ...baseline, skills: { paths: [source] }, skill_policy: { [name]: policy } }),
      item: { name, policy, source_type: "config_path", source, location: path.join(source, "SKILL.md") },
    }
  }
  const before = await version("before", "allow")
  const after = await version("after", "deny")
  await fs.writeFile(globalFile, before.json)
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const getGlobal = Config.getGlobal
    let reads = 0
    using reader = spyOn(Config, "getGlobal").mockImplementation(async () => {
      const selected = await getGlobal()
      if (++reads === 1) await fs.writeFile(globalFile, after.json)
      return selected
    })
    const read = async () => (await SkillManager.installed()).find(entry => entry.name === name)
    expect(await read()).toMatchObject(before.item)
    expect(await fs.readFile(globalFile, "utf8")).toBe(after.json)
    expect(await read()).toMatchObject(after.item)
    expect(reader.mock.calls.length).toBe(2)
  } })
})

test("a global username save retains each project's own configured Skill assignment", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  for (const [project, name] of [
    [first, "candidate-first"],
    [second, "candidate-second"],
  ] as const) {
    await skill(project.path, name)
    await projectSource(project.path, { skills: { paths: [name] }, primary_assistant_capabilities: assignment(name) })
  }
  const loaded = () => Instance.provideProjectIdentity({ directory: first.path, fn: () => Skill.get("candidate-first") })
  const original = await loaded()
  expect(original).toMatchObject({ location: path.join(first.path, "candidate-first", "SKILL.md") })
  const saved = await Config.updateGlobalPatch({ username: "project-sources-retained" })
  expect((await loaded()) === original).toBe(true)
  const selected = await Promise.all(
    [first, second].map((project) =>
      Instance.provideProjectIdentity({
        directory: project.path,
        fn: async () => ConversationCapability.declared(await Config.get(), "chat").skills.enabled,
      }),
    ),
  )
  expect({ username: saved.username, selected }).toEqual({
    username: "project-sources-retained",
    selected: [["candidate-first"], ["candidate-second"]],
  })
})

test("a global source removal retains a Skill still configured by its Project", async () => {
  await using project = await memoryProject()
  const retained = await skill(project.path, "candidate-retained")
  const removed = await skill(project.path, "candidate-removed")
  await fs.writeFile(globalFile, JSON.stringify({ ...baseline, skills: { paths: [removed, retained] } }))
  Config.global.reset()
  await projectSource(project.path, {
    skills: { paths: [retained] },
    primary_assistant_capabilities: assignment("candidate-retained"),
  })
  const saved = await Config.updateGlobalPatch({ skills: { paths: [] } })
  const actual = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.get() })
  expect({
    globalPaths: saved.skills?.paths,
    projectPaths: actual.skills?.paths,
    assigned: ConversationCapability.declared(actual, "chat").skills.enabled,
  }).toEqual({ globalPaths: [], projectPaths: [retained], assigned: ["candidate-retained"] })
})

test("an implicit Project Skill remains assigned when an unrelated global field changes", async () => {
  await using project = await memoryProject()
  await skill(path.join(project.path, ".opencorvus", "skills"), "candidate-implicit")
  await projectSource(project.path, { primary_assistant_capabilities: assignment("candidate-implicit") })
  const saved = await Config.updateGlobalPatch({ username: "implicit-source-retained" })
  expect(saved.username).toBe("implicit-source-retained")
})

test("a removed sole Skill source returns the assignment error and retains its complete canonical source", async () => {
  await using project = await memoryProject()
  const source = await skill(project.path, "candidate-sole")
  await fs.writeFile(globalFile, JSON.stringify({ ...baseline, skills: { paths: [source] } }))
  Config.global.reset()
  await projectSource(project.path, { primary_assistant_capabilities: assignment("candidate-sole") })
  await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.get() })
  const original = JSON.parse(await fs.readFile(globalFile, "utf8"))
  const failure = await Config.updateGlobalPatch({ skills: { paths: [] } }).catch((error) => error)
  expect({
    typed: ConversationCapability.InvalidAssignmentError.isInstance(failure),
    canonical: JSON.parse(await fs.readFile(globalFile, "utf8")),
  }).toEqual({ typed: true, canonical: original })
})

test("a Project candidate adds its Skill source and assignment in one canonical mutation", async () => {
  await using project = await memoryProject()
  const source = await skill(project.path, "candidate-added")
  const saved = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: () =>
      Config.updateProjectPatch({
        skills: { paths: [source] },
        primary_assistant_capabilities: assignment("candidate-added"),
      }),
  })
  expect({ paths: saved.skills?.paths, assigned: ConversationCapability.declared(saved, "chat").skills.enabled }).toEqual(
    { paths: [source], assigned: ["candidate-added"] },
  )
})

test("a global candidate repairs a Project assignment by adding its actual Skill source", async () => {
  await using project = await memoryProject()
  const source = await skill(project.path, "candidate-global-added")
  await projectSource(project.path, { primary_assistant_capabilities: assignment("candidate-global-added") })
  const saved = await Config.updateGlobalPatch({ skills: { paths: [source] } })
  const current = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: () => Skill.get("candidate-global-added"),
  })
  expect({ paths: saved.skills?.paths, skill: current && { name: current.name, location: current.location } }).toEqual({
    paths: [source],
    skill: { name: "candidate-global-added", location: path.join(source, "SKILL.md") },
  })
})

test("a candidate catalog resolves its own source while the runtime retains its current definition", async () => {
  await using project = await memoryProject()
  const currentSource = await skill(project.path, "candidate-current")
  const nextSource = await skill(project.path, "candidate-next")
  await projectSource(project.path, { skills: { paths: [currentSource] } })
  const result = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const config = await Config.get()
      const current = await Skill.get("candidate-current")
      const candidate = await Skill.snapshotForConfig({ ...config, skills: { paths: [nextSource] } })
      const retained = await Skill.get("candidate-current")
      return {
        current: current?.location,
        candidate: candidate.skills["candidate-next"]?.location,
        retained: retained?.location,
      }
    },
  })
  expect(result).toEqual({
    current: path.join(currentSource, "SKILL.md"),
    candidate: path.join(nextSource, "SKILL.md"),
    retained: path.join(currentSource, "SKILL.md"),
  })
})
