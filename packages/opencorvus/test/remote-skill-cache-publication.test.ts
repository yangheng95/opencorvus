import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Discovery } from "@/skill/discovery"
import { Skill } from "@/skill/skill"
import { SkillManager } from "@/skill/manager"
import { Config } from "@/config/config"
import { defer } from "@/util/defer"
import { Filesystem } from "@/util/filesystem"
import { Instance } from "@/project/instance"
import { runFixtureGit } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { snapshotSkillConfig } from "./fixture/skill-config"

type RemoteSkillFixture = {
  server: Server
  source: string
  firstDownloadEnded: Promise<string>
  requestCount: (path: string) => number
}

const fixtures: RemoteSkillFixture[] = []

afterEach(resetMemoryDatabase)

afterAll(async () => {
  await Promise.all(fixtures.map((fixture) => new Promise<void>((resolve) => fixture.server.close(() => resolve()))))
})

async function remoteSkillFixture(input: {
  name: string
  supportingContent: string
  supportingPath?: string
  truncateFirstSupportingResponse?: boolean
}): Promise<RemoteSkillFixture> {
  const requests = new Map<string, number>()
  const ended = Promise.withResolvers<string>()
  const supportingPath = input.supportingPath ?? "references/guide.md"
  const skill = [
    "---",
    `name: ${input.name}`,
    `description: ${input.name} remote publication fixture`,
    "---",
    "",
    `# ${input.name}`,
    "",
    `Read ${supportingPath} before acting.`,
  ].join("\n")
  const index = JSON.stringify({
    skills: [{ name: input.name, description: `${input.name} fixture`, files: ["SKILL.md", supportingPath] }],
  })
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://fixture.invalid").pathname.replace(/^\/skills\.pub/, "")
    const count = (requests.get(pathname) ?? 0) + 1
    requests.set(pathname, count)
    if (pathname === "/index.json") {
      response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(index) })
      response.end(index)
      return
    }
    if (pathname === `/${encodeURIComponent(input.name)}/SKILL.md`) {
      response.writeHead(200, { "content-type": "text/markdown", "content-length": Buffer.byteLength(skill) })
      if (input.truncateFirstSupportingResponse && count === 1) {
        response.flushHeaders()
        const delayed = setTimeout(() => response.end(skill), 5000)
        response.once("close", () => {
          clearTimeout(delayed)
          ended.resolve(response.writableFinished ? "finished" : "cancelled")
        })
        return
      }
      response.end(skill)
      return
    }
    if (pathname === `/${encodeURIComponent(input.name)}/${supportingPath}`) {
      if (input.truncateFirstSupportingResponse && count === 1) {
        response.writeHead(200, {
          "content-type": "text/markdown",
          "content-length": Buffer.byteLength(input.supportingContent) + 32,
        })
        response.write(input.supportingContent.slice(0, Math.max(1, Math.floor(input.supportingContent.length / 2))))
        response.destroy()
        return
      }
      response.writeHead(200, {
        "content-type": "text/markdown",
        "content-length": Buffer.byteLength(input.supportingContent),
      })
      response.end(input.supportingContent)
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Remote Skill fixture did not bind a TCP port")
  const fixture = {
    server,
    source: `http://127.0.0.1:${address.port}/skills.pub/`,
    firstDownloadEnded: ended.promise,
    requestCount: (requestPath: string) => requests.get(requestPath) ?? 0,
  }
  fixtures.push(fixture)
  return fixture
}

