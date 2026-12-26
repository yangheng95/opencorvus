import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { BrowserUseService } from "@/browser-use/service"
import { BrowserObserveParamsSchema } from "@/browser-use/protocol"
import { BrowserPreviewLayoutGeometryToolParameters } from "@/tool/browser-preview-layout-geometry"
import { MCP } from "@/mcp"
import { state as projectMcpState } from "@/mcp/instance-state"
import { withRuntimeControl } from "@/mcp/project-connections"
import { SessionPromptState } from "@/session/prompt/state"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { Instance } from "@/project/instance"
import { Question } from "@/question"
import { Session } from "@/session"
import { Skill } from "@/skill/skill"
import { Log } from "@/util/log"
import { Worktree } from "@/worktree"
import { runFixtureGit } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("discard approval covers the occurrence, staged bytes, working bytes and untracked bytes", async () => {
  await using project = await memoryProject()
  const tracked = "tracked file"
  await fs.writeFile(path.join(project.path, tracked), "base")
  await runFixtureGit(project.path, ["add", tracked])
  await runFixtureGit(project.path, ["commit", "-m", "tracked input"])
  await Instance.provide({ directory: project.path, fn: async () => {
    const { directory, occurrenceID } = await Worktree.create({ name: "review" })
    const target = { directory, occurrenceID }
    const file = path.join(directory, tracked)
    const extra = path.join(directory, "untracked")
    async function review(forceDirtyDigest?: string) {
      try {
        await Worktree.removeProjectWorktree({ ...target, forceDirtyDigest })
      } catch (error) {
        if (!Worktree.WorktreeDirtyError.isInstance(error)) throw error
        expect(error.data.dirtyPaths).toEqual([tracked, "untracked"])
        return error.data.dirtyDigest
      }
      throw new Error("Expected a new review of changed content")
    }
    await fs.writeFile(file, "index1")
    await runFixtureGit(directory, ["add", tracked])
    await fs.writeFile(file, "working1")
    await fs.writeFile(extra, "extra1")
    const original = await review()
    await fs.writeFile(file, "index2")
    await runFixtureGit(directory, ["add", tracked])
    await fs.writeFile(file, "working1")
    const staged = await review(original)
    await fs.writeFile(file, "working2")
    const working = await review(staged)
    await fs.writeFile(extra, "extra2")
    const latest = await review(working)
    expect((await Worktree.removeProjectWorktree({ ...target, forceDirtyDigest: latest })).receipt?.status).toBe("removed")
  } })
}, 90_000)

test("project MCP catalog admission rejects removed and replaced definitions and publishes the current one", async () => {
  await using project = await memoryProject()
  const server = (name: string) => ({
    type: "local" as const,
    command: [process.execPath, path.join(import.meta.dir, "fixture/search-native-mcp-server.mjs"),
      path.join(project.path, name + ".json"), path.join(project.path, "calls.jsonl")],
  })
  for (const name of ["first", "second"]) {
    await fs.writeFile(path.join(project.path, name + ".json"), JSON.stringify({
      version: name === "first" ? 1 : 2,
    }))
  }
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id } = await Session.create({ kind: "assistant", title: "MCP catalog" })
    const prepare = (config: Config.Info) => HostSessionMcpRuntime.prepareCatalog(config, id, ["sample"])
    await Config.updateProjectPatch({ mcp: { sample: server("first") } })
    const old = await Config.get()
    await prepare(old)
    const projectState = await projectMcpState()
    const queued = await withRuntimeControl(projectState, "sample", async () => {
      const turn = projectState.runtimeControlTails.get("sample")
      const result = prepare(old).catch((error: unknown) => error)
      const deadline = Date.now() + 10_000
      while (projectState.runtimeControlTails.get("sample") === turn) {
        if (Date.now() > deadline) throw new Error("Timed out waiting for project catalog admission")
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      await MCP.removeConfigured({ names: ["sample"] })
      await Config.updateProjectPatch({ mcp: { sample: server("first") } })
      return { result }
    })
    expect(await queued.result).toBeInstanceOf(MCP.CatalogBindingStaleError)
    await MCP.removeConfigured({ names: ["sample"] })
    await expect(prepare(old)).rejects.toBeInstanceOf(MCP.CatalogBindingStaleError)
    await Config.updateProjectPatch({ mcp: { sample: server("second") } })
    await expect(prepare(old)).rejects.toBeInstanceOf(MCP.CatalogBindingStaleError)
    await prepare(await Config.get())
    const [current] = HostSessionMcpRuntime.catalogSnapshots(id)
    expect(current?.tool_ids).toEqual(["sample_echo"])
    expect(current?.owner.entries[0]?.inventory.tool_definitions).toMatchObject([{ description: "Search-native echo v2" }])
  } })
}, 60_000)

test("a configuration deletion settles while a stale server handshake is still in flight", async () => {
  await using project = await memoryProject()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 30,
    async fetch() {
      entered.resolve()
      await release.promise
      return new Response("Retired discovery", { status: 503 })
    },
  })
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id } = await Session.create({ kind: "assistant", title: "Pending MCP catalog" })
      await Config.updateProjectPatch({ mcp: {
        pending: { type: "remote", transport: "streamable-http", url: server.url.href, oauth: false, timeout: 20_000 },
      } })
      const state = await projectMcpState()
      const preparation = HostSessionMcpRuntime.prepareCatalog(await Config.get(), id, ["pending"])
        .catch((error: unknown) => error)
      await entered.promise
      const generation = state.durableGeneration.pending!
      const removed = MCP.removeConfigured({ names: ["pending"] })
      const deadline = Date.now() + 10_000
      while (state.durableGeneration.pending === generation && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 10))
      release.resolve()
      const [result] = await Promise.all([preparation, removed])
      expect(result).toBeInstanceOf(MCP.CatalogBindingStaleError)
      expect(state.durableGeneration.pending).toBe(generation + 1)
    } })
  } finally {
    release.resolve()
    await server.stop(true)
  }
}, 45_000)

