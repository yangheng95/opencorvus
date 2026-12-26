import { afterEach, expect, spyOn, test } from "bun:test"
import { appendFile, cp, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { CapabilityCatalogCache } from "@/capability/catalog"
import { CapabilityRules } from "@/capability/rules"
import { rankedToolUsage } from "@/cli/cmd/stats"
import { Config } from "@/config/config"
import { ExpertSquadPackageManager as Manager } from "@/expert-squad/manager"
import { ExpertSquadRegistry as Registry } from "@/expert-squad/registry"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { PackageUpdateClient } from "@/package-update/client"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { ensureGenomeExpertSquadBridge } from "@/rsi/expert-squad-bridge"
import { GatewayRsiDaemon } from "@/rsi/gateway-daemon"
import { GenomeRepository } from "@/rsi/genome-repo"
import { RsiOperationStore } from "@/rsi/operation-store"
import { RsiOperationTable } from "@/rsi/rsi.sql"
import { ensureSessionGenomePin } from "@/rsi/session-pin"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { GenomeRepositoryCorruptError } from "@/rsi/types"
import { lookupExecutionSession } from "@/server/routes/session/execution"
import { Session } from "@/session"
import { skillDisabledReason, skillLoaderAvailable } from "@/skill/eligibility"
import { Skill } from "@/skill/skill"
import { Database, eq } from "@/storage/db"
import { ToolRegistry } from "@/tool/registry"
import { Filesystem } from "@/util/filesystem"
import { payloadPackageSources } from "../generated/expert-squad-payload"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

const id = "review-debug"
const source = path.resolve(import.meta.dir, "../../../expert-squads/builtin", id)
const skill = Skill.Info.parse({
  name: "contract-audit",
  description: "Review a contract",
  location: "mission:contract-audit",
  content: "Review clauses",
  required_tools: [],
})

test("BU-01 concurrent private validators and publishers retain a loadable immutable revision", async () => {
  await using project = await memoryDirectory()
  const root = path.join(project.path, id)
  await cp(source, root, { recursive: true })
  await appendFile(path.join(root, "README.md"), "\n" + crypto.randomUUID() + "\n")
  using reads = spyOn(Filesystem, "readText")
  const revisions = await Promise.all(
    [false, true, false, true].map((persistSnapshot) => Registry.loadSourcePackage(root, { persistSnapshot })),
  )
  const roots = reads.mock.calls
    .filter(([file]) => path.basename(file) === Registry.MANIFEST)
    .map(([file]) => path.dirname(file))
  const privateRoots = new Set(roots.filter((root) => !Registry.isImmutableSnapshotRoot(root)))
  const sharedRoots = new Set(roots.filter(Registry.isImmutableSnapshotRoot))
  expect({ private: privateRoots.size, shared: sharedRoots.size }).toEqual({ private: 2, shared: 1 })
  const published = await Registry.loadPackageRevisionSnapshot(revisions[1].packageDigest)
  expect(revisions.map((item) => item.packageDigest)).toEqual(revisions.map(() => published.packageDigest))
  expect({ id: published.id, immutable: Registry.isImmutableSnapshotRoot(published.root) }).toEqual({
    id,
    immutable: true,
  })
}, 60_000)

test("BU-02 recreated project patrol uses the live generation for both scheduling clocks", async () => {
  const projectID = crypto.randomUUID()
  const insert = () =>
    Database.use((db) =>
      db
        .insert(ProjectTable)
        .values({ id: projectID, worktree: "/" + projectID, sandboxes: [] })
        .returning()
        .get(),
    )
  const original = insert()
  const scope = { scope: "project" as const, projectID }
  const pointer = await GenomeRepository.ensureInitialized(scope)
  const fail = (time: number, retired?: string) =>
    Database.use((db) => {
      const operation = crypto.randomUUID()
      db.insert(RsiOperationTable)
        .values({
          id: operation,
          scope_key: pointer.scopeKey,
          correlation_id: operation,
          idem: operation,
          kind: "evolve",
          state: "failed",
          phase: "curate",
          created_ms: time,
          updated_ms: time + 1,
          due_ms: time,
          request: { automatic: true, mode: "curate", retiredProjectGeneration: retired },
        })
        .run()
    })
  const read = () => GatewayRsiDaemon.automaticPatrolScopes().find((entry) => entry.projectID === projectID)
  fail(900)
  expect(read()).toMatchObject({ last: 900, failedAt: 901 })
  Database.immediateTransaction((db) => {
    RsiOperationStore.settleUnavailableScopes(db, projectID)
    db.delete(ProjectTable).where(eq(ProjectTable.id, projectID)).run()
  })
  insert()
  await GenomeRepository.ensureInitialized(scope)
  expect(read()).toEqual({ key: pointer.scopeKey, projectID, last: null, failedAt: null })
  fail(100)
  fail(800, original.generation)
  expect(read()).toMatchObject({ last: 100, failedAt: 101 })
}, 60_000)

test("BU-03 pinned market inventory keeps Genome and disk provenance and propagates corrupt revisions", async () => {
  await using project = await memoryProject()
  ensureGenomeExpertSquadBridge()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const input = { projectDirectory: project.path, id }
      const factory = ensureSessionGenomePin({ projectID: Instance.project.id })
      const corrupt = { ...factory, projectCommit: "invalid-commit", projectActivationID: null }
      for (const read of [() => Registry.discoverAvailable(project.path), () => Manager.payloadMarketDetail(input)]) {
        await expect(GenomeTreeCache.providePin(corrupt, () => read())).rejects.toBeInstanceOf(
          GenomeRepositoryCorruptError,
        )
      }
      const payload = payloadPackageSources.find((item) => item.id === id)!
      const declaration = Registry.loadEmbeddedPackageDeclaration(payload)
      const files = Object.fromEntries(
        Object.entries(payload.files).map(([name, bytes]) => [name, Registry.embeddedPackageTextFile(bytes, name)]),
      )
      // The built-in namespace is reserved for publication. Supply a provider
      // inventory here to exercise the market's treatment of an identical package.
      using resolver = spyOn(EffectiveGenome, "resolveExpertSquads").mockReturnValue([
        {
          id,
          namespace: payload.namespace,
          source: "project",
          files,
          manifest: declaration.manifest,
          packageDigest: declaration.packageDigest,
          tier: 1,
          skillRefs: [],
          toolRefs: [],
          mcpServerRefs: [],
          fileCount: Object.keys(files).length,
          totalBytes: Object.values(files).reduce((n, text) => n + Buffer.byteLength(text), 0),
        },
      ])
      const market = async () => {
        const page = await Manager.payloadMarketPage({ ...input, query: id })
        const detail = await Manager.payloadMarketDetail(input)
        return {
          scopes: page.entries.find((entry) => entry.id === id)?.installationScopes,
          installations: detail?.installations,
        }
      }
      const installed: Awaited<ReturnType<typeof market>> = {
        scopes: ["project"],
        installations: [
          {
            installationScope: "project",
            installedVersion: declaration.version,
            installedPackageDigest: declaration.packageDigest,
            updateAvailable: false,
          },
        ],
      }
      await GenomeTreeCache.providePin(corrupt, async () => {
        expect(await market()).toEqual(installed)
        expect(
          (await Registry.discoverAvailableIdentities(project.path)).items.find((item) => item.id === id),
        ).toMatchObject({ source: "genome", location: "project" })
      })
      await GenomeTreeCache.providePin(factory, async () => {
        expect(await market()).toEqual({ scopes: [], installations: [] })
        await Manager.installPayloadPackage({ ...input, installationScope: "project" })
        expect(await market()).toEqual(installed)
        expect(
          (await Registry.discoverAvailableIdentities(project.path)).items.find((item) => item.id === id),
        ).toMatchObject({ source: "disk", location: "project" })
      })
    },
  })
}, 60_000)

