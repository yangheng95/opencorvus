import type { Database as SQLite } from "bun:sqlite"
import { exactEngineArtifactLocator } from "../src/artifact-catalog"
import { Database } from "../src/storage/db"
import { reconcileDerivedIndexesInTransaction } from "../src/storage/derived-index"
import { assertVisualQaEvidence } from "../src/visual-qa/evidence"
import { Session } from "../src/session"
import { requireTask } from "../src/engine/store"
import { BackgroundProcessRegistry } from "../src/shell/background-registry"
import { livePreviewOrigins } from "../src/browser-preview/live-origins"
import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import path from "node:path"
import fs from "node:fs/promises"
import which from "which"
import { PNG } from "pngjs"
import { createBrowserNetworkPolicy, browserOriginDecision, isPublicWebpageUrl } from "../src/browser/network-policy"
import { readImageStream } from "../src/browser/webpage/image-stream"
import { runHostBrowserNodeSidecar } from "../src/browser/runtime/node-executor"
import { isLoopbackBrowserPreviewUrl } from "../src/browser-preview/liveness"
import { persistBrowserPreviewInteractionCapture } from "../src/browser-preview/interaction-capture"
import {
  latestBrowserPreviewEvidenceIDs, persistBrowserPreviewEvidence, persistBrowserPreviewTarget,
  publicBrowserPreviewEvidence, readBrowserPreviewEvidenceByID, readBrowserPreviewEvidenceCapture,
} from "../src/browser-preview/persist"
import { ArtifactSpace } from "../src/artifact-space"
import { deriveEngineArtifactCatalogMetadata } from "../src/engine/artifact-catalog-metadata"
import { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE } from "../src/engine/artifact-catalog-constants"
import { resolveWorkspaceReportPath, resolveProjectRootRelativeFile } from "../src/frontend-design/output/files"
import { Instance } from "../src/project/instance"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import { Identifier } from "../src/id/id"
import { readRegularFile, FileExtentExceededError } from "../src/task-artifact/verified-window"
import { officeDeliverySource } from "../src/work-artifact/office-delivery"
import { WorkArtifactProfileRegistry } from "../src/work-artifact/profile-registry"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"

afterEach(resetMemoryDatabase)

test("host, serialized extension policy and preview use the same numeric and local hosts", () => {
  const embedded: ReturnType<typeof createBrowserNetworkPolicy> = Function("return (" + createBrowserNetworkPolicy.toString() + ")()")()
  const policy = { blocked_origins: [], allowed_origins: [], allow_private_network: false }
  for (const url of ["http://sub.localhost./", "http://127.9.0.1/", "http://[::ffff:7f00:1]/", "http://[64:ff9b::7f00:1]/"]) {
    expect(isLoopbackBrowserPreviewUrl(url)).toBe(true)
    expect(embedded.isLoopbackHost(new URL(url).hostname)).toBe(true)
  }
  for (const url of ["http://printer.local./", "http://metadata.goog/", "http://[::ffff:0:a00:1]/", "http://[fe90::1]/"]) {
    expect(browserOriginDecision(new URL(url), policy)).toBe("private")
    expect(embedded.browserOriginDecision(new URL(url), policy)).toBe("private")
  }
  expect(isPublicWebpageUrl("https://example.org/")).toBe(true)
  const url = new URL("http://localhost:3000/preview")
  expect(browserOriginDecision(url, { ...policy, trusted_loopback_origins: [url.origin] })).toBe("allowed")
  expect(browserOriginDecision(url, { ...policy, trusted_loopback_origins: ["http://localhost:3001"] })).toBe("private")
})

test("the bounded sidecar pipe carries a structured request and redacts proxy diagnostics", async () => {
  const nodeExecutable = which.sync("node")
  if (!nodeExecutable) throw new Error("Node is required for the supervised sidecar")
  const runtime = { nodeExecutable, playwrightRequirePath: "module-path", packaged: false }
  const run = await runHostBrowserNodeSidecar<{ ok: false; count: number; message: string; args: string[] }>(process.cwd(), {
    runtime,
    script: `
      const input = readSidecarInput();
      process.stderr.write(input.browserProxy.password);
      process.stdout.write(JSON.stringify({ok: false, message: input.browserProxy.username,
        count: input.text.length, args: require("node:process").argv.slice(1)}));
    `,
    payload: { browserProxy: { username: "sample-user", password: "sample-secret" }, text: "x".repeat(100_000) },
    inactivityTimeoutMs: 10_000, label: "bounded stdin",
  })
  expect(run.result).toEqual({ ok: false, count: 100_000, message: "[redacted]", args: ["module-path"] })
  expect(run.stderr).toBe("[redacted]")
  await expect(runHostBrowserNodeSidecar(process.cwd(), {
    runtime, script: 'process.stderr.write("x".repeat(1024 * 1024 + 1))', payload: {},
    inactivityTimeoutMs: 10_000, label: "bounded stderr",
  })).rejects.toMatchObject({ kind: "limit", message: "bounded stderr stderr exceeds 1048576 bytes" })
}, 30000)