test("nested listeners own one prompt generation and the successor owns its own preflight", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id } = await Session.create({ kind: "assistant", title: "Two wakes" })
    const events: string[] = []
    const run = (name: string, start: () => Promise<void>) => SessionPromptState.withPromptOwnerCapture(
      id, () => events.push(name), start, () => { events.push(name + " check") },
    )
    const admit = async () => {
      const owner = SessionPromptState.start(id)
      if (!owner) throw new Error("Expected a new owner")
      await SessionPromptState.release(id, project.path)
    }
    await run("outer", async () => {
      await run("inner", admit)
      await run("successor", admit)
    })
    expect(events).toEqual(["outer check", "inner check", "outer", "inner", "successor check", "successor"])
  } })
})

test("both Skill catalogs resolve and enumerate inherited property names by their exact locations", async () => {
  await using project = await memoryProject()
  const names = ["constructor", "toString"]
  for (const kind of ["skills", "mission-skills"]) {
    for (const name of names) {
      const directory = path.join(project.path, ".opencorvus", kind, name)
      await fs.mkdir(directory, { recursive: true })
      await fs.writeFile(path.join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: Exact name\n---\nDo work.\n`)
    }
  }
  await Instance.provide({ directory: project.path, fn: async () => {
    for (const [kind, catalog] of [["skills", Skill], ["mission-skills", MissionSkillCatalog]] as const) {
      const entries = await catalog.all()
      expect(entries.map(s => s.name).filter(n => names.includes(n)).sort()).toEqual(names)
      for (const name of names) {
        const info = await catalog.get(name)
        expect(path.resolve(info!.location)).toBe(path.join(project.path, ".opencorvus", kind, name, "SKILL.md"))
      }
    }
  } })
})

test("Question event and waiter retain the original answer while the log records publication metadata", async () => {
  await using project = await memoryProject()
  await Log.init({ print: false, dev: true })
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Free text" })
      const asked = Promise.withResolvers<string>()
      const replied = Promise.withResolvers<Question.Answer[]>()
      const stopAsk = Bus.subscribe(Question.Event.Asked, ({ properties }) => asked.resolve(properties.id))
      const stopReply = Bus.subscribe(Question.Event.Replied, ({ properties }) => replied.resolve(properties.answers))
      try {
        const waiter = Question.ask({ sessionID, questions: [{ header: "Choice", question: "Enter response", options: [], custom: true }] })
        const requestID = await asked.promise
        const answers = [["Confidential free text " + crypto.randomUUID()]]
        await Question.reply({ requestID, answers })
        expect(await Promise.all([waiter, replied.promise])).toEqual([answers, answers])
        await Log.flush()
        const records = (await Log.read({ lines: 200 })).lines.map(line => JSON.parse(line))
        const record = records.find(row => row.service === "question" && row.message === "replied" && row.data.requestID === requestID)
        expect(record?.data).toEqual({ requestID, answerCount: 1, source: "user", outcome: "published" })
      } finally {
        stopAsk()
        stopReply()
      }
    } })
  } finally {
    await Log.close()
  }
})

test("observation metadata retains frame provenance and respects the active selection revision", async () => {
  const host = new BrowserRuntimeHost()
  const service = new BrowserUseService(host)
  host.registerSessionOwnership("browser", "owner", "session:owner")
  const top = "https://parent.example/"
  const url = "https://embedded.example/article"
  using request = spyOn(host, "request").mockResolvedValue({
    active: true, session_id: "browser", tab_id: "tab", url, top_level_url: top, selection_revision: 2,
    text_status: "read", text: "Article", truncated: false, title: "Parent",
  })
  const observe = () => service.observe("owner", BrowserObserveParamsSchema.parse({
    session_id: "browser", frame: "iframe", mode: "text",
  }), { config: Config.Info.parse({ browser: { enabled: true } }) })
  expect((await observe()).metadata).toMatchObject({ browser: { url, origin: new URL(url).origin } })
  expect(host.getOwnership("browser")).toMatchObject({ url: top, title: "Parent" })
  host.updateSessionMetadata("browser", { url: "https://selected.example/" }, 3)
  await observe()
  expect(host.getOwnership("browser")?.url).toBe("https://selected.example/")
  host.unregisterSessionOwnership("browser")
})

test("geometry admission resolves unique groups of distinct declared regions", () => {
  const group: BrowserPreviewLayoutGeometryToolParameters["alignmentGroups"][number] = { id: "rail", edges: ["left"], regionIDs: ["a", "b"] }
  const parse = (alignmentGroups: typeof group[]) => BrowserPreviewLayoutGeometryToolParameters.safeParse({
    targetID: "target", viewportID: "desktop", alignmentGroups,
    regions: ["a", "b"].map(regionID => ({ regionID, locator: { kind: "test-id", value: regionID } })),
  })
  expect(parse([group]).data?.alignmentGroups).toEqual([group])
  for (const groups of [[group, group], [{ ...group, regionIDs: ["a", "a"] }], [{ ...group, regionIDs: ["a", "c"] }]]) {
    expect(parse(groups).error?.issues[0]).toMatchObject({ code: "custom", params: { reason: "invalid_alignment_group" } })
  }
})
