import { afterEach, describe, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { isWellFormedUnicode } from "@opencorvus-ai/util/text-decoding"
import { writeBrowserEvidenceManifest } from "@/browser-preview/evidence-runner.manifest"
import { requireBrowserPreviewPreparationRoot, requireRegionJobRoot } from "@/browser-preview/evidence-runner.identity"
import { normalizeRuntimePathRefs, toBrowserPreviewRuntimeRelativePath } from "@/browser-preview/persist.paths"
import { persistBrowserPreviewTarget } from "@/browser-preview/persist.targets"
import { persistBrowserPreviewEvidence } from "@/browser-preview/persist.commit"
import { latestBrowserPreviewEvidenceIDs } from "@/browser-preview/persist.read"
import { extractBrowserPreviewUrlsFromText } from "@/browser-preview/extract"
import {
  deriveBrowserPreviewUrlsFromDevServerCommand,
  isFrontendDevServerCommandTokens,
} from "@/browser-preview/dev-server-command"
import { BrowserUseError, resolveBrowserConnection } from "@/browser-use/protocol"
import { diagnostics as browserWorkerDiagnostics } from "@/browser-use/worker-entry.telemetry"
import { ComputerUseError, MAX_COMPUTER_ACTIONS_PER_BATCH, nativeComputerParams } from "@/computer-use/protocol"
import { COMPUTER_PROTOCOL, COMPUTER_PROVIDER_ID } from "@/provider/computer-tool"
import { compileArchivedWebpageHtml, writeCompiledWebpageEvidence } from "@/browser/webpage/compiled-html"
import { materializeInlineExtractedPageAssets } from "@/browser/webpage/extract-assets"
import { ExtractedPageSchema } from "@/browser/webpage/extracted-page"
import {
  canonicalSortedMediaTypes,
  deriveEngineArtifactCatalogMetadata,
  engineArtifactCatalogMetadataSHA256,
} from "@/engine/artifact-catalog-metadata"
import { engineArtifactCatalogLabelIndex } from "@/engine/artifact-catalog-constants"
import { insertEngineArtifact, patchEngineArtifact } from "@/engine/artifact"
import { sameCrossTaskArtifactImportSet } from "@/engine/cross-task-artifact-import"
import { boundedCatalogText } from "@/artifact-catalog/snapshot-candidates"
import { artifactCatalogAuthority, searchTaskArtifacts } from "@/artifact-catalog/search"
import { readTaskArtifact, readTaskArtifactBytes } from "@/artifact-catalog/read"
import { ArtifactReadNotFoundError, ArtifactReadRangeError } from "@/artifact-catalog/model"
import { UTF8ChunkBudgetError } from "@/artifact-catalog/text-window"
import { InteractiveArtifactFilePreview, InteractiveArtifactMap } from "@/interactive-artifact/schema-base"
import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { AttachmentStore } from "@/storage/attachment-store"
import { workArtifactFilename } from "@/work-artifact/filename"
import { OfficeSourceInput } from "@/work-artifact/office-source"
import { officeCategoryFromMimeOrFilename, officeDeliverySource } from "@/work-artifact/office-delivery"
import { integrityCheckGraphIssues } from "@/integrity/review-validation"
import type { IntegrityReview } from "@/integrity/team-schema"
import { WorkloadBriefSchema } from "@/engine/goal-workload-types"
import { acknowledgeMailboxItem, listMailbox, recordMailboxMessage } from "@/engine/mailbox"
import { ProtocolStore } from "@/protocol/store"
import { Event } from "@/engine/model"
import { detectOwnedPathOverlaps } from "@/engine/dispatch-collection-contract"
import { Memory } from "@/memory"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Database, eq } from "@/storage/db"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { SCHEMA_DDL } from "@/storage/ddl"
import { DATABASE_APPLICATION_ID, migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { EngineArtifactTable, EngineArtifactVersionTable } from "@/engine/engine.sql"
import { MessageTable } from "@/session/session.sql"
import type { Message } from "@/session/message"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "research-studio",
  version: "2026.08.13.1",
  packageDigest: "f".repeat(64),
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
}, 30_000)

const nodeToolFiles: ToolFiles = Object.freeze({
  access: fs.access,
  copyFile: fs.copyFile,
  cp: fs.cp,
  lstat: fs.lstat,
  mkdir: fs.mkdir,
  mkdtemp: fs.mkdtemp,
  readFile: fs.readFile,
  readdir: fs.readdir,
  realpath: fs.realpath,
  rename: fs.rename,
  rm: fs.rm,
  stat: fs.stat,
  writeFile: fs.writeFile,
})

async function withMemoryProject<T>(fn: (ctx: { directory: string }) => Promise<T>): Promise<T> {
  await using project = await memoryProject()
  return await Instance.provide({
    directory: project.path,
    fn: () => fn({ directory: project.path }),
  })
}