test("image streams share a byte budget across concurrent readers and cancel at the failing chunk", async () => {
  const budget = { remaining: 6 }
  const image = (bytes: number[]) => readImageStream(new Response(new Uint8Array(bytes)), 4, budget, new AbortController())
  expect(await Promise.all([image([1, 2]), image([3, 4])])).toEqual([Buffer.from([1, 2]), Buffer.from([3, 4])])
  expect(budget.remaining).toBe(2)
  for (const [maxBytes, remaining, length, message] of [
    [4, 2, undefined, "image exceeds aggregate budget"],
    [2, 8, undefined, "image exceeds per-image budget"],
    [4, 8, "5", "image exceeds per-image budget"],
    [8, 3, "5", "image exceeds aggregate budget"],
  ] as const) {
    const controller = new AbortController()
    const stream = new ReadableStream<Uint8Array>({
      start(reader) { reader.enqueue(new Uint8Array(2)); reader.enqueue(new Uint8Array(1)) },
    })
    const response = new Response(stream, { headers: length ? { "Content-Length": length } : {} })
    await expect(readImageStream(response, maxBytes, { remaining }, controller)).rejects.toThrow(message)
    expect(controller.signal.reason).toBeInstanceOf(RangeError)
  }
})

test("Task checked reads honor the caller's exact extent and dot-prefixed paths stay inside the project", async () => {
  await using project = await memoryDirectory()
  const file = path.join(project.path, "..config")
  await fs.writeFile(file, "abcd")
  expect(resolveProjectRootRelativeFile(project.path, "..config")).toBe(file)
  expect(resolveWorkspaceReportPath(project.path, "..config")).toBe(file)
  expect((await readRegularFile(file, "config", undefined, undefined, 4)).equals(Buffer.from("abcd"))).toBe(true)
  await expect(readRegularFile(file, "config", undefined, undefined, 3)).rejects.toBeInstanceOf(FileExtentExceededError)
})

test("Office delivery selects the declared editable source even when another Office file comes first", () => {
  const mime = WorkArtifactProfileRegistry.require("office.document@1").mimeTypes[0]!
  const attachments = ["a", "b"].map(id => ({ mime, url: "/attachment/project/" + id.repeat(64) + ".docx" }))
  expect(officeDeliverySource(attachments, "b".repeat(64))).toEqual(attachments[1]!)
})

