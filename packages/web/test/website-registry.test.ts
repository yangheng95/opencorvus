import { configure } from "@zip.js/zip.js"
import { Database } from "bun:sqlite"
import { V1_DDL, sha256 } from "../src/lib/website-registry-schema"
import { createWebsiteRegistrySeed } from "../script/generate-public-market"
import { shippedDistributionSources } from "../../opencorvus/script/website-boundary/script/expert-squad-shipped-inventory.js"
import { rejected } from "./rejected"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { access, mkdtemp, readFile, rename, rm } from "node:fs/promises"
import { createHash } from "node:crypto"
import os from "node:os"
import path from "node:path"
import {
  LEGACY_SCHEMA_CHECKSUM,
  SCHEMA_CHECKSUM,
  WebsiteRegistry,
  inspectWebsiteRegistrySchema,
  readWebsiteRegistrySeed,
} from "../src/lib/website-registry"
import { importWebsiteRegistryPublication } from "../src/lib/website-registry-import"
import {
  WebsiteRegistryMissingError,
  WebsiteRegistryCounterError,
  WebsiteRegistryStorageError,
  WebsiteRegistryConflictError,
  WebsiteRegistryIntegrityError,
} from "../src/lib/website-registry-contract"
import { registryDigest, websiteRegistryFacts } from "../src/lib/website-registry-contract"
import { validateWebsiteRegistrySeed } from "../src/lib/website-registry-seed-validation"
import { ExpertSquadRegistry } from "../../opencorvus/script/website-boundary/src/expert-squad/registry.js"
import { builtInPackageSources } from "../../opencorvus/script/website-boundary/src/expert-squad/builtin/index.js"
import { payloadPackageSources } from "../../opencorvus/script/website-boundary/generated/expert-squad-payload.js"
import { projectPublicSquadRecord } from "../src/content/public-market"
import { projectExpertSquadFacts } from "../src/lib/expert-squad-facts"
import { generateExpertSquadDistribution } from "../script/generate-expert-squad-distribution"
import type { WebsiteRegistrySeed } from "../src/lib/website-registry-contract"

const exists = (target: string) =>
  access(target)
    .then(() => true)
    .catch(() => false)

const webRoot = path.resolve(import.meta.dir, "..")
let distributionRoot: string
let root = ""
let registry: WebsiteRegistry

async function makeSeed(
  options: ReturnType<typeof shippedDistributionSources>,
  sourceRoot: string,
): Promise<WebsiteRegistrySeed> {
  const distribution = await generateExpertSquadDistribution(
    path.join(sourceRoot, "expert-squads"),
    path.join(sourceRoot, "distribution-metadata.ts"),
    [],
    options,
  )
  const records = options.sources.map((source) =>
    projectPublicSquadRecord(projectExpertSquadFacts(ExpertSquadRegistry.loadEmbeddedPackageDeclaration(source))),
  )
  return createWebsiteRegistrySeed(records, distribution)
}

function singlePackagePublication(source: ExpertSquadRegistry.EmbeddedPackageSource, sourceRoot: string) {
  return makeSeed({ sources: [source], embeddedIdentities: new Set() }, sourceRoot)
}

beforeAll(async () => {
  // Thousands of small files are processed serially. Keep the real ZIP codec
  // on this thread instead of paying the worker handoff cost for each entry.
  configure({ useWebWorkers: false })
  root = await mkdtemp(path.join(os.tmpdir(), "opencorvus-website-registry-"))
  distributionRoot = path.join(root, "distribution")
  const seed = await makeSeed(shippedDistributionSources(path.resolve(webRoot, "../..")), distributionRoot)
  await Bun.write(path.join(distributionRoot, "website-registry-seed.json"), JSON.stringify(seed))
  registry = await WebsiteRegistry.provision(path.join(root, "registry.sqlite3"), path.join(root, "data"))
}, 360_000)