async function seedEstablishedTask(title: string) {
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title })
  persistEstablishedTask({
    taskID,
    rootSession: root,
    now,
    title,
    request: title,
    productPillar: "work",
    source: "test",
    priority: "normal",
    metadata: {},
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  return { taskID, sessionID: root.id, projectID: Instance.project.id, directory: Instance.directory }
}

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg=="
const GIF_1X1_BASE64 = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="

describe("Round 13 Slice AS browser/browser-use/browser-preview/computer-use remediation (AS-01..AS-17)", () => {
  test("AS-01 & AS-02: label-only and unrelated-viewport updates retain desktop evidence, and manifest stores inline diagnostics without diagnostics.json", async () => {
    await withMemoryProject(async ({ directory }) => {
      const { taskID } = await seedEstablishedTask("AS-01 preview evidence")
      const url = "http://127.0.0.1:49872/app"
      const initialTarget = await persistBrowserPreviewTarget({
        taskID,
        url,
        viewports: [{ id: "desktop", labelKey: "Desktop", width: 1280, height: 720 }],
      })

      const jobID = Identifier.ascending("artifact")
      const jobRoot = ProjectRuntimePaths.browserPreviewJobRoot(directory, taskID, jobID)
      const failedCapture = {
        captured: false as const,
        passed: false as const,
        url,
        requested_viewport: { width: 1280, height: 720 },
        viewport: { width: 1280, height: 720, capped: false },
        capture_error: { kind: "capture_failed" as const, message: "HTTP 404" },
        summary: "HTTP 404",
      }
      const manifest = await writeBrowserEvidenceManifest({
        outDir: jobRoot,
        jobID,
        taskID,
        targetID: initialTarget.id,
        url,
        viewportIDs: ["desktop"],
        artifactPaths: [],
        captures: { desktop: failedCapture },
        diagnostics: ["HTTP 404"],
      })

      // AS-02: only manifest.json is written; inline diagnostics carry the durable facts.
      expect(Object.keys(manifest.operations[0]!).sort()).toEqual(["artifactPaths", "kind", "status", "viewportIDs"])
      const manifestJson = JSON.parse(await fs.readFile(manifest.manifestPath, "utf8"))
      expect(manifestJson.diagnostics).toEqual(["HTTP 404"])
      expect(await fs.readdir(jobRoot)).toEqual(["manifest.json"])

      const evidenceID = await persistBrowserPreviewEvidence({
        projectRoot: directory,
        taskID,
        targetID: initialTarget.id,
        targetLocator: initialTarget.locator,
        viewportID: "desktop",
        operationKind: "preview-capture",
        status: "failed",
        summary: "HTTP 404",
        diagnostics: ["HTTP 404"],
        manifestPath: manifest.manifestPath,
        capture: failedCapture,
        now: Date.now(),
      })

      // AS-01: label-only edit preserves matching desktop evidence.
      const renamedTarget = await persistBrowserPreviewTarget({
        taskID,
        url,
        viewports: [{ id: "desktop", labelKey: "桌面端", width: 1280, height: 720 }],
      })
      const afterLabel = await latestBrowserPreviewEvidenceIDs({
        projectRoot: directory,
        taskID,
        targetID: renamedTarget.id,
        targetLocator: renamedTarget.locator,
        viewports: renamedTarget.viewports,
      })
      expect(afterLabel).toEqual({ desktop: evidenceID })

      // AS-01: adding an unrelated viewport preserves matching desktop evidence.
      const expandedTarget = await persistBrowserPreviewTarget({
        taskID,
        url,
        viewports: [
          { id: "desktop", labelKey: "桌面端", width: 1280, height: 720 },
          { id: "mobile", labelKey: "Mobile", width: 390, height: 844 },
        ],
      })
      const afterAdd = await latestBrowserPreviewEvidenceIDs({
        projectRoot: directory,
        taskID,
        targetID: expandedTarget.id,
        targetLocator: expandedTarget.locator,
        viewports: expandedTarget.viewports,
      })
      expect(afterAdd).toEqual({ desktop: evidenceID })

      // Dimension change on desktop invalidates desktop evidence.
      const resizedTarget = await persistBrowserPreviewTarget({
        taskID,
        url,
        viewports: [{ id: "desktop", labelKey: "桌面端", width: 1440, height: 900 }],
      })
      const afterResize = await latestBrowserPreviewEvidenceIDs({
        projectRoot: directory,
        taskID,
        targetID: resizedTarget.id,
        targetLocator: resizedTarget.locator,
        viewports: resizedTarget.viewports,
      })
      expect(afterResize).toEqual({})
    })
  }, 60_000)

  test("AS-03: Windows path-casing variations resolve identically in preview path normalization and job validation", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "r13-as03-ws-"))
    try {
      const taskID = Identifier.ascending("task")
      const jobID = Identifier.ascending("artifact")
      const jobRoot = ProjectRuntimePaths.browserPreviewJobRoot(dir, taskID, jobID)
      const sampleFile = path.join(jobRoot, "样本.json")
      await fs.mkdir(jobRoot, { recursive: true })
      await fs.writeFile(sampleFile, '{"ok":true}', "utf8")

      const alternateDir = process.platform === "win32" ? dir.toUpperCase() : dir
      const alternateSample = path.join(ProjectRuntimePaths.browserPreviewJobRoot(alternateDir, taskID, jobID), "样本.json")
      const expectedRelative = `.opencorvus/.r/tasks/${taskID}/browser-preview/${jobID}/样本.json`

      expect(toBrowserPreviewRuntimeRelativePath(dir, taskID, alternateSample)).toBe(expectedRelative)
      expect(normalizeRuntimePathRefs(dir, { path: alternateSample })).toEqual({ path: expectedRelative })
      expect(
        requireRegionJobRoot({
          projectRoot: dir,
          taskID,
          jobID,
          outDir: ProjectRuntimePaths.browserPreviewJobRoot(alternateDir, taskID, jobID),
        }),
      ).toBe(jobRoot)

      const prepDir = path.join(ProjectRuntimePaths.taskRoot(alternateDir, taskID), ".browser-preview-verification-preparing-1")
      expect(
        requireBrowserPreviewPreparationRoot({
          projectRoot: dir,
          taskID,
          outDir: prepDir,
          prefix: ".browser-preview-verification-preparing-",
        }),
      ).toBe(path.resolve(prepDir))
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("AS-04, AS-05, AS-06: preview URL discovery preserves balanced parens, distinguishes -H from -h, and preserves IPv6 family", () => {
    // AS-04
    expect(extractBrowserPreviewUrlsFromText("Local: http://127.0.0.1:49872/docs/Intro_(New)")).toEqual([
      "http://127.0.0.1:49872/docs/Intro_(New)",
    ])
    expect(extractBrowserPreviewUrlsFromText("(http://127.0.0.1:49872/docs/Intro_(New)).")).toEqual([
      "http://127.0.0.1:49872/docs/Intro_(New)",
    ])

    // AS-05
    expect(isFrontendDevServerCommandTokens(["next", "dev", "-H", "::1", "-p", "63011"])).toBe(true)
    expect(isFrontendDevServerCommandTokens(["next", "dev", "-h", "-p", "63011"])).toBe(false)
    expect(deriveBrowserPreviewUrlsFromDevServerCommand("next dev -H ::1 -p 63011")).toEqual([
      "http://[::1]:63011/",
    ])
    expect(deriveBrowserPreviewUrlsFromDevServerCommand("next dev -H=::1 -p 63011")).toEqual([
      "http://[::1]:63011/",
    ])

    // AS-06
    expect(deriveBrowserPreviewUrlsFromDevServerCommand("vite --host :: --port 63011")).toEqual([
      "http://[::1]:63011/",
    ])
    expect(deriveBrowserPreviewUrlsFromDevServerCommand("vite --host [::] --port 63011")).toEqual([
      "http://[::1]:63011/",
    ])
    expect(deriveBrowserPreviewUrlsFromDevServerCommand("vite --host 0.0.0.0 --port 63011")).toEqual([
      "http://127.0.0.1:63011/",
    ])
  })

  test("AS-07 & AS-08: missing cdp_endpoint yields BROWSER_ATTACH_FAILED and overflowing diagonal scrolls yield COMPUTER_UNSUPPORTED_ACTION", () => {
    // AS-07
    let browserErr: unknown
    try {
      resolveBrowserConnection({ mode: "cdp_endpoint", cdp_endpoint: null })
    } catch (error) {
      browserErr = error
    }
    expect(browserErr).toBeInstanceOf(BrowserUseError)
    expect((browserErr as BrowserUseError).code).toBe("BROWSER_ATTACH_FAILED")
    expect((browserErr as BrowserUseError).details).toMatchObject({ mode: "cdp_endpoint", field: "cdp_endpoint" })

    // AS-08
    const target = {
      scope: "desktop" as const,
      desktopSessionId: "dsk_1",
      controlId: "ctrl_1",
      observationId: "obs_1",
    }
    const actions = Array.from({ length: 16 }, () => ({
      type: "scroll" as const,
      x: 100,
      y: 100,
      scrollX: 40,
      scrollY: 40,
    }))
    let computerErr: unknown
    try {
      nativeComputerParams({
        protocol: COMPUTER_PROTOCOL,
        providerToolId: COMPUTER_PROVIDER_ID,
        callId: "call_1",
        itemId: "item_1",
        target,
        actions,
        status: "completed",
        pendingSafetyChecks: [],
      })
    } catch (error) {
      computerErr = error
    }
    expect(computerErr).toBeInstanceOf(ComputerUseError)
    expect((computerErr as ComputerUseError).code).toBe("COMPUTER_UNSUPPORTED_ACTION")
    expect((computerErr as ComputerUseError).details).toEqual({
      incomingCount: 16,
      expandedCount: 32,
      limit: MAX_COMPUTER_ACTIONS_PER_BATCH,
      firstOverflowIndex: 15,
    })
  })

  test("AS-09..10 & AS-12..17: archive atomicity, colon attributes, SVG templates, asset inventory, structured scripts, and UTF-16 excerpts", async () => {
    // AS-10: colon-bearing HTML & foreign SVG attributes compile cleanly
    const colonDoc = compileArchivedWebpageHtml({
      html: `<html xmlns:og="https://ogp.me/ns#"><body><button v-bind:title="tip">Read</button><svg><use xlink:href="#mark"/></svg></body></html>`,
    })
    const htmlElem = colonDoc.pageIr.root.children?.[0]
    expect(htmlElem?.attrs?.[0]).toMatchObject({ name: "xmlns:og", value: "https://ogp.me/ns#" })

    // AS-12: foreign SVG <template> compiles cleanly
    const svgTemplate = compileArchivedWebpageHtml({
      html: `<html><body><svg><template><text>Legend</text></template></svg></body></html>`,
    })
    expect(svgTemplate.pageIr.stats.elements).toBeGreaterThan(0)

    // AS-13: omitted-MIME and uppercase DATA: URIs produce consistent data-uri assets
    const bareData = compileArchivedWebpageHtml({ html: `<html><body><a href="data:,Hello">a</a></body></html>` })
    const upperData = compileArchivedWebpageHtml({
      html: `<html><body><a href="DATA:text/plain,Hello">a</a></body></html>`,
    })
    const lowerData = compileArchivedWebpageHtml({
      html: `<html><body><a href="data:text/plain,Hello">a</a></body></html>`,
    })
    expect(bareData.assetGraph.assets.map((a) => [a.kind, a.mime])).toEqual([["data-uri", "text/plain"]])
    expect(upperData.assetGraph.assets.map((a) => [a.kind, a.mime])).toEqual([["data-uri", "text/plain"]])
    expect(lowerData.assetGraph.assets.map((a) => [a.kind, a.mime])).toEqual([["data-uri", "text/plain"]])

    // AS-16: structured-data scripts keep declared JSON MIME and .json extension
    const ldJson = compileArchivedWebpageHtml({
      html: `<html><head><script type="application/ld+json">{"name":"Demo"}</script></head></html>`,
    })
    expect(ldJson.assetGraph.assets[0]).toMatchObject({
      kind: "script",
      mime: "application/ld+json",
      path: "assets/scripts/asset_000000.json",
    })

    // AS-17: archive previews and browser-use telemetry stay well-formed across astral boundary
    const longUnicode = `${"a".repeat(159)}🌎${"汉".repeat(180)}`
    const unicodeDoc = compileArchivedWebpageHtml({
      html: `<html><body><p>${longUnicode}</p></body></html>`,
      longValueThresholdBytes: 100,
    })
    const pText = unicodeDoc.pageIr.root.children?.[0]?.children?.[1]?.children?.[0]?.children?.[0]?.text ?? ""
    expect(isWellFormedUnicode(pText)).toBe(true)
    expect(isWellFormedUnicode(unicodeDoc.assetGraph.assets[0]!.preview)).toBe(true)

    const diag = browserWorkerDiagnostics({
      consoleEntries: [{ id: "c1", timestamp: 1, level: "error", text: `${"a".repeat(499)}🌎汉` }],
      pageErrors: [{ id: "p1", timestamp: 1, message: `${"b".repeat(499)}🌎汉`, stack: `${"s".repeat(799)}🌎汉` }],
      networkEntries: [],
    })
    expect(isWellFormedUnicode(diag.consoleErrors[0]!.text)).toBe(true)
    expect(isWellFormedUnicode(diag.pageErrors[0]!.message)).toBe(true)
    expect(isWellFormedUnicode(diag.pageErrors[0]!.stack!)).toBe(true)

    // AS-09: publish the complete archive, then exercise rollback on a second sidecar write failure.
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "r13-as09-"))
    try {
      const archiveDir = path.join(tmpDir, "archive")
      const compiled = compileArchivedWebpageHtml({
        html: `<html><head><style>body{color:red}</style><script>console.log(1)</script></head></html>`,
      })
      const completeDir = path.join(tmpDir, "complete")
      await writeCompiledWebpageEvidence(completeDir, compiled, nodeToolFiles)
      expect(await Bun.file(path.join(completeDir, "page.ir.json")).json()).toEqual(compiled.pageIr)
      expect(await Bun.file(path.join(completeDir, "assets", "manifest.json")).json()).toEqual(compiled.assetGraph)
      expect(compiled.assetGraph.assets).toHaveLength(2)
      for (const asset of compiled.assetGraph.assets) {
        expect(await Bun.file(path.join(completeDir, asset.path)).text()).toBe(compiled.assetContents[asset.id])
      }

      // Rollback owns the files it wrote. Both parent directories predate the failed publication.
      await fs.mkdir(path.dirname(path.join(archiveDir, compiled.assetGraph.assets[0]!.path)), { recursive: true })
      const failingAssetPath = path.join(archiveDir, compiled.assetGraph.assets[1]!.path)
      await fs.mkdir(failingAssetPath, { recursive: true })
      const blocker = path.join(failingAssetPath, "original.txt")
      await fs.writeFile(blocker, "pre-existing content")
      const inventory = async () => (await fs.readdir(archiveDir, { recursive: true })).sort()
      const before = await inventory()
      const writes: string[] = []
      await expect(
        writeCompiledWebpageEvidence(archiveDir, compiled, {
          ...nodeToolFiles,
          writeFile(file, data, options) {
            writes.push(String(file))
            return fs.writeFile(file, data, options)
          },
        }),
      ).rejects.toMatchObject({ code: "EISDIR" })
      expect(writes).toEqual(compiled.assetGraph.assets.map(asset => path.join(archiveDir, asset.path)))
      expect(await inventory()).toEqual(before)
      expect(await fs.readFile(blocker, "utf8")).toBe("pre-existing content")

      // AS-14 & AS-15: uppercase MIME gets .png extension, inline keys stay out of persisted imageMap, and all layered backgrounds materialize
      const extractDir = path.join(tmpDir, "extract-样本")
      const pageInput = ExtractedPageSchema.parse({
        url: "https://example.com/",
        title: "Demo",
        viewport: { width: 1280, height: 720 },
        screenshotUrl: "screenshots/full.png",
        tokens: { colors: {}, fonts: [], customProperties: {} },
        assets: {
          images: [
            { src: `data:image/PNG;base64,${PNG_1X1_BASE64}`, alt: "upper1" },
            { src: `data:IMAGE/PNG;base64,${PNG_1X1_BASE64}`, alt: "upper2" },
          ],
          icons: [],
          imageMap: {},
        },
        stats: { totalElements: 1, extractedElements: 1, imageCount: 2, extractionTimeMs: 1 },
        tree: [
          {
            selector: "div.hero",
            tag: "div",
            bounds: { x: 0, y: 0, w: 100, h: 100 },
            styles: {
              backgroundImage: `url("data:image/PNG;base64,${PNG_1X1_BASE64}"), url("data:image/GIF;base64,${GIF_1X1_BASE64}")`,
            },
          },
        ],
      })
      const materialized = await materializeInlineExtractedPageAssets(pageInput, extractDir, nodeToolFiles, {
        taskID: "tsk_test",
        cwd: extractDir,
      })
      expect(materialized.assets.images.map((i) => i.src)).toEqual([
        "images/inline/inline-0.png",
        "images/inline/inline-1.png",
      ])
      expect(Object.keys(materialized.assets.imageMap ?? {})).toEqual([])
      expect((await fs.readdir(path.join(extractDir, "images", "background"))).sort()).toEqual([
        "background-0.png",
        "background-1.gif",
      ])
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("Round 13 Slice AT artifact plane, integrity, workload, and OCV2 v32 remediation (AT-01..AT-13)", () => {
  test("AT-01 & AT-05: punctuation-bearing media types sort canonically in code-unit order, catalog succeeds, and OCV2 v32 migrates pre-v32 rows losslessly", async () => {
    expect(canonicalSortedMediaTypes(["application/vnd.at-test+json", "application/vnd.at+json"])).toEqual([
      "application/vnd.at+json",
      "application/vnd.at-test+json",
    ])
    expect(boundedCatalogText(`${"L".repeat(511)}🐦 end`, 512)).toEqual({
      value: "L".repeat(511),
      truncated: true,
    })

    // Verify OCV2 v31 -> v32 data-preserving upgrade on real SQLite database
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "r13-v32-"))
    const dbPath = path.join(tmpDir, "ocv2.db")
    try {
      const sqlite = new SQLite(dbPath, { create: true })
      const pre32 = DATABASE_MIGRATIONS.filter((step) => step.version <= 31)
      migrateSchema({
        sqlite,
        databasePath: dbPath,
        migrations: pre32,
        applicationId: DATABASE_APPLICATION_ID,
        currentDDL: SCHEMA_DDL,
        skipRegistryReplay: true,
        validate: () => {},
      })
      expect(schemaVersion(sqlite)).toBe(31)

      // Seed a project, task, revision, and pre-v32 engine_artifact whose catalog_resource_media_types used locale order
      const now = Date.now()
      const projectID = Identifier.ascending("project")
      const taskID = Identifier.ascending("task")
      const artifactID = Identifier.ascending("artifact")
      sqlite
        .prepare(
          "INSERT INTO project (id, generation, worktree, sandboxes, time_created, time_updated) VALUES (?, ?, ?, '[]', ?, ?)",
        )
        .run(projectID, randomUUID(), tmpDir, now, now)
      sqlite
        .prepare(
          "INSERT INTO engine_task (id, project_id, source, product_pillar, title, request, time_created) VALUES (?, ?, 'api', 'work', 't', 'r', ?)",
        )
        .run(taskID, projectID, now)
      sqlite.prepare("INSERT INTO engine_artifact_catalog_revision (revision) VALUES (1)").run()
      const payload = JSON.stringify({
        schema_version: 1,
        artifact_type: "test/mixed",
        producer: { owner_kind: "core", component_id: "test", operation_id: "op" },
        payload: { ok: true },
        resources: [],
        source_artifact_locators: [],
      })
      const payloadBytes = Buffer.from(payload, "utf8")
      const payloadSha = createHash("sha256").update(payloadBytes).digest("hex")
      const derived = deriveEngineArtifactCatalogMetadata({ kind: "expert_output", payloadText: payload })
      const localeMediaTypes = ["application/vnd.at-test+json", "application/vnd.at+json"]
      const preDigest = engineArtifactCatalogMetadataSHA256({
        artifact_id: artifactID,
        task_id: taskID,
        kind: "expert_output",
        label_index: engineArtifactCatalogLabelIndex("Mixed"),
        time_created: now,
        time_updated: now,
        payload_sha256: payloadSha,
        payload_bytes: payloadBytes.byteLength,
        payload_block_index_sha256: derived.payload_block_index_sha256,
        catalog_artifact_type: "test/mixed",
        catalog_schema_diagnostic: null,
        catalog_producer: { owner_kind: "core", component_id: "test", operation_id: "op" },
        catalog_import_source_task_id: null,
        catalog_resource_count: 2,
        catalog_resource_media_types: localeMediaTypes,
        catalog_search_text: "test/mixed",
        catalog_search_text_truncated: false,
      })

      const insertTriggerSql = sqlite
        .query<{ sql: string }, []>(
          "SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='engine_artifact_catalog_metadata_insert'",
        )
        .get()!.sql
      sqlite.exec("DROP TRIGGER engine_artifact_catalog_metadata_insert")
      sqlite
        .prepare(
          `INSERT INTO engine_artifact (
            id, task_id, kind, label, payload, payload_sha256, payload_bytes,
            payload_block_sha256s, payload_block_index_sha256, catalog_artifact_type,
            catalog_schema_diagnostic, catalog_producer, catalog_import_source_task_id,
            catalog_resource_count, catalog_resource_media_types, catalog_search_text,
            catalog_search_text_truncated, catalog_metadata_sha256, catalog_revision,
            time_created, time_updated
          ) VALUES (?, ?, 'expert_output', 'Mixed', ?, ?, ?, ?, ?, 'test/mixed', NULL, ?, NULL, 2, ?, 'test/mixed', 0, ?, 1, ?, ?)`,
        )
        .run(
          artifactID,
          taskID,
          payload,
          payloadSha,
          payloadBytes.byteLength,
          JSON.stringify(derived.payload_block_sha256s),
          derived.payload_block_index_sha256,
          JSON.stringify({ owner_kind: "core", component_id: "test", operation_id: "op" }),
          JSON.stringify(localeMediaTypes),
          preDigest,
          now,
          now,
        )
      sqlite.exec(insertTriggerSql)

      const receipt = migrateSchema({
        sqlite,
        databasePath: dbPath,
        migrations: DATABASE_MIGRATIONS,
        applicationId: DATABASE_APPLICATION_ID,
        currentDDL: SCHEMA_DDL,
        skipRegistryReplay: true,
        validate: () => {},
      })
      expect(receipt).toMatchObject({ from: 31, to: 32, action: "migrated" })
      expect(schemaVersion(sqlite)).toBe(32)

      const migrated = sqlite
        .query<{ catalog_resource_media_types: string; catalog_metadata_sha256: string }, [string]>(
          "SELECT catalog_resource_media_types, catalog_metadata_sha256 FROM engine_artifact WHERE id = ?",
        )
        .get(artifactID)!
      const expectedCanonical = ["application/vnd.at+json", "application/vnd.at-test+json"]
      expect(JSON.parse(migrated.catalog_resource_media_types)).toEqual(expectedCanonical)
      expect(migrated.catalog_metadata_sha256).toBe(
        engineArtifactCatalogMetadataSHA256({
          artifact_id: artifactID,
          task_id: taskID,
          kind: "expert_output",
          label_index: engineArtifactCatalogLabelIndex("Mixed"),
          time_created: now,
          time_updated: now,
          payload_sha256: payloadSha,
          payload_bytes: payloadBytes.byteLength,
          payload_block_index_sha256: derived.payload_block_index_sha256,
          catalog_artifact_type: "test/mixed",
          catalog_schema_diagnostic: null,
          catalog_producer: { owner_kind: "core", component_id: "test", operation_id: "op" },
          catalog_import_source_task_id: null,
          catalog_resource_count: 2,
          catalog_resource_media_types: expectedCanonical,
          catalog_search_text: "test/mixed",
          catalog_search_text_truncated: false,
        }),
      )
      sqlite.close()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => undefined)
    }
  })

  test("AT-02: cross-task import set equality is invariant to input order for Unicode variation-selector filenames", () => {
    const snapshot = {
      schema_version: 2 as const,
      project_id: "prj_00000000000000000001",
      task_id: "tsk_00000000000000000001",
      snapshot_id: "11111111-1111-4111-8111-111111111111",
      manifest_sha256: "a".repeat(64),
    }
    const sunPlain = {
      source_task_id: snapshot.task_id,
      locator: {
        source: "task_artifact_resource" as const,
        ref: { snapshot, tree: "deliverables", path: "☀.txt", media_type: "text/plain", bytes: 1, sha256: "b".repeat(64) },
      },
    }
    const sunEmoji = {
      source_task_id: snapshot.task_id,
      locator: {
        source: "task_artifact_resource" as const,
        ref: { snapshot, tree: "deliverables", path: "☀️.txt", media_type: "text/plain", bytes: 1, sha256: "c".repeat(64) },
      },
    }
    expect(sameCrossTaskArtifactImportSet([sunPlain, sunEmoji], [sunPlain, sunEmoji])).toBe(true)
    expect(sameCrossTaskArtifactImportSet([sunPlain, sunEmoji], [sunEmoji, sunPlain])).toBe(true)
  })

  test("AT-03 & AT-04: byte-window reads handle mid-UTF8 & 1-byte windows cleanly, model text raises typed ArtifactReadRangeError, and absent snapshots raise ArtifactReadNotFoundError", async () => {
    await withMemoryProject(async () => {
      const { taskID, projectID } = await seedEstablishedTask("AT-03 AT-04 artifact reads")
      const artID = Identifier.ascending("artifact")
      const row = Database.immediateTransaction((db) => {
        insertEngineArtifact(db, {
          id: artID,
          taskID,
          kind: "log",
          label: "UTF8 payload",
          payload: { text: "中🐦" },
          timeCreated: Date.now(),
        })
        return db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, artID)).get()!
      })
      const locator = {
        source: "engine_artifact" as const,
        artifact_id: row.id,
        catalog_revision: row.catalog_revision,
        expected_sha256: row.payload_sha256,
      }
      const authority = artifactCatalogAuthority(taskID)
      const fullPayloadBytes = Buffer.from(JSON.stringify(row.payload), "utf8")
      const zhongOffset = fullPayloadBytes.indexOf(Buffer.from("中", "utf8"))

      // AT-03: raw byte window succeeds with max_bytes=1 and mid-codepoint offset
      const oneByte = await readTaskArtifactBytes({
        authority,
        read: { locator, byte_offset: zhongOffset, max_bytes: 1 },
      })
      expect(oneByte.byteEnd - oneByte.byteStart).toBe(1)
      expect(oneByte.bytes[0]).toBe(fullPayloadBytes[zhongOffset])

      const midByte = await readTaskArtifactBytes({
        authority,
        read: { locator, byte_offset: zhongOffset + 1, max_bytes: 2 },
      })
      expect(Buffer.concat([Buffer.from(oneByte.bytes), Buffer.from(midByte.bytes)]).toString("utf8")).toBe("中")

      // AT-03: model text read throws typed ArtifactReadRangeError (including UTF8ChunkBudgetError subclass)
      await expect(
        readTaskArtifact({ authority, read: { locator, delivery: "inline", byte_offset: zhongOffset, max_bytes: 1 } }),
      ).rejects.toBeInstanceOf(UTF8ChunkBudgetError)
      await expect(
        readTaskArtifact({ authority, read: { locator, delivery: "inline", byte_offset: zhongOffset, max_bytes: 1 } }),
      ).rejects.toBeInstanceOf(ArtifactReadRangeError)
      await expect(
        readTaskArtifact({ authority, read: { locator, delivery: "inline", byte_offset: zhongOffset + 1, max_bytes: 3 } }),
      ).rejects.toBeInstanceOf(ArtifactReadRangeError)

      // AT-04: absent snapshot and absent resource raise ArtifactReadNotFoundError (HTTP 404 contract)
      const absentSnapshot = {
        schema_version: 2 as const,
        project_id: projectID,
        task_id: taskID,
        snapshot_id: "22222222-2222-4222-8222-222222222222",
        manifest_sha256: "d".repeat(64),
      }
      await expect(
        readTaskArtifactBytes({
          authority,
          read: { locator: { source: "task_artifact_snapshot", snapshot: absentSnapshot }, byte_offset: 0, max_bytes: 64 },
        }),
      ).rejects.toBeInstanceOf(ArtifactReadNotFoundError)
      await expect(
        readTaskArtifactBytes({
          authority,
          read: {
            locator: {
              source: "task_artifact_resource",
              ref: {
                snapshot: absentSnapshot,
                tree: "deliverables",
                path: "missing.txt",
                media_type: "text/plain",
                bytes: 5,
                sha256: "e".repeat(64),
              },
            },
            byte_offset: 0,
            max_bytes: 64,
          },
        }),
      ).rejects.toBeInstanceOf(ArtifactReadNotFoundError)
    })
  }, 60_000)

  test("AT-06..AT-13: interactive JSON finiteness & Unicode titles, attachment MIME canonicalization, Office filenames & parameterized MIME, integrity review completeness, and non-blank workload briefs", async () => {
    // AT-06: map rejects NaN and Infinity, accepts finite numbers
    const makeMap = (score: number) => ({
      schemaVersion: "1" as const,
      title: "AT map",
      renderer: "map@1" as const,
      geojson: {
        type: "FeatureCollection" as const,
        features: [{ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: [1, 2] }, properties: { score } }],
      },
    })
    expect(InteractiveArtifactMap.safeParse(makeMap(Number.NaN)).success).toBe(false)
    expect(InteractiveArtifactMap.safeParse(makeMap(Number.POSITIVE_INFINITY)).success).toBe(false)
    expect(InteractiveArtifactMap.safeParse(makeMap(5)).success).toBe(true)

    // AT-07: unpaired surrogate in interactive title fails schema validation
    expect(
      InteractiveArtifactMap.safeParse({
        ...makeMap(5),
        title: "A\ud800B",
      }).success,
    ).toBe(false)
    expect(
      InteractiveArtifactMap.safeParse({
        ...makeMap(5),
        title: "AT 文档 🐦",
      }).success,
    ).toBe(true)

    // AT-09: Office filename schemas reject lone surrogates and accept valid Unicode
    expect(workArtifactFilename("docx").safeParse("A🐦B.docx").success).toBe(true)
    expect(workArtifactFilename("docx").safeParse("A\ud800B.docx").success).toBe(false)
    const officeSource = {
      profile: "office.document@1" as const,
      source_url: `/attachment/prj_1/${"a".repeat(64)}.docx`,
      source_filename: "A🐦B.docx",
    }
    expect(OfficeSourceInput.parse(officeSource)).toEqual(officeSource)
    const malformed = OfficeSourceInput.safeParse({ ...officeSource, source_filename: "A\ud800B.docx" })
    expect(malformed.error?.issues.map((issue) => issue.path)).toEqual([["source_filename"]])

    // AT-10: parameterized MIME matches PDF preview eligibility and Office source selection
    const pdfPayload = {
      schemaVersion: "1" as const,
      title: "PDF Preview",
      renderer: "file-preview@1" as const,
      kind: "pdf" as const,
      source: {
        sha: "a".repeat(64),
        url: `/attachment/prj_1/${"a".repeat(64)}.pdf`,
        mime: "application/pdf; version=1.7",
        size: 12,
        filename: "report.pdf",
      },
    }
    expect(InteractiveArtifactFilePreview.safeParse(pdfPayload).success).toBe(true)
    const docxSha = "b".repeat(64)
    const docxMimeWithParam = "application/vnd.openxmlformats-officedocument.wordprocessingml.document; version=1"
    expect(officeCategoryFromMimeOrFilename(docxMimeWithParam)).toBe("document")
    expect(
      officeDeliverySource([{ url: `/attachment/prj_1/${docxSha}.docx`, mime: docxMimeWithParam }], docxSha),
    ).toEqual({ url: `/attachment/prj_1/${docxSha}.docx`, mime: docxMimeWithParam })

    // AT-11 & AT-12: integrity review detects uncovered blocking findings and pass+block risks
    const baseReview: IntegrityReview = {
      verdict: "needs_correction",
      summary: "Review summary",
      checkItems: [
        {
          id: "c1",
          category: "formula",
          target: "cell B2",
          question: "Does B2 evaluate to a number?",
          status: "failed",
          expected: "Numeric result",
          observed: "#DIV/0!",
          requirementIDs: [],
          specIDs: [],
          targetIDs: [],
          userRequestQuotes: [],
          evidence: ["cell B2"],
        },
      ],
      reviewers: [],
      coverageAudit: [],
      findings: [
        {
          id: "f1",
          severity: "blocking",
          verdictImpact: "needs_correction",
          canonicalSymptom: "B2 returns #DIV/0!",
          title: "Broken formula",
          description: "B2 divides by zero",
          checkIDs: ["c1"],
          requirementIDs: [],
          specIDs: [],
          targetIDs: [],
          userRequestQuotes: [],
          evidence: ["cell B2"],
          filePaths: [],
          affectedSymbols: [],
          repair: "Guard the denominator in B2.",
          verify: ["Recalculate B2 and confirm a numeric result."],
          sourceFindingIDs: [],
          priorReviewRefs: [],
          reviewers: [],
          consensus: "agreed",
        },
      ],
      rounds: [],
      fact_check_items: [],
      requiredRepairs: [],
      uninspectedRisks: [],
      unresolvedDisagreements: [],
    }
    const at11Issues = integrityCheckGraphIssues(baseReview)
    expect(at11Issues.some((issue) => issue.includes('blocking finding "f1" has no registered requiredRepair'))).toBe(true)

    const passWithBlockRisk: IntegrityReview = {
      ...baseReview,
      verdict: "pass",
      checkItems: [{ ...baseReview.checkItems[0]!, status: "passed", observed: "42" }],
      findings: [],
      uninspectedRisks: [
        { risk: "Unverified formula sheet", reason: "Sheet unavailable", action: "block", checkIDs: ["c1"] },
      ],
    }
    const at12Issues = integrityCheckGraphIssues(passWithBlockRisk)
    expect(at12Issues.some((issue) => issue.includes("pass judgment was recorded with blocking uninspectedRisks"))).toBe(
      true,
    )

    // AT-13: WorkloadBriefSchema rejects whitespace-only rationale and reference strings
    const validGoalID = Identifier.ascending("goal")
    expect(
      WorkloadBriefSchema.safeParse({
        goal_id: validGoalID,
        why_not_smaller: ["   "],
        underestimation_traps: [],
        execution_inventory: { surfaces: 1, states: 1, data_contracts: 1, verification_points: 1 },
        verification_inventory: [],
        references: {
          contract_ids: ["   "],
          reference_coverage_ids: [],
          acceptance_spec_ids: [],
          visual_spec_ids: [],
          design_sections: [],
        },
      }).success,
    ).toBe(false)
    expect(
      WorkloadBriefSchema.safeParse({
        goal_id: validGoalID,
        why_not_smaller: ["Cohesive delivery boundary"],
        underestimation_traps: [],
        execution_inventory: { surfaces: 1, states: 1, data_contracts: 1, verification_points: 1 },
        verification_inventory: ["verify-1"],
        references: {
          contract_ids: ["ctr_1"],
          reference_coverage_ids: [],
          acceptance_spec_ids: [],
          visual_spec_ids: [],
          design_sections: [],
        },
      }).success,
    ).toBe(true)

    // AT-08: AttachmentStore.write with uppercase MIME returns canonical stored MIME and publishes interactively
    await withMemoryProject(async () => {
      const { sessionID, projectID } = await seedEstablishedTask("AT-08 attachment mime")
      const messageID = Identifier.ascending("message")
      const now = Date.now()
      const data: Omit<Message.Assistant, "id" | "sessionID"> = {
        role: "assistant",
        time: { created: now },
        parentID: Identifier.ascending("message"),
        modelID: "test-model",
        providerID: "test-provider",
        author: "build",
        agent: "build",
        path: { cwd: Instance.directory, root: Instance.directory },
        cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }
      Database.immediateTransaction((db) => {
        db.insert(MessageTable)
          .values({
            id: messageID,
            session_id: sessionID,
            time_created: now,
            time_updated: now,
            data,
          })
          .run()
      })
      const firstRef = await AttachmentStore.write(projectID, Buffer.from("hello world"), "text/plain", "note-a.txt")
      const secondRef = await AttachmentStore.write(projectID, Buffer.from("hello world"), "TEXT/PLAIN", "note-b.txt")
      expect(secondRef.mime).toBe(firstRef.mime)
      expect(secondRef.filename).toBe("note-b.txt")

      const published = await publishInteractiveArtifact({
        sessionID,
        messageID,
        payload: {
          schemaVersion: "1",
          title: "Text preview",
          renderer: "file-preview@1",
          kind: "text",
          source: secondRef,
        },
      })
      expect(published.payload.renderer).toBe("file-preview@1")
    })
  }, 60_000)
})

