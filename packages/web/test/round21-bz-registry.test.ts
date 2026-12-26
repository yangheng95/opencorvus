import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { payloadPackageSources } from "../../opencorvus/script/website-boundary/generated/expert-squad-payload.js"
import { ExpertSquadRegistry } from "../../opencorvus/script/website-boundary/src/expert-squad/registry.js"
import { generateExpertSquadDistribution } from "../script/generate-expert-squad-distribution"
import { createWebsiteRegistrySeed } from "../script/generate-public-market"
import { projectPublicSquadRecord } from "../src/content/public-market"
import { projectExpertSquadFacts } from "../src/lib/expert-squad-facts"
import { WebsiteRegistry } from "../src/lib/website-registry"
import { WebsiteRegistryIntegrityError } from "../src/lib/website-registry-contract"
import { importWebsiteRegistryPublication } from "../src/lib/website-registry-import"
import { V2_DDL, sha256 } from "../src/lib/website-registry-schema"
import { validateWebsiteRegistrySeed } from "../src/lib/website-registry-seed-validation"
import { initialSelection, resolveArchitectureSelection } from "../src/lib/architecture-explorer/render"
import { rejected } from "./rejected"

const source = payloadPackageSources.find(item => item.id === "frontend-replica")!
const identity = `${source.namespace}/${source.id}`

async function publication(root: string, embedded: boolean) {
  const distribution = await generateExpertSquadDistribution(
    path.join(root, "expert-squads"), path.join(root, "metadata.ts"), [],
    { sources: [source], embeddedIdentities: new Set(embedded ? [identity] : []) },
  )
  const facts = projectExpertSquadFacts(ExpertSquadRegistry.loadEmbeddedPackageDeclaration(source))
  return createWebsiteRegistrySeed([projectPublicSquadRecord(facts)], distribution)
}

function populateV2(file: string, current: string) {
  const db = new Database(file, { create: true, strict: true })
  try {
    db.run(V2_DDL)
    db.run("INSERT INTO registry_schema VALUES (2, ?, ?)", [sha256(V2_DDL), new Date().toISOString()])
    db.run("ATTACH DATABASE ? AS src", [current])
    db.run(`
      INSERT INTO squad_revision SELECT DISTINCT r.id, r.namespace, r.squad_id, r.version, r.package_digest,
        r.facts_sha256, pr.archive_sha256, pr.archive_path, pr.disposition, r.name, r.label,
        r.canonical_description, r.canonical_selector_summary, r.package_skills, r.package_tools, r.package_mcp,
        r.configuration_fields, r.configuration_required, r.created_at
        FROM src.squad_revision r JOIN src.publication_revision pr ON r.id = pr.revision_id;
      INSERT INTO publication_revision SELECT publication_id, revision_id, ordinal, projection_sha256,
        projected_skills, projected_tools, projected_mcp FROM src.publication_revision;
    `)
    for (const table of [
      "publication", "registry_state", "archive", "squad_revision_pillar", "squad_agent", "squad_workflow",
      "squad_workflow_node", "squad_workflow_dependency", "publication_locale", "publication_agent_locale",
      "publication_workflow_locale", "publication_workflow_node_locale", "revision_download_counter",
      "site_view_month", "site_view_summary",
    ]) db.run(`INSERT INTO ${table} SELECT * FROM src.${table}`)
  } finally {
    db.close()
  }
}