afterAll(async () => {
  configure({ useWebWorkers: true })
  registry?.close()
  registry = undefined!
  Bun.gc(true)
  await Bun.sleep(100)
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test("projects every embedded package from its indexed authoring root into the Registry seed", async () => {
  const seed = await readWebsiteRegistrySeed(path.join(distributionRoot, "website-registry-seed.json"))
  const embedded = seed.packages.filter((entry) => entry.disposition === "embedded_already_available")
  expect(embedded.map((entry) => entry.identity.id).sort()).toEqual([
    "advanced",
    "base",
    "dynamic",
    "research-studio",
    "squad-sdk",
  ])
  const dynamic = embedded.find((entry) => entry.identity.id === "dynamic")!
  expect(dynamic.identity.namespace).toBe("builtin")
  expect(dynamic.agents.map((agent) => agent.id).sort()).toEqual([
    "dynamic-builder",
    "dynamic-generalist",
    "dynamic-verifier",
  ])
  expect((await readFile(path.join(distributionRoot, dynamic.archive.path))).byteLength).toBe(dynamic.archive.bytes)
})

test("projects a valid package with optional static workflows as an empty workflow inventory", () => {
  const loaded = ExpertSquadRegistry.loadEmbeddedPackageDeclaration(
    builtInPackageSources.find((source) => source.id === "dynamic")!,
  )
  delete loaded.manifest.capability_projection.virtual_workflows
  const facts = projectExpertSquadFacts(loaded)
  expect({
    identity: facts.identity.id,
    agents: facts.agents.map((agent) => agent.id).sort(),
    workflows: facts.workflows,
  }).toEqual({
    identity: "dynamic",
    agents: ["dynamic-builder", "dynamic-generalist", "dynamic-verifier"],
    workflows: [],
  })
})

test("rejects a seed whose disposition facts were swapped outside the signed catalog", async () => {
  const seed = await readWebsiteRegistrySeed(path.join(distributionRoot, "website-registry-seed.json"))
  const tampered = structuredClone(seed)
  const embedded = tampered.packages.find((entry) => entry.disposition === "embedded_already_available")!
  const importable = tampered.packages.find((entry) => entry.disposition === "bundled_market_importable")!
  ;[embedded.disposition, importable.disposition] = [importable.disposition, embedded.disposition]
  expect(await rejected(validateWebsiteRegistrySeed(tampered, distributionRoot))).toBeInstanceOf(
    WebsiteRegistryIntegrityError,
  )
})

const frontendSource = payloadPackageSources.find((source) => source.id === "frontend-replica")!

test("publishes translated copy under the same catalog while retaining the revision, history and counter", async () => {
  const sourceRoot = path.join(root, "translated")
  const db = await WebsiteRegistry.provision(path.join(root, "translated.sqlite3"), path.join(root, "translated-data"))
  try {
    const first = await singlePackagePublication(frontendSource, sourceRoot)
    const original = first.packages[0]!
    const { namespace, id, version, digest } = original.identity
    const firstID = await importWebsiteRegistryPublication(db, first, sourceRoot)
    const prior = db.squad(namespace, id)!
    const descriptor = db.archive(namespace, id, version, digest)!
    await db.archiveResponse(descriptor)

    const next = structuredClone(first)
    const entry = next.packages[0]!
    entry.locales[0]!.description = "A new English description"
    entry.locales[1]!.description = "更新后的中文说明"
    const secondID = await importWebsiteRegistryPublication(db, next, sourceRoot)
    expect(secondID).toBe(firstID + 1)
    expect(await importWebsiteRegistryPublication(db, next, sourceRoot)).toBe(secondID)
    for (const [locale, description] of [
      ["root", "A new English description"],
      ["zh-cn", "更新后的中文说明"],
    ] as const) {
      expect(db.representation(locale, { limit: 1, offset: 0 })?.records).toMatchObject([{ description }])
      expect(db.representation(locale, { namespace, id })?.record).toMatchObject({ description })
    }

    const nested = structuredClone(next)
    const translated = nested.packages[0]!
    translated.agents[0]!.displayLabel.root = "Updated agent"
    translated.agents[0]!.localizedDescription["zh-cn"] = "新成员说明"
    translated.workflows[0]!.displayLabel["zh-cn"] = "新工作流"
    translated.workflows[0]!.nodes[0]!.localizedDescription.root = "Updated node"
    const thirdID = await importWebsiteRegistryPublication(db, nested, sourceRoot)
    expect(thirdID).toBe(secondID + 1)
    expect(db.squad(namespace, id)).toMatchObject({
      identity: original.identity,
      agents: translated.agents,
      workflows: translated.workflows,
    })
    expect(await db.readiness()).toMatchObject({ publication: { id: thirdID, catalogSha256: first.catalog.sha256 } })
    expect(db.archive(namespace, id, version, digest)).toEqual(descriptor)
    expect(
      db.sqlite
        .query(
          "SELECT id, package_digest, facts_sha256, response_count FROM squad_revision r JOIN revision_download_counter c ON c.revision_id = r.id",
        )
        .all(),
    ).toEqual([
      {
        id: descriptor.revisionID,
        package_digest: digest,
        facts_sha256: original.factsSha256,
        response_count: 1,
      },
    ])
    expect(await importWebsiteRegistryPublication(db, first, sourceRoot)).toBe(firstID)
    expect(db.squad(namespace, id)).toEqual(prior)
    expect(await importWebsiteRegistryPublication(db, nested, sourceRoot)).toBe(thirdID)
    expect(db.sqlite.query("SELECT publication_id FROM publication_revision ORDER BY publication_id").all()).toEqual(
      [firstID, secondID, thirdID].map((publication_id) => ({ publication_id })),
    )
  } finally {
    db.close()
  }
}, 30_000)

test("accepts publication-owned repacks and rejects changed intrinsic facts for one version", async () => {
  const sourceRoot = path.join(root, "conflicts")
  const db = await WebsiteRegistry.provision(path.join(root, "conflicts.sqlite3"), path.join(root, "conflicts-data"))
  try {
    const first = await singlePackagePublication(frontendSource, sourceRoot)
    const active = await importWebsiteRegistryPublication(db, first, sourceRoot)
    const changedRoot = path.join(root, "changed")
    const changed = await singlePackagePublication(
      {
        ...frontendSource,
        files: { ...frontendSource.files, "README.md": "Revised package under the same version" },
      },
      changedRoot,
    )
    expect(await rejected(importWebsiteRegistryPublication(db, changed, changedRoot))).toBeInstanceOf(
      WebsiteRegistryConflictError,
    )

    // A ZIP comment changes only the archive identity. Rebind the catalog
    // to the valid repack so this passes byte and declaration verification.
    const repack = structuredClone(first)
    const archive = repack.packages[0]!.archive
    const bytes = await readFile(path.join(sourceRoot, archive.path))
    const comment = Buffer.from("repacked")
    bytes.writeUInt16LE(comment.length, bytes.length - 2)
    const zipped = Buffer.concat([bytes, comment])
    archive.path = archive.path.replace(archive.sha256, sha256(zipped))
    archive.sha256 = sha256(zipped)
    archive.bytes = zipped.length
    await Bun.write(path.join(sourceRoot, archive.path), zipped)
    const catalog: { packages: { archive: typeof archive }[] } = JSON.parse(
      await readFile(path.join(sourceRoot, first.catalog.path), "utf8"),
    )
    catalog.packages[0]!.archive = archive
    const rebound = Buffer.from(JSON.stringify(catalog))
    repack.catalog = {
      sha256: sha256(rebound),
      bytes: rebound.length,
      path: `/expert-squads/catalogs/${sha256(rebound)}.json`,
    }
    await Bun.write(path.join(sourceRoot, repack.catalog.path), rebound)
    const repacked = await importWebsiteRegistryPublication(db, repack, sourceRoot)
    expect(await db.readiness()).toMatchObject({ publication: { id: repacked } })
    const { namespace, id, version, digest } = first.packages[0]!.identity
    expect(db.archive(namespace, id, version, digest)?.sha256).toBe(archive.sha256)
    expect(await importWebsiteRegistryPublication(db, first, sourceRoot)).toBe(active)
    expect(db.archive(namespace, id, version, digest)?.sha256).toBe(first.packages[0]!.archive.sha256)

    const validated = await validateWebsiteRegistrySeed(first, sourceRoot)
    const entry = validated.seed.packages[0]!
    entry.agents[0]!.baseRole = "changed-role"
    entry.factsSha256 = registryDigest(websiteRegistryFacts(entry))
    expect(await rejected(validateWebsiteRegistrySeed(validated.seed, sourceRoot))).toBeInstanceOf(
      WebsiteRegistryIntegrityError,
    )
    expect(await rejected(db.importValidatedPublication(validated))).toBeInstanceOf(WebsiteRegistryConflictError)
    expect(await db.readiness()).toMatchObject({ publication: { id: active } })
    db.sqlite.run("UPDATE publication SET projection_sha256 = ? WHERE id = ?", [first.catalog.sha256, active])
    expect(await rejected(db.readiness())).toBeInstanceOf(WebsiteRegistryIntegrityError)
  } finally {
    db.close()
  }
}, 30_000)

test("upgrades v1 in place, verifies its original projection and preserves downloads, views and history", async () => {
  const sourceRoot = path.join(root, "migration")
  const seed = await singlePackagePublication(frontendSource, sourceRoot)
  const original = seed.packages[0]!
  const { namespace, id, version, digest } = original.identity
  const data = path.join(root, "migration-data")
  const sourcePath = path.join(root, "migration-source.sqlite3")
  const source = await WebsiteRegistry.provision(sourcePath, data)
  const january = Date.UTC(2026, 0, 4) / 1000
  try {
    await importWebsiteRegistryPublication(source, seed, sourceRoot)
    await source.archiveResponse(source.archive(namespace, id, version, digest)!)
    source.recordView(january)
  } finally {
    source.close()
  }

  // Populate the released schema with real normalized rows. In v1 every
  // revision held the full projection digest and the sole bilingual copy.
  const file = path.join(root, "migration-v1.sqlite3")
  const old = new Database(file, { create: true, strict: true })
  try {
    old.run(V1_DDL)
    old.run("INSERT INTO registry_schema VALUES (1, ?, ?)", [sha256(V1_DDL), new Date().toISOString()])
    old.run("ATTACH DATABASE ? AS src", [sourcePath])
    old.run(`
      INSERT INTO publication SELECT id, catalog_sha256, catalog_path, catalog_bytes, resource_total,
        embedded_total, importable_total, imported_at, activated_at FROM src.publication;
      INSERT INTO registry_state SELECT * FROM src.registry_state;
      INSERT INTO archive SELECT * FROM src.archive;
      INSERT INTO squad_revision SELECT r.id, r.namespace, r.squad_id, r.version, r.package_digest,
        pr.projection_sha256, pr.archive_sha256, pr.archive_path, pr.disposition, r.name, r.label,
        r.canonical_description, r.canonical_selector_summary, pr.projected_skills, pr.projected_tools, pr.projected_mcp,
        r.package_skills, r.package_tools, r.package_mcp, r.configuration_fields, r.configuration_required, r.created_at
        FROM src.squad_revision r JOIN src.publication_revision pr ON r.id = pr.revision_id;
      INSERT INTO publication_revision SELECT publication_id, revision_id, ordinal FROM src.publication_revision;
      INSERT INTO squad_revision_locale SELECT revision_id, locale, label, description, selector_summary FROM src.publication_locale;
      INSERT INTO squad_revision_pillar SELECT * FROM src.squad_revision_pillar;
      INSERT INTO squad_agent SELECT a.*, l.zh_label, l.zh_description FROM src.squad_agent a
        JOIN src.publication_agent_locale l USING (revision_id, agent_id);
      INSERT INTO squad_workflow SELECT w.*, l.zh_label, l.zh_description FROM src.squad_workflow w
        JOIN src.publication_workflow_locale l USING (revision_id, workflow_id);
      INSERT INTO squad_workflow_node SELECT n.*, l.zh_description FROM src.squad_workflow_node n
        JOIN src.publication_workflow_node_locale l USING (revision_id, workflow_id, node_id);
      INSERT INTO squad_workflow_dependency SELECT * FROM src.squad_workflow_dependency;
      INSERT INTO revision_download_counter SELECT * FROM src.revision_download_counter;
      INSERT INTO site_view_month SELECT * FROM src.site_view_month;
      INSERT INTO site_view_summary SELECT * FROM src.site_view_summary;
      UPDATE squad_revision_locale SET description = 'drift' WHERE locale = 'en';
    `)
  } finally {
    old.close()
  }
  expect(inspectWebsiteRegistrySchema(file)).toBe("current")
  expect(await rejected(WebsiteRegistry.open(file, data))).toBeInstanceOf(WebsiteRegistryIntegrityError)
  const rolledBack = new Database(file, { strict: true })
  try {
    expect(rolledBack.query("SELECT version FROM registry_schema").get()).toEqual({ version: 1 })
    rolledBack.run("UPDATE squad_revision_locale SET description = ? WHERE locale = 'en'", [
      original.locales[0]!.description,
    ])
  } finally {
    rolledBack.close()
  }
  const upgraded = await WebsiteRegistry.open(file, data)
  try {
    expect(await upgraded.readiness()).toMatchObject({ schemaVersion: 3, publication: { id: 1 } })
    expect(upgraded.viewSummary(january)).toEqual({ month: "2026-01", monthViews: 1, totalViews: 1 })
    expect(await importWebsiteRegistryPublication(upgraded, seed, sourceRoot)).toBe(1)
    const translated = structuredClone(seed)
    translated.packages[0]!.locales[1]!.description = "迁移后发布"
    expect(await importWebsiteRegistryPublication(upgraded, translated, sourceRoot)).toBe(2)
    expect(upgraded.squad(namespace, id)?.description["zh-cn"]).toBe("迁移后发布")
    expect(upgraded.sqlite.query("SELECT revision_id, response_count FROM revision_download_counter").all()).toEqual([
      { revision_id: 1, response_count: 1 },
    ])
    expect(await importWebsiteRegistryPublication(upgraded, seed, sourceRoot)).toBe(1)
    expect(upgraded.squad(namespace, id)?.description["zh-cn"]).toBe(original.locales[1]!.description)
  } finally {
    upgraded.close()
  }
}, 60_000)

for (const id of ["advanced", "base", "dynamic", "research-studio", "squad-sdk"]) {
  test(`activates a new immutable ${id} revision while retaining the prior revision`, async () => {
    const sequenceRoot = await mkdtemp(path.join(os.tmpdir(), "opencorvus-website-revision-sequence-"))
    const sequenceRegistry = await WebsiteRegistry.provision(
      path.join(sequenceRoot, "registry.sqlite3"),
      path.join(sequenceRoot, "data"),
    )
    try {
      const current = structuredClone(
        [...builtInPackageSources, ...payloadPackageSources].find((source) => source.id === id),
      )
      if (!current) throw new Error(`${id} package source is missing`)
      const currentVersion = ExpertSquadRegistry.loadEmbeddedPackageDeclaration(current).manifest.version
      const readText = (name: string) => {
        const file = current.files[name]
        return typeof file === "string" ? file : Buffer.from(file.content, file.encoding).toString("utf8")
      }
      const priorVersion = "2026.09.02.1"
      const prior = {
        ...current,
        files: {
          ...current.files,
          "expert-squad.jsonc": readText("expert-squad.jsonc").replace(
            `"version": "${currentVersion}"`,
            `"version": "${priorVersion}"`,
          ),
          "README.md": `${readText("README.md")}\nPrior immutable revision fixture.\n`,
        },
      }

      const priorRoot = path.join(sequenceRoot, "prior")
      const currentRoot = path.join(sequenceRoot, "current")
      const priorSeed = await singlePackagePublication(prior, priorRoot)
      const currentSeed = await singlePackagePublication(current, currentRoot)
      expect(priorSeed.packages[0]!.identity).toMatchObject({ id, version: priorVersion })
      expect(currentSeed.packages[0]!.identity).toMatchObject({ id, version: currentVersion })

      const priorPublication = await importWebsiteRegistryPublication(sequenceRegistry, priorSeed, priorRoot)
      const currentPublication = await importWebsiteRegistryPublication(sequenceRegistry, currentSeed, currentRoot)
      expect(currentPublication).toBe(priorPublication + 1)
      expect(sequenceRegistry.squad("builtin", id)?.identity).toEqual(currentSeed.packages[0]!.identity)
      expect(
        sequenceRegistry.sqlite
          .query<
            { version: string; package_digest: string },
            [string]
          >("SELECT version,package_digest FROM squad_revision WHERE namespace='builtin' AND squad_id=? ORDER BY version")
          .all(id),
      ).toEqual([
        { version: priorVersion, package_digest: priorSeed.packages[0]!.identity.digest },
        { version: currentVersion, package_digest: currentSeed.packages[0]!.identity.digest },
      ])
      expect(
        sequenceRegistry.archive(
          "builtin",
          id,
          currentSeed.packages[0]!.identity.version,
          currentSeed.packages[0]!.identity.digest,
        ),
      ).toMatchObject({ sha256: currentSeed.packages[0]!.archive.sha256 })
    } finally {
      sequenceRegistry.close()
      Bun.gc(true)
      await Bun.sleep(100)
      await rm(sequenceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }, 30_000)
}

test(
  "imports, queries, counts, verifies, backs up, restores, and protects one immutable publication",
  async () => {
    const seed = await readWebsiteRegistrySeed(path.join(distributionRoot, "website-registry-seed.json"))
    const validated = await validateWebsiteRegistrySeed(seed, distributionRoot)
    const firstPublication = await registry.importValidatedPublication(validated)
    const repeatedPublication = await registry.importValidatedPublication(validated)
    expect(repeatedPublication).toBe(firstPublication)

    const ready = await registry.readiness()
    expect(ready).toMatchObject({
      status: "ready",
      publication: {
        total: seed.resources.total,
        embeddedAlreadyAvailable: seed.resources.embeddedAlreadyAvailable,
        bundledMarketImportable: seed.resources.bundledMarketImportable,
      },
    })
    const records = registry.squads()
    expect(records).toHaveLength(seed.resources.total)
    const {publicMarketZhTranslations}=await import("../src/content/market-zh")
    expect(Object.keys(publicMarketZhTranslations).sort()).toEqual(records.map(record=>`${record.identity.namespace}/${record.identity.id}`).sort())
    const { registryResponse } = await import("../src/lib/website-registry")
    const offset=records.findIndex(r=>r.identity.id==="frontend-replica")
    const page=registry.representation("zh-cn",{limit:1,offset})!
    const detail=registry.representation("zh-cn",{namespace:"builtin",id:"frontend-replica"})!
    expect(page.records).toMatchObject([{identity:records[offset]!.identity,label:records[offset]!.displayLabel["zh-cn"]}])
    expect(detail.record).toMatchObject({identity:records[offset]!.identity,label:records[offset]!.displayLabel["zh-cn"],
      agents:records[offset]!.agents.map(a=>({id:a.id,label:a.displayLabel["zh-cn"]}))})
    const variants=[page,detail,registry.representation("root",{limit:1,offset})!,
      registry.representation("zh-cn",{limit:1,offset:offset+1})!]
    expect(new Set(variants.map(item=>registryResponse(item).headers.get("etag"))).size).toBe(4)
    const { apiLocale, localizedHeaders } = await import("../src/lib/website-api")
    for (const language of ["en", "zh-CN"]) {
      const request = new Request("https://example.test/api/registry/v1/squads", {headers: {"Accept-Language": language}})
      const locale = apiLocale(request)
      const label = records[offset]!.displayLabel[locale]
      for (const selection of [{limit:1, offset}, {namespace:"builtin", id:"frontend-replica"}]) {
        const response = registryResponse(registry.representation(locale, selection)!)
        expect(response.headers.get("Content-Language")).toBe(language)
        expect(response.headers.get("Vary")).toBe("Accept-Language")
        expect(await response.json()).toMatchObject({locale:language, ...("limit" in selection ? {records:[{label}]} : {record:{label}})})
      }
    }
    expect(localizedHeaders("en",{Vary:"Origin"}).get("Vary")).toBe("Origin, Accept-Language")
    const frontend = registry.squad("builtin", "frontend-replica")
    expect(frontend).toEqual(records[offset])
    const expectedFrontend = seed.packages.find(
      (entry) => entry.identity.namespace === "builtin" && entry.identity.id === "frontend-replica",
    )!
    expect(frontend).toMatchObject({
      identity: { namespace: "builtin", id: "frontend-replica" },
      description: {
        root: expectedFrontend.locales.find((locale) => locale.locale === "en")!.description,
        "zh-cn": expectedFrontend.locales.find((locale) => locale.locale === "zh-CN")!.description,
      },
      displayLabel: {
        root: expectedFrontend.locales.find((locale) => locale.locale === "en")!.label,
        "zh-cn": expectedFrontend.locales.find((locale) => locale.locale === "zh-CN")!.label,
      },
    })
    expect(frontend?.workflows.flatMap((workflow) => workflow.nodes).length).toBeGreaterThan(0)
    const relationCounts = {
      publication_locale: seed.packages.length * 2,
      squad_revision_pillar: seed.packages.reduce((total, entry) => total + entry.pillars.length, 0),
      squad_agent: seed.packages.reduce((total, entry) => total + entry.agents.length, 0),
      squad_workflow: seed.packages.reduce((total, entry) => total + entry.workflows.length, 0),
      squad_workflow_node: seed.packages.reduce((total, entry) => total + entry.workflows.reduce((nodes, workflow) => nodes + workflow.nodes.length, 0), 0),
      squad_workflow_dependency: seed.packages.reduce((total, entry) => total + entry.workflows.reduce((dependencies, workflow) => dependencies + workflow.nodes.reduce((items, node) => items + node.dependsOn.length, 0), 0), 0),
    }
    for (const [table, expected] of Object.entries(relationCounts)) {
      expect(registry.sqlite.query<{ count: number }, []>(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count).toBe(expected)
    }

    const exact = records[0]!
    const archive = registry.archive(exact.identity.namespace, exact.identity.id, exact.identity.version, exact.identity.digest)!
    const archiveFile = path.join(root, "data", archive.relativePath)
    const head = await registry.archiveResponse(archive, "HEAD")
    const response = await registry.archiveResponse(archive)
    for (const metadata of [head, await registry.archiveResponse(archive, "HEAD")]) {
      expect(metadata.status).toBe(200)
      expect(metadata.body).toBeNull()
      expect([...metadata.headers]).toEqual([...response.headers])
    }
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("content-length")).toBe(String(archive.bytes))
    expect(response.headers.get("x-opencorvus-archive-sha256")).toBe(archive.sha256)
    const saved = archiveFile + ".saved"
    await rename(archiveFile, saved)
    try {
      await Bun.write(archiveFile, Buffer.alloc(archive.bytes))
      expect(
        createHash("sha256")
          .update(new Uint8Array(await response.arrayBuffer()))
          .digest("hex"),
      ).toBe(archive.sha256)
      expect(await rejected(registry.archiveResponse(archive))).toBeInstanceOf(WebsiteRegistryIntegrityError)
    } finally {
      await rm(archiveFile, { force: true })
      await rename(saved, archiveFile)
    }
    expect(
      registry.sqlite
        .query<{ response_count: number }, [number]>(
          "SELECT response_count FROM revision_download_counter WHERE revision_id = ?",
        )
        .get(archive.revisionID)?.response_count,
    ).toBe(1)

    registry.close()
    registry = undefined!
    Bun.gc(true)
    await Bun.sleep(100)
    registry = await WebsiteRegistry.open(path.join(root, "registry.sqlite3"), path.join(root, "data"))
    expect(
      registry.sqlite.query<{ response_count: number }, [number]>("SELECT response_count FROM revision_download_counter WHERE revision_id = ?").get(archive.revisionID)?.response_count,
    ).toBe(1)

    const backupPath = path.join(root, "backups", "registry.sqlite3")
    await registry.backup(backupPath)
    const restored = await WebsiteRegistry.open(backupPath, path.join(root, "data"))
    try {
      expect(await restored.readiness()).toMatchObject({ status: "ready", publication: { total: seed.resources.total } })
    } finally {
      restored.close()
    }

    const missingPath = `${archiveFile}.missing-probe`
    await rename(archiveFile, missingPath)
    try {
      expect(await rejected(registry.readiness())).toBeInstanceOf(WebsiteRegistryStorageError)
    } finally {
      await rename(missingPath, archiveFile)
    }
    expect(await registry.readiness()).toMatchObject({ status: "ready" })

    registry.sqlite.run("UPDATE publication SET catalog_bytes = catalog_bytes + 1 WHERE catalog_sha256 = ?", [seed.catalog.sha256])
    expect(await rejected(registry.importValidatedPublication(validated))).toBeInstanceOf(WebsiteRegistryConflictError)
    registry.sqlite.run("UPDATE publication SET catalog_bytes = ? WHERE catalog_sha256 = ?", [seed.catalog.bytes, seed.catalog.sha256])
    expect(await registry.importValidatedPublication(validated)).toBe(firstPublication)

    registry.sqlite.run("DELETE FROM revision_download_counter WHERE revision_id = ?", [archive.revisionID])
    expect(await rejected(registry.readiness())).toBeInstanceOf(WebsiteRegistryIntegrityError)
    const metadata = await registry.archiveResponse(archive, "HEAD")
    expect(metadata.status).toBe(200)
    expect([...metadata.headers]).toEqual([...response.headers])
    expect(await rejected(registry.archiveResponse(archive))).toBeInstanceOf(WebsiteRegistryCounterError)
    registry.sqlite.run("INSERT INTO revision_download_counter(revision_id, response_count) VALUES (?, ?)", [archive.revisionID, 1])
    expect(await registry.readiness()).toMatchObject({ status: "ready" })

    registry.sqlite.run("UPDATE publication SET embedded_total = embedded_total + 1, importable_total = importable_total - 1 WHERE catalog_sha256 = ?", [seed.catalog.sha256])
    expect(await rejected(registry.readiness())).toBeInstanceOf(WebsiteRegistryIntegrityError)
    registry.sqlite.run("UPDATE publication SET embedded_total = ?, importable_total = ? WHERE catalog_sha256 = ?", [seed.resources.embeddedAlreadyAvailable, seed.resources.bundledMarketImportable, seed.catalog.sha256])
    expect(await registry.readiness()).toMatchObject({ status: "ready" })

    const frontendRevision = registry.sqlite.query<{ id: number }, []>("SELECT id FROM squad_revision WHERE namespace = 'builtin' AND squad_id = 'frontend-replica'").get()!.id
    registry.sqlite.run("UPDATE publication_locale SET description = ? WHERE revision_id = ? AND locale = 'en'", ["drifted projection", frontendRevision])
    expect(await rejected(registry.readiness())).toBeInstanceOf(WebsiteRegistryIntegrityError)
    registry.sqlite.run("UPDATE publication_locale SET description = ? WHERE revision_id = ? AND locale = 'en'", [expectedFrontend.locales.find((locale) => locale.locale === "en")!.description, frontendRevision])
    expect(await registry.readiness()).toMatchObject({ status: "ready" })

    registry.sqlite.run(
      "UPDATE squad_revision SET package_digest = ? WHERE namespace = ? AND squad_id = ? AND version = ?",
      ["f".repeat(64), exact.identity.namespace, exact.identity.id, exact.identity.version],
    )
    expect(await rejected(registry.importValidatedPublication(validated))).toBeInstanceOf(WebsiteRegistryConflictError)
  },
  120_000,
)

test("keeps schema version 3 while counting page views by month and all time", async () => {
  const viewRoot = await mkdtemp(path.join(os.tmpdir(), "opencorvus-site-views-"))
  const viewRegistry = await WebsiteRegistry.provision(
    path.join(viewRoot, "registry.sqlite3"),
    path.join(viewRoot, "data"),
  )
  try {
    const seed = await singlePackagePublication(frontendSource, viewRoot)
    await importWebsiteRegistryPublication(viewRegistry, seed, viewRoot)
    expect(viewRegistry.sqlite.query<{ version: number; checksum: string }, []>("SELECT version, checksum FROM registry_schema").get()).toEqual({
      version: 3,
      checksum: SCHEMA_CHECKSUM,
    })
    const january = Date.UTC(2026, 0, 4) / 1000
    const february = Date.UTC(2026, 1, 2) / 1000
    expect(viewRegistry.viewSummary(january)).toEqual({ month: "2026-01", monthViews: 0, totalViews: 0 })
    expect(viewRegistry.recordView(january)).toEqual({ month: "2026-01", monthViews: 1, totalViews: 1 })
    expect(viewRegistry.recordView(january + 60)).toEqual({ month: "2026-01", monthViews: 2, totalViews: 2 })
    expect(viewRegistry.recordView(february)).toEqual({ month: "2026-02", monthViews: 1, totalViews: 3 })
    expect(viewRegistry.viewSummary(january)).toEqual({ month: "2026-01", monthViews: 2, totalViews: 3 })
    expect(await viewRegistry.readiness()).toMatchObject({ status: "ready", schemaVersion: 3 })

    // The monthly buckets are the ledger; a total that disagrees with them is corruption.
    viewRegistry.sqlite.run("UPDATE site_view_summary SET total_views = 9 WHERE singleton = 1")
    const failedBackup = path.join(viewRoot, "failed-backup.sqlite3")
    expect(await rejected(viewRegistry.backup(failedBackup))).toBeInstanceOf(WebsiteRegistryIntegrityError)
    expect(await rejected(access(failedBackup))).toMatchObject({ code: "ENOENT" })
    viewRegistry.sqlite.run("UPDATE site_view_summary SET total_views = 3 WHERE singleton = 1")
    expect(await viewRegistry.backup(path.join(viewRoot, "backup.sqlite3"))).toContain("backup.sqlite3")
  } finally {
    viewRegistry.close()
    Bun.gc(true)
    await Bun.sleep(100)
    await rm(viewRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 30_000)

test("resets the exact legacy v1 fingerprint into the current fingerprint at a sibling path", async () => {
  const resetRoot = await mkdtemp(path.join(os.tmpdir(), "opencorvus-v1-reset-"))
  const databasePath = path.join(resetRoot, "registry.sqlite3")
  const targetPath = path.join(resetRoot, "registry-reset.sqlite3")
  const dataRoot = path.join(resetRoot, "data")
  const legacy = new Database(databasePath, { create: true, strict: true })
  try {
    legacy.run(V1_DDL)
    legacy.run("INSERT INTO registry_schema VALUES (1, ?, ?)", [LEGACY_SCHEMA_CHECKSUM, new Date().toISOString()])
    legacy.run(`DROP TABLE site_view_month;
DROP TABLE site_view_summary;
CREATE TABLE site_visitor (
  visitor_digest TEXT PRIMARY KEY CHECK (length(visitor_digest) = 64 AND visitor_digest NOT GLOB '*[^0-9a-f]*'),
  first_seen_at INTEGER NOT NULL CHECK (first_seen_at >= 0),
  expires_at INTEGER NOT NULL CHECK (expires_at > first_seen_at)
);
CREATE TABLE site_visitor_summary (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  active_count INTEGER NOT NULL CHECK (active_count BETWEEN 0 AND 150000),
  next_cleanup_at INTEGER NOT NULL CHECK (next_cleanup_at >= 0),
  intake_day TEXT NOT NULL,
  new_tokens_today INTEGER NOT NULL CHECK (new_tokens_today BETWEEN 0 AND 5000),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
);
CREATE INDEX site_visitor_expiry ON site_visitor(expires_at);`)
  } finally {
    legacy.close()
  }
  expect(inspectWebsiteRegistrySchema(databasePath)).toBe("legacy")
  const resetSeed = await singlePackagePublication(frontendSource, resetRoot)
  await Bun.write(path.join(resetRoot, "seed.json"), JSON.stringify(resetSeed))
  const child = Bun.spawn([
    process.execPath,
    "run",
    path.join(webRoot, "script", "website-registry-control.ts"),
    "reset-v1",
    "--database", databasePath,
    "--data", dataRoot,
    "--target", targetPath,
    "--seed", path.join(resetRoot, "seed.json"),
    "--source", resetRoot,
  ], { cwd: webRoot, stdout: "pipe", stderr: "inherit" })
  expect(await child.exited).toBe(0)

  // Activate the main file alone, as the production deployment does, then verify its data.
  const activatedPath = path.join(resetRoot, "activated.sqlite3")
  await rename(targetPath, activatedPath)
  expect(inspectWebsiteRegistrySchema(activatedPath)).toBe("current")
  const reset = await WebsiteRegistry.open(activatedPath, dataRoot)
  try {
    expect(await reset.readiness()).toMatchObject({ status: "ready", schemaVersion: 3 })
    expect(reset.viewSummary()).toMatchObject({ monthViews: 0, totalViews: 0 })
    expect(reset.sqlite.query<{ total: number }, []>("SELECT COALESCE(SUM(response_count), 0) AS total FROM revision_download_counter").get()?.total).toBe(0)
  } finally {
    reset.close()
    Bun.gc(true)
    await Bun.sleep(100)
    await rm(resetRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 60_000)

test("prepareForAtomicSwap leaves one movable file with the write-ahead log folded in", async () => {
  // The activator moves the main file alone; committed data must survive that move.
  const swapRoot = await mkdtemp(path.join(os.tmpdir(), "opencorvus-atomic-swap-"))
  const databasePath = path.join(swapRoot, "registry.sqlite3")
  try {
    const registry = await WebsiteRegistry.provision(databasePath, path.join(swapRoot, "data"))
    registry.sqlite.run("UPDATE site_view_summary SET total_views = ?, updated_at = ? WHERE singleton = 1", [7, 1])
    expect(await exists(`${databasePath}-wal`)).toBe(true)

    await registry.prepareForAtomicSwap()

    // Moving the main file on its own is what the activator does; the write has to come with it.
    const moved = path.join(swapRoot, "moved.sqlite3")
    await rename(databasePath, moved)
    const reopened = await WebsiteRegistry.open(moved, path.join(swapRoot, "data"))
    try {
      expect(reopened.sqlite.query<{ total_views: number }, []>("SELECT total_views FROM site_view_summary WHERE singleton = 1").get()?.total_views).toBe(7)
    } finally {
      reopened.close()
    }
  } finally {
    Bun.gc(true)
    await Bun.sleep(100)
    await rm(swapRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 30_000)

test("a checkpoint that cannot finish is reported, not swallowed", async () => {
  // The other half of the production failure. `exec` threw the pragma's result away, and
  // wal_checkpoint(TRUNCATE) answers `busy = 1` and leaves the log intact when it cannot take the
  // writer lock — so a checkpoint that moved nothing was indistinguishable from one that emptied
  // the WAL, and the swap went ahead on a file that still needed its sidecar. A second live
  // connection reproduces that lock.
  const busyRoot = await mkdtemp(path.join(os.tmpdir(), "opencorvus-busy-checkpoint-"))
  const databasePath = path.join(busyRoot, "registry.sqlite3")
  let reader: WebsiteRegistry | undefined
  let registry: WebsiteRegistry | undefined
  try {
    registry = await WebsiteRegistry.provision(databasePath, path.join(busyRoot, "data"))
    registry.sqlite.run("UPDATE site_view_summary SET total_views = ?, updated_at = ? WHERE singleton = 1", [3, 1])

    reader = await WebsiteRegistry.open(databasePath, path.join(busyRoot, "data"))
    reader.sqlite.run("BEGIN")
    reader.sqlite.query("SELECT total_views FROM site_view_summary WHERE singleton = 1").get()

    expect(await rejected(registry.prepareForAtomicSwap())).toBeInstanceOf(WebsiteRegistryIntegrityError)
  } finally {
    try { reader?.sqlite.run("ROLLBACK") } catch {}
    reader?.close()
    // The refused checkpoint throws before the connection is closed, so the caller still owns it.
    try { registry?.close() } catch {}
    Bun.gc(true)
    await Bun.sleep(100)
    await rm(busyRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 30_000)

test("runtime opens require provisioning and schema inspection verifies actual objects", async () => {
  const databasePath = path.join(root, "provision-test.sqlite3")
  expect(await rejected(WebsiteRegistry.open(databasePath, root))).toBeInstanceOf(WebsiteRegistryMissingError)
  expect(inspectWebsiteRegistrySchema(databasePath)).toBe("absent")
  const db = await WebsiteRegistry.provision(databasePath, root)
  try {
    db.recordView(Date.UTC(2026, 10, 30) / 1000)
    expect(db.recordView(Date.UTC(2026, 11, 1) / 1000)).toEqual({ month: "2026-12", monthViews: 1, totalViews: 2 })
    db.sqlite.run("DELETE FROM registry_state")
    const seed = await singlePackagePublication(frontendSource, path.join(root, "probe"))
    expect(await rejected(importWebsiteRegistryPublication(db, seed, path.join(root, "probe")))).toMatchObject({
      message: "Missing active publication pointer",
    })
    db.sqlite.run("CREATE TABLE unauthorized (value TEXT)")
    expect(() => inspectWebsiteRegistrySchema(databasePath)).toThrow(WebsiteRegistryIntegrityError)
  } finally {
    db.close()
  }
}, 30_000)

test("registry inspection distinguishes an inaccessible target from malformed SQLite", async () => {
  const malformed = path.join(root, "malformed.sqlite3")
  await Bun.write(malformed, "This is a malformed registry database.")
  expect(() => inspectWebsiteRegistrySchema(malformed)).toThrow(WebsiteRegistryIntegrityError)
  expect(await rejected(WebsiteRegistry.open(root, root))).toBeInstanceOf(WebsiteRegistryStorageError)
})