test("BU-04 a later named grant admits its loader until the exact expiration boundary", () => {
  const deny: CapabilityRules.Rule = { permission: "skill", pattern: "*", action: "deny" }
  const grant: CapabilityRules.Rule = { permission: "skill", pattern: skill.name, action: "allow" }
  const allowedToolIDs = new Set(["skill"])
  const loader = (permission: CapabilityRules.Ruleset) =>
    skillLoaderAvailable({
      toolID: "skill",
      allowedToolIDs,
      runtime: { options: {}, permission },
    })
  expect([loader([deny, grant]), loader([grant, deny]), loader([deny, grant, deny])]).toEqual([true, false, false])
  expect(loader([deny, grant, { ...grant, action: "deny" }])).toBe(false)
  const input = {
    skill: { ...skill, expires_at: new Date(1000).toISOString() },
    runtime: { options: {}, permission: [deny, grant] },
    allowedToolIDs,
    toolAvailable: loader([deny, grant]),
  }
  expect([999, 1000, 1001].map((now) => skillDisabledReason({ ...input, now }))).toEqual([
    undefined,
    "permission_denied",
    "permission_denied",
  ])
})

test("BU-05 each normalized Mission Skill field participates in the detached frozen revision", () => {
  const snapshot = (patch: Partial<Skill.Info>) =>
    MissionSkillCatalog.canonicalCatalogSnapshot({ skills: [{ ...skill, ...patch }], issues: [] })
  const auto_detect = { files: ["contract.txt"], task_signals: { request_text_any: ["contract"] } }
  const catalog = snapshot({ auto_detect })
  auto_detect.task_signals.request_text_any.push("other")
  const saved = catalog.skills[0].auto_detect!.task_signals!.request_text_any!
  expect({ terms: saved, frozen: Object.isFrozen(saved) }).toEqual({ terms: ["contract"], frozen: true })
  const variants: Partial<Skill.Info>[] = [
    {},
    { platforms: ["linux"] },
    { expires_at: new Date(1000).toISOString() },
    { priority: 1 },
    { compatibility: "local" },
    { metadata: { domain: "contracts" } },
    { auto_detect },
  ]
  expect(new Set(variants.map((patch) => snapshot(patch).revision)).size).toBe(variants.length)
})