describe("Round 13 Slice AU engine mailbox, shell workers, dispatch overlaps, and memory remediation (AU-01..AU-06)", () => {
  test("AU-01: mailbox restore supersedes an earlier archive even when emitted_at timestamps tie with reversed event IDs", async () => {
    await withMemoryProject(async () => {
      const { taskID, sessionID } = await seedEstablishedTask("AU-01 mailbox seq ordering")
      const msg = recordMailboxMessage({
        taskID,
        sessionID,
        agentID: "worker-1",
        expertSquadID: "builtin/research-studio",
        category: "status",
        attention: true,
        subject: "AU-01 subject",
        body: "AU-01 body",
        summary: "AU-01 summary",
        evidenceLocators: [],
        correlationID: "au01-msg-1",
      })
      // Emit archive with a future timestamp and future-anchored event ID so a subsequent normal-clock
      // restore gets clamped to the identical emitted_at while having a lexicographically smaller ID and higher seq.
      const futureTime = Date.now() + 180_000
      const archiveEventID = Identifier.create("protocol_event", false, futureTime)
      Database.immediateTransaction(() => {
        ProtocolStore.appendEventInTransaction({
          id: archiveEventID,
          kind: "event",
          type: Event.MailboxAcknowledged.type,
          aggregate: "task",
          aggregate_id: taskID,
          session_id: sessionID,
          emitted_at: futureTime,
          source: "operator",
          target: "worker-1",
          causation_id: msg.id,
          correlation_id: msg.id,
          payload: { messageID: msg.id, action: "archive", summary: "Mailbox item archive" },
        })
      })
      expect(listMailbox({ view: "archived" }).items.map((item) => item.id)).toEqual([msg.id])

      const restored = acknowledgeMailboxItem({ messageID: msg.id, action: "restore" })
      expect(restored.changed).toBe(true)
      expect(listMailbox({ view: "active" }).items.map((item) => item.id)).toEqual([msg.id])
      expect(listMailbox({ view: "archived" }).items.map((item) => item.id)).toEqual([])

      // Idempotent repeat restore is a clean no-op
      const repeated = acknowledgeMailboxItem({ messageID: msg.id, action: "restore" })
      expect(repeated.changed).toBe(false)
    })
  }, 60_000)

  test("AU-04: detectOwnedPathOverlaps detects glob-vs-literal overlaps while keeping disjoint extensions separate", () => {
    const check = (pattern: string) =>
      detectOwnedPathOverlaps([
        { name: "a", target: "coder", ownedPaths: [pattern], writable: true },
        { name: "b", target: "coder", ownedPaths: ["src/invoice.ts"], writable: true },
      ])
    expect(check("src/**").length).toBe(1)
    expect(check("src/*.ts").length).toBe(1)
    expect(check("src/**/*.ts").length).toBe(1)
    expect(check("src/*.md").length).toBe(0)
    expect(
      detectOwnedPathOverlaps([
        { name: "a", target: "coder", ownedPaths: ["src/invoice.ts"], writable: true },
        { name: "b", target: "coder", ownedPaths: ["src/**/*.ts"], writable: true },
      ]).length,
    ).toBe(1)
  })

  test("AU-05 & AU-06: memory preserves U+2028/U+2029 section separators on read and keeps emoji intact when clipping episodes", async () => {
    await withMemoryProject(async () => {
      const projectId = Instance.project.id
      for (const [key, sep] of [
        ["au05-ls", "\u2028"],
        ["au05-ps", "\u2029"],
        ["au05-lf", "\n"],
        ["au05-crlf", "\r\n"],
      ] as const) {
        const source = `alpha${sep}## Second line`
        const written = Memory.writeFile({
          projectId,
          key,
          title: key,
          content: source,
          kind: "note",
          source: "user",
        })
        const readBack = Memory.readFileInProject({ fileId: written.id, projectId })
        expect(readBack?.content).toBe(source)
      }

      // AU-06: episode clipping at surrogate-pair boundary stays well-formed without splitting 🙂 (U+1F642)
      const captured = Memory.captureEpisode({
        projectId,
        source: "reflection",
        title: "AU-06 emoji episode",
        content: `## Facts\n- ${"a".repeat(238)}🙂 longer fact body`,
        atomics: [
          {
            kind: "fact",
            section: "Facts",
            text: `${"a".repeat(238)}🙂 longer fact body`,
          },
          {
            kind: "lesson",
            section: "Lessons",
            text: `${"a".repeat(70)}🙂 longer lesson label`,
          },
        ],
      })
      expect(captured.derived.length).toBe(2)
      for (const file of captured.derived) {
        expect(isWellFormedUnicode(file.title)).toBe(true)
        const doc = Memory.readFileInProject({ fileId: file.id, projectId })
        expect(doc).toBeDefined()
        expect(isWellFormedUnicode(doc!.content)).toBe(true)
      }
      const factFile = captured.derived.find((file) => file.title.startsWith("Fact:"))
      const lessonFile = captured.derived.find((file) => file.title.startsWith("Lesson:"))
      expect(lessonFile?.title).toBe(`Lesson: ${"a".repeat(70)}…`)
      const factDoc = Memory.readFileInProject({ fileId: factFile!.id, projectId })
      expect(factDoc?.content).toContain(`${"a".repeat(238)}…`)
    })
  }, 60_000)

  if (process.platform === "win32") {
    test("AU-02 & AU-03: Windows PowerShell persistent workers report non-zero on Write-Error after native 0 and honor bracketed initial cwd", async () => {
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "r13-au-ps-"))
      const bracketDir = path.join(tmpRoot, "AU [draft]")
      await fs.mkdir(bracketDir, { recursive: true })
      const sessionID = Identifier.ascending("session")
      const shells = ["powershell.exe", "pwsh.exe"]
      try {
        for (const shellExe of shells) {
          const resolved = Bun.which(shellExe)
          if (!resolved) continue
          const shellID = `au-${shellExe}`
          const run = (command: string) =>
            PersistentShellRegistry.execute({
              sessionID,
              shellID,
              command,
              timeoutMs: 15_000,
              abort: new AbortController().signal,
              spawnInput: {
                shell: resolved,
                cwd: bracketDir,
                env: process.env,
                spawn: (opts) => ProcessSupervisor.spawnHostShell(opts),
              },
            })

          // AU-03: first frame starts inside bracketed directory, not System32\WindowsPowerShell\v1.0
          const pwdFrame = await run("(Get-Location).ProviderPath")
          expect(pwdFrame.exitCode).toBe(0)
          expect(pwdFrame.stdout.trim().toLowerCase()).toBe(bracketDir.toLowerCase())
          expect(pwdFrame.cwd.toLowerCase()).toBe(bracketDir.toLowerCase())

          // AU-02: native exit 0 followed by Write-Error returns exitCode 1
          const errFrame = await run("cmd.exe /d /c exit 0; Write-Error 'AU-result'")
          expect(errFrame.exitCode).toBe(1)
          expect(errFrame.stderr).toContain("AU-result")

          // Native exit 0 followed by normal output returns exitCode 0
          const okFrame = await run("cmd.exe /d /c exit 0; Write-Output 'success'")
          expect(okFrame.exitCode).toBe(0)
          expect(okFrame.stdout.trim()).toBe("success")

          // Native non-zero exit code is preserved
          const nonZeroFrame = await run("cmd.exe /d /c exit 7")
          expect(nonZeroFrame.exitCode).toBe(7)
        }
      } finally {
        await PersistentShellRegistry.disposeSession(sessionID, "test cleanup")
        await fs.rm(tmpRoot, { recursive: true, force: true })
      }
    }, 60_000)
  }
})