test("v3 preserves historical memberships and downloads across bundled to embedded redistribution", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "registry-v3-"))
  try {
    const data = path.join(root, "data")
    const file = path.join(root, "registry.sqlite3")
    const initial = path.join(root, "initial.sqlite3")
    const bundledRoot = path.join(root, "bundled")
    const bundled = await publication(bundledRoot, false)
    const { namespace, id, version, digest } = bundled.packages[0]!.identity
    const db = await WebsiteRegistry.provision(initial, data)
    try {
      await importWebsiteRegistryPublication(db, bundled, bundledRoot)
      await db.archiveResponse(db.archive(namespace, id, version, digest)!)
      const translated = structuredClone(bundled)
      translated.packages[0]!.locales[1]!.description = "更新说明"
      await importWebsiteRegistryPublication(db, translated, bundledRoot)
      db.recordView()
    } finally {
      db.close()
    }
    populateV2(file, initial)
    const upgraded = await WebsiteRegistry.open(file, data)
    try {
      expect(await upgraded.readiness()).toMatchObject({ schemaVersion: 3, publication: { id: 2 } })
      expect(upgraded.viewSummary().totalViews).toBe(1)
      const embeddedRoot = path.join(root, "embedded")
      const embedded = await publication(embeddedRoot, true)
      expect(await importWebsiteRegistryPublication(upgraded, embedded, embeddedRoot)).toBe(3)
      expect(await upgraded.readiness()).toMatchObject({ publication: { id: 3, embeddedAlreadyAvailable: 1 } })
      expect(upgraded.sqlite.query("SELECT publication_id, revision_id, disposition FROM publication_revision ORDER BY publication_id").all())
        .toEqual([1, 2, 3].map(publication_id => ({
          publication_id, revision_id: 1,
          disposition: publication_id === 3 ? "embedded_already_available" : "bundled_market_importable",
        })))
      const descriptor = upgraded.archive(namespace, id, version, digest)!
      expect(descriptor).toMatchObject({ revisionID: 1, sha256: embedded.packages[0]!.archive.sha256 })
      await upgraded.archiveResponse(descriptor)
      expect(upgraded.sqlite.query("SELECT revision_id, response_count FROM revision_download_counter").all())
        .toEqual([{ revision_id: 1, response_count: 2 }])
      expect(await importWebsiteRegistryPublication(upgraded, bundled, bundledRoot)).toBe(1)
      expect(await upgraded.readiness()).toMatchObject({ publication: { id: 1, bundledMarketImportable: 1 } })
    } finally {
      upgraded.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 60_000)

test("physical ZIP entries that collide after canonicalization fail before declaration loading", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "registry-zip-"))
  try {
    const seed = await publication(root, false)
    const entry = seed.packages[0]!
    const zip = new ZipWriter(new Uint8ArrayWriter())
    for (const name of ["README.md", "Readme.md"]) {
      await zip.add(`${identity}/${name}`, new Uint8ArrayReader(new Uint8Array([1])))
    }
    const bytes = await zip.close()
    const archive = entry.archive
    archive.path = archive.path.replace(archive.sha256, sha256(bytes))
    archive.sha256 = sha256(bytes)
    archive.bytes = bytes.length
    archive.files = 2
    await Bun.write(path.join(root, archive.path), bytes)
    const catalog = await Bun.file(path.join(root, seed.catalog.path)).json()
    catalog.packages[0].archive = archive
    const rebound = Buffer.from(JSON.stringify(catalog))
    seed.catalog = { sha256: sha256(rebound), bytes: rebound.length, path: `/expert-squads/catalogs/${sha256(rebound)}.json` }
    await Bun.write(path.join(root, seed.catalog.path), rebound)
    const error = await rejected(validateWebsiteRegistrySeed(seed, root))
    expect(error).toBeInstanceOf(WebsiteRegistryIntegrityError)
    expect(error).toMatchObject({ message: expect.stringContaining("Duplicate Expert Squad archive entry") })
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30_000)

test("explicit view navigation reconciles search, selected domain and component", () => {
  const match = resolveArchitectureSelection("en", { ...initialSelection, search: " Dispatch_Agents " })
  expect(match.domains.map(domain => domain.id)).toEqual(["orchestrator-host"])
  expect(match.state.domain).toBe("orchestrator-host")
  const component = match.selected!.components[0]!
  const picked = resolveArchitectureSelection("en", { ...match.state, search: "", component: component.id })
  expect(picked.component?.id).toBe(component.id)
  const overlay = resolveArchitectureSelection("en", { ...match.state, component: component.id }, "overlay")
  expect(overlay.state).toEqual({ view: "overlay", search: "", domain: overlay.view.sequence[0]!, component: "" })
  expect(overlay.domains.find(domain => domain.id === overlay.state.domain)).toEqual(overlay.selected)
  const empty = resolveArchitectureSelection("zh", { ...overlay.state, search: "no-domain-123" })
  expect(empty.state).toMatchObject({ domain: "", component: "" })
  expect(empty.domains).toEqual([])
})
