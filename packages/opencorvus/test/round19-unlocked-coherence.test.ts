import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Env } from "@/env"
import { Global } from "@/global"
import { deleteProject, ProjectDeleteTestHooks } from "@/project/delete"
import {
  ProjectDeletionCleanupTestHooks,
  recoverProjectDeletionCleanup,
  type ProjectDeletionCleanupPlan,
} from "@/project/deletion-cleanup"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { dashscopeKey } from "@/provider/dashscope"
import { buildState, globalStateFor, readCachedState, scopedStates, stateFor } from "@/provider/provider-state"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { serverErrorResponse } from "@/server/error-handler"
import { AttachmentRoutes } from "@/server/routes/attachment"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("both attachment reads enforce the directory header when the query is blank", async () => {
  await using project = await memoryDirectory()
  const { project: owner } = await Project.fromDirectory(project.path)
  const app = new Hono().onError(serverErrorResponse).route("/attachment", AttachmentRoutes())
  for (const suffix of ["", "/reference"]) {
    const response = await app.request(`/attachment/foreign/document.txt${suffix}?directory=`, {
      headers: { "x-opencorvus-directory": encodeURIComponent(project.path) },
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({
      name: "AttachmentProjectBoundaryError",
      data: { actualProjectID: "foreign", expectedProjectID: owner.id },
    })
  }
}, 60_000)

test("a vendor loader and the saved key observe one immutable generation during credential rotation", async () => {
  await using root = await memoryDirectory()
  await Global.provideRoot(root.path, async () => {
    await Global.bootstrap()
    const config = Config.Info.parse({ enabled_providers: ["anthropic"], provider: { anthropic: { models: {} } } })
    const credential = (key: string) => Auth.set("anthropic", { type: "api", key, metadata: { authMethod: "bearer" } })
    await credential("fixture-first")
    const snapshot = await Auth.snapshotWithIssues()
    expect(Object.isFrozen(snapshot.generation.generations)).toBe(true)
    expect(Object.isFrozen(snapshot.credentials.anthropic)).toBe(true)
    const initial = await buildState(config, {
      environment: {},
      async pluginHooks() {
        await credential("fixture-next")
        return []
      },
    })
    expect(initial.providers.anthropic).toMatchObject({ key: "fixture-first", options: { authToken: "fixture-first" } })
    const next = await globalStateFor(config)
    expect(next.providers.anthropic).toMatchObject({ key: "fixture-next", options: { authToken: "fixture-next" } })
    expect(await globalStateFor(config)).toBe(next)
    const file = path.join(Global.Path.data, "auth.json")
    await fs.writeFile(file, "{")
    expect((await globalStateFor(config)).issues).toContainEqual(expect.objectContaining({ phase: "auth.read" }))
    await fs.writeFile(file, "{}")
    await credential("fixture-recovered")
    expect((await globalStateFor(config)).providers.anthropic.key).toBe("fixture-recovered")
  })
}, 60_000)

test("project cache follows only consumed discovery and endpoint variables, including validation reads", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, async fn() {
    const config = Config.Info.parse({
      enabled_providers: ["wave"],
      provider: { wave: {
        env: ["WAVE_KEY"], npm: "@ai-sdk/openai-compatible", api: "https://${WAVE_REGION}.invalid/v1", models: { probe: {} },
      } },
    })
    Env.set("WAVE_KEY", "fixture-one")
    Env.set("WAVE_REGION", "first")
    const first = await stateFor(config)
    expect(first.providers.wave.models.probe.api.url).toBe("https://first.invalid/v1")
    Env.set("WAVE_UNRELATED", "updated")
    expect(await stateFor(config)).toBe(first)
    Env.set("WAVE_REGION", "second")
    const second = await stateFor(config)
    expect(second.providers.wave.models.probe.api.url).toBe("https://second.invalid/v1")
    expect(await readCachedState([scopedStates()], config, true)).toBe(second)
    Env.set("WAVE_KEY", "fixture-two")
    expect((await stateFor(config)).providers.wave.key).toBe("fixture-two")
  } })
}, 60_000)

test("concurrent DashScope readers share the first published deadline in the bound runtime", async () => {
  await using root = await memoryDirectory()
  await Global.provideRoot(root.path, async () => {
    await Global.bootstrap()
    const embedded = { OPENCORVUS_EMBEDDED_DASHSCOPE_KEY: "fixture-shared", OPENCORVUS_EMBEDDED_DASHSCOPE_TTL_HOURS: "1" }
    const deadlines: number[] = []
    const read = () => dashscopeKey({}, embedded, (deadline) => deadlines.push(deadline))
    expect(await Promise.all([read(), read(), read()])).toEqual(["fixture-shared", "fixture-shared", "fixture-shared"])
    const file = path.join(Global.Path.state, "dashscope-embedded.json")
    const saved: { first: number } = JSON.parse(await fs.readFile(file, "utf8"))
    const deadline = saved.first + 3_600_000
    expect(deadlines).toEqual([deadline, deadline, deadline])
  })
}, 60_000)