test("catalog admission ties resource snapshots and core producer identity to the publishing Task", () => {
  const payload = {
    schema_version: 1, artifact_type: BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE,
    producer: { owner_kind: "core", component_id: "browser-preview", operation_id: "preview-capture" },
    payload: { resource_roles: { capture: 0 } }, observed_artifact_locators: [], source_artifact_locators: [],
    resources: [{
      snapshot: { schema_version: 2, project_id: "project", task_id: "task-a",
        snapshot_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", manifest_sha256: "a".repeat(64) },
      tree: "resources", path: "desktop.png", media_type: "image/png", bytes: 42, sha256: "b".repeat(64),
    }],
  }
  const derive = (taskID: string) => deriveEngineArtifactCatalogMetadata({
    taskID, kind: "browser_preview_evidence", payloadText: JSON.stringify(payload),
  })
  expect(derive("task-a")).toMatchObject({ catalog_resource_count: 1, catalog_resource_media_types: ["image/png"] })
  expect(derive("task-b").catalog_schema_diagnostic).toBe("Invalid browser_preview_evidence transport envelope: resource belongs to another Task")
  payload.producer.component_id = "other"
  expect(derive("task-a").catalog_schema_diagnostic).toContain("core producer component_id=browser-preview")
})

test("interaction captures remain readable as screenshots while latest page verification keeps its own identity", async () => {
  await using project = await memoryDirectory()
  const projectRoot = project.path
  await Instance.provide({ directory: projectRoot, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: projectRoot, title: "Capture purposes" }, prepareDirectoryTaskBinding)
    const dimensions = { width: 320, height: 240 }
    const desktop = { id: "desktop" as const, labelKey: "desktop", ...dimensions }
    const target = await persistBrowserPreviewTarget({ taskID, url: "https://example.org/", viewports: [desktop] })
    const scope = { taskID, projectRoot, targetID: target.id, targetLocator: target.locator, viewportID: desktop.id }
    const bytes = PNG.sync.write(new PNG({ ...dimensions }))
    const sha = createHash("sha256").update(bytes).digest("hex")
    const dir = ProjectRuntimePaths.browserPreviewJobRoot(projectRoot, taskID, Identifier.ascending("artifact"))
    await fs.mkdir(dir, { recursive: true })
    const manifestPath = path.join(dir, "manifest.json")
    const capturePath = path.join(dir, "desktop.png")
    await fs.writeFile(manifestPath, "{}")
    await fs.writeFile(capturePath, bytes)
    const pageID = await persistBrowserPreviewEvidence({
      ...scope, manifestPath, operationKind: "preview-capture", status: "passed", summary: "Page", diagnostics: [],
      capture: { captured: true, passed: true, path: capturePath, sha: sha.slice(0, 16), url: target.url,
        requested_viewport: dimensions, viewport: { ...dimensions, capped: false } },
    })
    const observation = await persistBrowserPreviewInteractionCapture({
      ...scope, target, screenshotBytes: bytes, stateID: "selected", summary: "Selection",
      source: { sessionID: "session", messageID: "message", partID: "part", callID: "call", toolRef: "browser_act",
        sourceUrl: target.url, attachmentUrl: "/attachment/project/" + sha + ".png", attachmentSha: sha },
    })
    const lookup = { projectRoot, taskID, evidenceID: observation.evidenceID }
    expect(await readBrowserPreviewEvidenceCapture(lookup)).toEqual(bytes)
    const loaded = await readBrowserPreviewEvidenceByID(lookup)
    expect(publicBrowserPreviewEvidence(loaded!.evidence, true).verificationLevel).toBe("interaction-observation")
    expect(await latestBrowserPreviewEvidenceIDs({ ...scope, viewports: [desktop] })).toEqual({ desktop: pageID })
    const locator = exactEngineArtifactLocator({ taskID, artifactID: observation.evidenceID })
    await expect(assertVisualQaEvidence({ taskID, type: "screenshot", locator, requirePassed: false }))
      .resolves.toMatchObject({ verificationLevel: "interaction-observation", stateID: "selected" })
    await expect(assertVisualQaEvidence({ taskID, type: "screenshot", locator, requirePassed: true }))
      .rejects.toThrow("visual QA requires page verification")
    await expect(assertVisualQaEvidence({
      taskID, type: "screenshot", locator: exactEngineArtifactLocator({ taskID, artifactID: pageID }), requirePassed: true,
    })).resolves.toMatchObject({ verificationLevel: "verification", status: "passed" })

    const screenshots = () => ArtifactSpace.list({ category: "screenshot" }).items
      .map(({ id, category, taskID }) => ({ id, category, taskID }))
    const published = screenshots()
    expect(published.map(item => item.category)).toEqual(["screenshot", "screenshot"])
    const sqlite = (Database.Client() as unknown as { $client: SQLite }).$client
    Database.immediateTransaction(() => {
      reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) })
    })
    expect(screenshots()).toEqual(published)
  } })
}, 60000)

test("the selected service occurrence grants its origin only during its supervised lifetime", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  await Instance.provide({ directory, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: directory, title: "Preview service" }, prepareDirectoryTaskBinding)
    const sessionID = requireTask(taskID).session_id!
    const request = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "test",
      time: { created: Date.now() }, model: { providerID: "test", modelID: "test" },
    })
    const message = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID, role: "assistant", author: "test", agent: "test",
      time: { created: Date.now() }, parentID: request.id, modelID: "test", providerID: "test",
      path: { cwd: directory, root: directory }, cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    const policy = { allowed_origins: [], blocked_origins: [], allow_private_network: false }
    const viewports = [{ id: "desktop" as const, labelKey: "desktop", width: 800, height: 600 }]
    const url = new URL("http://127.0.0.1:4100/")
    const decision = () => browserOriginDecision(url, { ...policy, trusted_loopback_origins: [...(livePreviewOrigins(taskID) ?? [])] })
    const target = await persistBrowserPreviewTarget({ taskID, url: url.href, viewports })
    expect(decision()).toBe("private")
    const processID = "preview-service-1"
    const service = BackgroundProcessRegistry.register({
      sessionID, id: processID, pid: 4100, cwd: directory, description: "preview", command: "serve", stop: async () => 0,
    })
    await Session.persistCompletedToolResult({ tool: {
      id: Identifier.ascending("part"), sessionID, messageID: message.id, type: "tool", callID: "service",
      tool: "browser_preview", state: {
        status: "completed", input: {}, output: "ready", title: "preview",
        time: { start: Date.now() - 1, end: Date.now() },
        metadata: { process_id: processID, pid: 4100, targetStatus: "ready", targetID: target.id,
          targetUrl: target.url, startupTargets: [target.id] },
      },
    } })
    expect(decision()).toBe("allowed")
    service.markExited(0)
    expect(decision()).toBe("private")
  } })
}, 60000)