test("BU-05 target export and uninstall isolate an unrelated invalid manifest", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const input = { projectDirectory: project.path, installationScope: "project" as const, id }
      await Manager.installPayloadPackage(input)
      const root = Registry.installedPackageRoot({ ...input, namespace: "other", id: "broken" })
      await mkdir(root, { recursive: true })
      await writeFile(path.join(root, Registry.MANIFEST), "{")
      expect(await Manager.exportArchive(input)).toMatchObject({
        id,
        namespace: "builtin",
        fileCount: expect.any(Number),
      })
      expect(await Manager.uninstallPackage({ ...input, beforeRemove: async () => "settled" })).toMatchObject({
        id,
        namespace: "builtin",
        beforeRemove: "settled",
        installationScope: "project",
      })
      expect((await Registry.discoverAvailableIdentities(project.path)).issues).toContainEqual(
        expect.objectContaining({ phase: "package.identity", id: "broken" }),
      )
    },
  })
}, 60_000)

test("BU-05 extension admission reports the publishing provider and invalid entry", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const host = await Plugin.extensionHost()
      const providerID = "test:invalid-entry"
      await host.register({
        id: providerID,
        kind: "tool-group",
        register(ctx) {
          ctx.registerToolProvider(providerID, { id: providerID, resolveTools: () => [{ id: "missing_init" }] })
        },
      })
      try {
        await expect(ToolRegistry.all()).rejects.toMatchObject({
          name: "InvalidDynamicToolError",
          providerID,
          index: 0,
          toolID: "missing_init",
        })
      } finally {
        await host.unregister(providerID)
      }
      await CapabilityCatalogCache.invalidate("old-owner")
      await CapabilityCatalogCache.invalidate(Array.from({ length: 300 }, (_, index) => "owner-" + index))
      expect(await CapabilityCatalogCache.invalidate("old-owner")).toEqual({ "old-owner": 1 })
    },
  })
}, 60_000)

test("BU-06 zero is a real tool limit and unbounded results preserve count order", () => {
  const rows = [
    { tool: "read", count: 1 },
    { tool: "write", count: 3 },
  ]
  expect([rankedToolUsage(rows, 0), rankedToolUsage(rows, 1), rankedToolUsage(rows)]).toEqual([
    [],
    [rows[1]],
    [rows[1], rows[0]],
  ])
})

test("BU-06 execution lookup distinguishes missing sessions from operational failures", async () => {
  expect(await lookupExecutionSession("ses_bu_missing")).toBeUndefined()
  const failure = new Error("storage read failed")
  using lookup = spyOn(Session, "get").mockRejectedValue(failure)
  await expect(lookupExecutionSession("ses_bu_failure")).rejects.toBe(failure)
})

test("BU-06 invalid package responses share a typed error and cancellation keeps its reason", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({ package_updates: { server_url: "http://127.0.0.1:1" } })
      const request = { kind: "skill" as const, identity: skill.name }
      for (const body of [Uint8Array.of(0xff), "{", "{}"]) {
        const fetcher = Object.assign(async () => new Response(body), { preconnect: fetch.preconnect })
        await expect(PackageUpdateClient.fetchArchive({ ...request, fetcher })).rejects.toBeInstanceOf(
          PackageUpdateClient.FetchError,
        )
      }
      const controller = new AbortController()
      const error = new Error("cancelled")
      controller.abort(error)
      await expect(PackageUpdateClient.fetchArchive({ ...request, signal: controller.signal })).rejects.toBe(error)
    },
  })
}, 60_000)