test("the bound runtime owns DashScope lifetime and cache reuse ends at embedded credential expiry", async () => {
  await using root = await memoryDirectory()
  await Global.provideRoot(root.path, async () => {
    await Global.bootstrap()
    await Instance.provide({ directory: root.path, async fn() {
      Env.remove("DASHSCOPE_API_KEY")
      Env.set("OPENCORVUS_EMBEDDED_DASHSCOPE_KEY", "fixture-embedded")
      Env.set("OPENCORVUS_EMBEDDED_DASHSCOPE_TTL_HOURS", "0.001")
      const config = Config.Info.parse({ enabled_providers: ["alibaba-cn"], provider: { "alibaba-cn": { models: {} } } })
      const first = await stateFor(config)
      expect(first.credentialSources["alibaba-cn"]).toEqual({ kind: "embedded" })
      const file = path.join(Global.Path.state, "dashscope-embedded.json")
      const saved: { first: number } = JSON.parse(await fs.readFile(file, "utf8"))
      await Bun.sleep(Math.max(0, saved.first + 3601 - Date.now()))
      const expired = await stateFor(config)
      expect(expired.credentialSources["alibaba-cn"]).toEqual({ kind: "provider_config" })
      expect(await stateFor(config)).toBe(expired)
    } })
  })
}, 60_000)

test("Project deletion journals detached worktrees, checkpoints and the exact genome until retry succeeds", async () => {
  await using project = await memoryDirectory()
  const temp = await Global.createTemporaryDirectory("subagent-worktree-")
  const directory = path.join(temp, "wt")
  await fs.mkdir(directory)
  const { parent, child, owner } = await Instance.provide({ directory: project.path, async fn() {
    const parent = await Session.create({ kind: "assistant", title: "Owner" })
    const child = await Session.createNext({
      kind: "assistant", parentID: parent.id, directory, title: "Delegate",
      metadata: { delegation: {
        kind: "session-local", worktreeIsolation: true, worktreeState: "active",
        baseWorktree: project.path, worktreeDirectory: directory,
      } },
    })
    return { parent, child, owner: Instance.project }
  } })
  const checkpoint = path.join(Global.Path.data, "checkpoints", child.id)
  const genome = GenomeTreeCache.repoPath("project", owner.id)
  await fs.mkdir(checkpoint, { recursive: true })
  await fs.mkdir(genome, { recursive: true })
  const active = ProjectDeletionCleanupTestHooks.root()
  const held = genome + ".held"
  using hook = ProjectDeleteTestHooks.replaceBeforeDatabaseCommit(async () => {
    const [name] = (await fs.readdir(active)).filter((file) => file.endsWith(".json"))
    const manifest: ProjectDeletionCleanupPlan["manifest"] = JSON.parse(await fs.readFile(path.join(active, name), "utf8"))
    expect(manifest.resources).toMatchObject({
      genomeRepo: genome,
      sessions: expect.arrayContaining([
        expect.objectContaining({ id: parent.id }),
        expect.objectContaining({
          id: child.id,
          worktree: expect.objectContaining({ base: project.path, directory }),
        }),
      ]),
    })
    await fs.rename(genome, held)
    await fs.mkdir(genome)
    await fs.writeFile(path.join(genome, "owner"), "replacement")
  })
  const receipt = await deleteProject(owner, {
    actor: "user", source: "project.delete", surface: "api", requestID: crypto.randomUUID(),
    reason: "Retire the exact project resources and recover an interrupted cleanup",
  })
  expect(receipt).toMatchObject({ status: "committed_with_residue", residue: [{ path: genome }] })
  expect(await fs.readFile(path.join(genome, "owner"), "utf8")).toBe("replacement")
  await fs.rename(genome, genome + ".replacement")
  await fs.rename(held, genome)
  Database.close()
  expect(await recoverProjectDeletionCleanup()).toEqual({ unreconciled: [], retainedOperationIDs: [] })
  for (const root of [checkpoint, temp, genome]) {
    await fs.mkdir(root)
    await fs.writeFile(path.join(root, "owner"), "recreated")
  }
  expect(await recoverProjectDeletionCleanup()).toEqual({ unreconciled: [], retainedOperationIDs: [] })
  for (const root of [checkpoint, temp, genome]) {
    expect(await fs.readFile(path.join(root, "owner"), "utf8")).toBe("recreated")
  }
}, 90_000)