describe.serial("Remote Skill cache publication", () => {
  test.each(["git", "market"])("uses published identity when a snapshot includes a %s installation record", async kind => {
    await using project = await memoryProject()
    const name = `republished-${kind}`
    const supportingPath = ".opencorvus-skill-source.json"
    const supportingContent = JSON.stringify(kind === "git"
      ? { kind, source: "https://example.org/archive.git" }
      : { kind, market_id: "org/archive/old" })
    const { source } = await remoteSkillFixture({ name, supportingPath, supportingContent })
    await Instance.provide({ directory: project.path, fn: async () => {
      await using restore = defer(await snapshotSkillConfig())
      await SkillManager.install({ kind: "url", value: source })
      const item = (await SkillManager.installed()).find(entry => entry.name === name)
      if (!item?.dir) throw new Error(`Expected a published Skill directory for ${name}`)
      const published = await Discovery.requirePublishedSnapshot(item.dir, { source, skill: name })
      expect(await readFile(path.join(item.dir, supportingPath), "utf8")).toBe(supportingContent)
      expect(item).toMatchObject({
        name, source_type: "config_url", source: published.source, trust: "unknown", writable: false,
      })
    } })
  }, 30_000)

  test("Git installation publishes the managed path, original repository and policy together", async () => {
    await using project = await memoryProject()
    const source = pathToFileURL(project.path).href
    const name = "git-skill"
    await Filesystem.write(path.join(project.path, "SKILL.md"), `---\nname: ${name}\ndescription: Git Skill\n---\n\nRead the repository.\n`)
    await runFixtureGit(project.path, ["add", "SKILL.md"])
    await runFixtureGit(project.path, ["commit", "-m", "Add Skill definition"])
    await Instance.provide({ directory: project.path, fn: async () => {
      await using restore = defer(await snapshotSkillConfig())
      const result = await SkillManager.install({ kind: "git", value: source, policy: "deny" })
      if (result.kind !== "git") throw new Error("Expected a managed Git installation")
      await using remove = defer(async () => {
        await SkillManager.remove({ kind: "git", source })
      })
      const configured = await Config.getGlobal()
      expect(configured.skills?.paths).toEqual([result.path])
      expect(configured.skill_policy?.[name]).toBe("deny")
      expect((await SkillManager.installed()).find(item => item.name === name)).toMatchObject({
        source_type: "managed_git", source, managed: true, policy: "deny", location: path.join(result.path, "SKILL.md"),
      })
    } })
  }, 60_000)

  test("removal from inventory and reinstallation match authored URLs by publication identity", async () => {
    await using project = await memoryProject()
    const left = await remoteSkillFixture({ name: "left-skill", supportingContent: "left" })
    const right = await remoteSkillFixture({ name: "right-skill", supportingContent: "right" })
    const keep = right.source.slice(0, -1)
    await Instance.provide({ directory: project.path, fn: async () => {
      await using restore = defer(await snapshotSkillConfig())
      await Config.updateGlobalPatch({ skills: { urls: [left.source.slice(0, -1), keep] } })
      const target = (await SkillManager.installed()).find(item => item.name === "left-skill")
      if (!target?.source) throw new Error("Expected the installed publication address")
      expect(target.source).toBe(left.source)
      const removed = await SkillManager.remove({ kind: "url", source: target.source })
      Config.global.reset()
      const afterRemove = (await Config.getGlobal()).skills?.urls
      await SkillManager.install({ kind: "url", value: right.source })
      Config.global.reset()
      const afterInstall = (await Config.getGlobal()).skills?.urls
      expect({ removed, afterRemove, afterInstall }).toEqual({ removed: true, afterRemove: [keep], afterInstall: [keep] })
      expect((await SkillManager.installed()).find(item => item.name === "right-skill")).toMatchObject({
        source_type: "config_url", source: right.source,
      })
    } })
  }, 60_000)

  test("inventory binds the sole configured URL to its published Skill alongside a local Skill", async () => {
    await using project = await memoryProject()
    const local = "local-skill"
    const directory = path.join(project.path, ".opencorvus", "skill", local)
    const location = path.join(directory, "SKILL.md")
    await Filesystem.write(location, `---\nname: ${local}\ndescription: Local Skill\n---\n\nRead the project.\n`)
    await Filesystem.writeJson(path.join(directory, ".opencorvus-skill-source.json"), { kind: "url" })
    const name = `remote-${crypto.randomUUID()}`
    const { source } = await remoteSkillFixture({ name, supportingContent: "published" })
    await Instance.provide({ directory: project.path, fn: async () => {
      await using restore = defer(await snapshotSkillConfig())
      await SkillManager.install({ kind: "url", value: source })
      expect((await Config.getGlobal()).skills?.urls).toEqual([source])
      const inventory = await SkillManager.installed()
      expect(inventory.find(item => item.name === name)).toMatchObject({ source_type: "config_url", source })
      expect(inventory.find(item => item.name === local)).toMatchObject({
        source_type: "external", location, trust: "external", writable: true,
      })
    } })
  }, 30_000)

  test("a failed stream retries every file and installs one verified production snapshot", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
    const name = `remote-publication-${crypto.randomUUID()}`
    const supportingContent = "# Complete guide\n\nUse the fully published supporting evidence.\n"
    const fixture = await remoteSkillFixture({ name, supportingContent, truncateFirstSupportingResponse: true })
    const firstIssues: string[] = []
    await Discovery.pull(fixture.source, (issue) => firstIssues.push(issue.message))
    expect(await fixture.firstDownloadEnded).toBe("cancelled")
    expect(firstIssues).toEqual([
      expect.stringContaining(`Remote Skill ${JSON.stringify(name)} from ${fixture.source} was ignored`),
    ])

    const retryIssues: string[] = []
    const retrySnapshots = await Discovery.pull(fixture.source, (issue) => retryIssues.push(issue.message))
    if (retrySnapshots.length !== 1) throw new Error(`Retry did not publish one snapshot: ${JSON.stringify(retryIssues)}`)
    expect({
      skillRequests: fixture.requestCount(`/${encodeURIComponent(name)}/SKILL.md`),
      supportingRequests: fixture.requestCount(`/${encodeURIComponent(name)}/references/guide.md`),
    }).toEqual({ skillRequests: 2, supportingRequests: 2 })
    await using restore = defer(await snapshotSkillConfig())
    const installation = await SkillManager.install({ kind: "url", value: fixture.source, policy: "allow" })
    Config.global.reset()
    await Config.state.resetAll()
    await Skill.state.resetAll()
    const configured = await Config.getGlobal()
    const installedInventory = (await SkillManager.installed()).find((skill) => skill.name === name)
    if (!installedInventory) throw new Error(`Installed Remote Skill ${name} is absent from the production inventory`)
    await expect(SkillManager.update({ name, source: "server" })).rejects.toThrow(
      `Skill is not writable for server update: ${name}`,
    )
    const root = path.dirname(installedInventory.location)
    if (!root) throw new Error(`Installed Remote Skill ${name} has no published directory`)
    const manifest = await Discovery.requirePublishedSnapshot(root, { source: fixture.source, skill: name })
    const runtime = await Skill.globalSummaries()
    const installed = runtime.skills.find((skill) => skill.name === name)
    if (!installed) throw new Error(`Installed Remote Skill ${name} is absent from the production catalog`)
    const materialized = installedInventory.location
    await Skill.materialize({
      name,
      description: installed.description,
      aliases: [],
      platforms: [],
      builtin: false,
      location: materialized,
      content: await Filesystem.readText(materialized),
      priority: 0,
      required_tools: [],
    })
    expect({
      installation,
      configuredUrls: configured.skills?.urls,
      installed,
      runtime,
      manifest,
      supportingContent: await readFile(path.join(path.dirname(materialized), "references", "guide.md"), "utf8"),
    }).toMatchObject({
      installation: { source: fixture.source, kind: "url" },
      configuredUrls: expect.arrayContaining([fixture.source]),
      installed: { name },
      runtime: { skills: expect.arrayContaining([{ name, description: `${name} remote publication fixture` }]) },
      manifest: {
        schema_version: 1,
        source: fixture.source,
        skill: name,
        files: [
          { path: "SKILL.md", bytes: expect.any(Number), sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
          { path: "references/guide.md", bytes: Buffer.byteLength(supportingContent), sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
        ],
        snapshot_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      supportingContent,
    })
    expect(installedInventory).toMatchObject({
      name,
      source_type: "config_url",
      source: fixture.source,
      location: materialized,
      writable: false,
      trust: "unknown",
    })
    } })
  }, 30_000)

  test("same-named Skills from different URLs publish source-separated verified snapshots", async () => {
    const name = `remote-source-identity-${crypto.randomUUID()}`
    const left = await remoteSkillFixture({ name, supportingContent: "left source bytes" })
    const right = await remoteSkillFixture({ name, supportingContent: "right source bytes" })
    const leftIssues: string[] = []
    const rightIssues: string[] = []
    const [leftRoots, rightRoots] = await Promise.all([
      Discovery.pull(left.source, (issue) => leftIssues.push(issue.message)),
      Discovery.pull(right.source, (issue) => rightIssues.push(issue.message)),
    ])
    const leftRoot = leftRoots[0]
    const rightRoot = rightRoots[0]
    if (!leftRoot || !rightRoot) {
      throw new Error(`Both Remote Skill sources must publish a snapshot: ${JSON.stringify({ leftIssues, rightIssues })}`)
    }
    const [leftManifest, rightManifest] = await Promise.all([
      Discovery.requirePublishedSnapshot(leftRoot, { source: left.source, skill: name }),
      Discovery.requirePublishedSnapshot(rightRoot, { source: right.source, skill: name }),
    ])
    const hash = (value: string) => createHash("sha256").update(value).digest("hex")
    expect({
      left: { root: leftRoot, source: leftManifest.source, digest: leftManifest.snapshot_digest },
      right: { root: rightRoot, source: rightManifest.source, digest: rightManifest.snapshot_digest },
    }).toEqual({
      left: {
        root: path.join(
          Discovery.dir(),
          "sources",
          hash(left.source),
          "skills",
          hash(name),
          "snapshots",
          leftManifest.snapshot_digest,
        ),
        source: left.source,
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      right: {
        root: path.join(
          Discovery.dir(),
          "sources",
          hash(right.source),
          "skills",
          hash(name),
          "snapshots",
          rightManifest.snapshot_digest,
        ),
        source: right.source,
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    })
  }, 30_000)
})
