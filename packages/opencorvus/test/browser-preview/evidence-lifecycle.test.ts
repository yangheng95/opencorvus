import { BrowserRuntime } from "@/browser/runtime"
import { listTaskArtifactSnapshots, withTaskArtifactPublication } from "@/task-artifact/store"
import { sidecarLaunchOptions } from "@/browser/runtime/sidecar-launch"
import * as capsule from "@/execution-capsule/runtime"
import { afterEach, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { Identifier } from "@/id/id"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Instance } from "@/project/instance"
import { requireRegionJobRoot } from "@/browser-preview/evidence-runner.identity"
import { capturePixelLayer } from "@/browser-preview/evidence-runner.finalize"
import { rasterBounds } from "@/browser-preview/region-comparison"
import { diagnoseBrowserPreviewLayoutGeometry } from "@/browser-preview/layout-geometry-diagnostic"
import {
  persistBrowserPreviewTarget,
  promoteBrowserPreviewTarget,
  readBrowserPreviewEvidenceByID,
  findRecentBrowserPreviewTargets,
  persistBrowserPreviewEvidenceBatch,
} from "@/browser-preview/persist"
import { resolveBrowserPreviewTarget } from "@/browser-preview/target"
import { runBrowserPreviewVerification } from "@/browser-preview/verification-core"
import { waitForBrowserPreviewUrlReachable } from "@/browser-preview/liveness"
import { browserPreviewViewportByID, UnsupportedPreviewViewportError } from "@/browser-preview/viewport"
import { BrowserPreviewRoutes } from "@/server/routes/browser-preview"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const size = { width: 1920, height: 1200 }
const desktop = { id: "desktop" as const, labelKey: "desktop", ...size }
const url = "https://example.org/"
const locator = { kind: "test-id" as const, value: "heading" }
const box = { x: 0.6, y: 0.6, width: 10.2, height: 10.2 }

test("the region runner admits the reserved job root and computes integral raster bounds", () => {
  const projectRoot = process.cwd(),
    taskID = Identifier.ascending("task"),
    jobID = Identifier.ascending("artifact")
  const outDir = ProjectRuntimePaths.browserPreviewJobRoot(projectRoot, taskID, jobID)
  const root = requireRegionJobRoot({ projectRoot, taskID, jobID, outDir })
  expect(root).toBe(outDir)
  expect(rasterBounds(box)).toEqual({ left: 0, top: 0, width: 11, height: 11 })
  expect(rasterBounds({ ...box, x: 1.9, y: 2.8 })).toEqual({ left: 1, top: 2, width: 12, height: 11 })
})

test("exact viewport admission and luminance classification preserve boundary facts", () => {
  expect(browserPreviewViewportByID([desktop], "desktop")).toEqual(desktop)
  expect(() => browserPreviewViewportByID([{ ...desktop, width: 16385 }], "desktop")).toThrow(
    UnsupportedPreviewViewportError,
  )
  expect([24.9975, 25, 25.01].map((value) => capturePixelLayer(value, "sample.png"))).toEqual([
    { variance: 24.9975, floor: 25, passed: false, screenshot_path: "sample.png" },
    { variance: 25, floor: 25, passed: true, screenshot_path: "sample.png" },
    { variance: 25.01, floor: 25, passed: true, screenshot_path: "sample.png" },
  ])
})

test("task promotion, layout publication and pending capture bind to the admitted viewport", async () => {
  await using project = await memoryDirectory()
  const projectRoot = project.path
  await Instance.provide({
    directory: projectRoot,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask(
        { projectPath: projectRoot, title: "Preview" },
        prepareDirectoryTaskBinding,
      )
      const first = await persistBrowserPreviewTarget({ taskID, url, viewports: [desktop], now: 106 })
      const other = await persistBrowserPreviewTarget({
        taskID,
        url: "https://other.example/",
        viewports: [desktop],
        now: 100,
      })
      expect(other.timeUpdated).toBe(107)
      expect(await promoteBrowserPreviewTarget({ taskID, targetID: first.id, now: 101 })).toMatchObject({
        id: first.id,
        timeUpdated: 108,
      })
      expect(await promoteBrowserPreviewTarget({ taskID, targetID: other.id, now: 101 })).toMatchObject({
        id: other.id,
        timeUpdated: 109,
      })
      const app = BrowserPreviewRoutes()
      const route = "/task/" + taskID + "/browser-preview"
      const promoted = await app.request(route + "/target", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetID: first.id }),
      })
      const selected = await promoted.json()
      expect(selected).toMatchObject({
        status: "ready",
        id: first.id,
        candidates: [
          { id: first.id, selected: true },
          { id: other.id, selected: false },
        ],
      })
      expect(selected).toEqual(await (await app.request(route)).json())
      const blocked = await persistBrowserPreviewTarget({ taskID, url: "http://localhost:25/", viewports: [desktop] })
      const choose = async (targetID: string) =>
        (
          await app.request(route + "/target", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetID }),
          })
        ).json()
      const unavailable = await choose(blocked.id)
      expect(unavailable).toMatchObject({
        id: blocked.id,
        status: "failed",
        diagnostics: [expect.stringContaining("25")],
      })
      expect(unavailable).toEqual(await (await app.request(route)).json())
      expect(await choose(first.id)).toMatchObject({ id: first.id, status: "ready" })
      const targetID = first.id
      const scope = { projectRoot, taskID, targetID }
      const region = { regionID: "heading", locator, sourceRefs: [] }
      const dimensions = {
        clientWidth: size.width,
        scrollWidth: size.width,
        offsetWidth: size.width,
        clientHeight: size.height,
        scrollHeight: size.height,
        offsetHeight: size.height,
      }
      const page = {
        url,
        title: "Report",
        viewport: size,
        scroll: { x: 0, y: 0 },
        root: dimensions,
        body: { ...dimensions, margin: { left: 0, right: 0, top: 0, bottom: 0 } },
        overflow: { horizontal: false, vertical: false, overflowX: 0, overflowY: 0 },
      }
      const layout = await diagnoseBrowserPreviewLayoutGeometry({
        ...scope,
        viewportID: "desktop",
        route: "/",
        regions: [region],
        alignmentGroups: [],
        widthSamples: [],
        captureForTest: async () => ({
          samples: [
            {
              primary: true,
              sampleID: "desktop",
              viewport: size,
              page,
              regions: [{ ...region, status: "failed", reason: "heading unavailable" }],
            },
          ],
          diagnostics: [],
        }),
      })
      const evidence = await readBrowserPreviewEvidenceByID({ ...scope, evidenceID: layout.evidenceID })
      expect(evidence?.evidence).toMatchObject({ operationKind: "layout-geometry", status: "failed", targetID })
      expect(JSON.parse(evidence!.bytesByRole.get("manifest")!.toString())).toMatchObject({
        jobID: layout.jobID,
        operation: "layout-geometry",
      })
      const authority = { projectID: Instance.project.id, projectDirectory: projectRoot, taskID }
      const inventory = async () => (await listTaskArtifactSnapshots(authority)).map((item) => item.identity)
      const committed = await inventory()
      const bad = {
        ...scope,
        targetLocator: first.locator,
        viewportID: desktop.id,
        manifestPath: layout.manifestPath,
        operationKind: "preview-capture" as const,
        status: "failed" as const,
        summary: "capture failed",
        capture: { captured: false, passed: false },
        diagnostics: [],
      }
      const broken = { ...bad, targetLocator: { ...first.locator, catalog_revision: -1 } }
      await expect(
        persistBrowserPreviewEvidenceBatch([{ id: Identifier.ascending("artifact"), input: broken }]),
      ).rejects.toMatchObject({ name: "ZodError" })
      expect(await inventory()).toEqual(committed)
      const gate = Promise.withResolvers<void>()
      const acquired = Promise.withResolvers<void>()
      const held = withTaskArtifactPublication([authority], async () => {
        acquired.resolve()
        await gate.promise
      })
      await acquired.promise
      const cancel = new AbortController()
      try {
        const blocked = persistBrowserPreviewEvidenceBatch(
          [{ id: Identifier.ascending("artifact"), input: bad }],
          cancel.signal,
        )
        cancel.abort(new Error("publication retired"))
        await expect(blocked).rejects.toThrow("publication retired")
      } finally {
        gate.resolve()
        await held
      }
      const target = await resolveBrowserPreviewTarget(scope)
      const targetLocator = findRecentBrowserPreviewTargets(taskID)[0]!.locator
      const run = () =>
        runBrowserPreviewVerification({ ...scope, targetLocator, target, viewportIDs: ["desktop"] }, async (job) => {
          const requested = job.target.viewports[0]!
          const dimensions = { width: requested.width, height: requested.height }
          await persistBrowserPreviewTarget({ taskID, url, viewports: [{ ...desktop, width: 1280 }] })
          return {
            manifest: {
              jobID: job.jobID,
              taskID,
              targetID,
              manifestPath: path.join(job.outDir, "manifest.json"),
              operations: [],
            },
            captures: {
              desktop: {
                captured: false,
                passed: false,
                url,
                requested_viewport: dimensions,
                viewport: { ...dimensions, capped: false },
                capture_error: { kind: "capture_failed", message: "network" },
                summary: "network",
              },
            },
          }
        })
      const receipt = await run()
      expect(receipt.captures.desktop?.viewport).toEqual({ ...size, capped: false })
      const historical = await readBrowserPreviewEvidenceByID({ ...scope, evidenceID: receipt.evidenceIDs.desktop! })
      expect(historical?.envelope.source_artifact_locators).toEqual([targetLocator])
      expect(historical?.evidence.capture).toMatchObject({ requested_viewport: size })
      expect(await resolveBrowserPreviewTarget(scope)).toMatchObject({ viewports: [{ width: 1280 }] })
      await persistBrowserPreviewTarget({ taskID, url, viewports: [desktop] })
      expect((await resolveBrowserPreviewTarget(scope)).latestEvidenceIDs).toEqual(receipt.evidenceIDs)
      expect(findRecentBrowserPreviewTargets(taskID)[0]!.id).toBe(targetID)
    },
  })
}, 60000)

test("cancelled probes and queued publication preserve their initiating reason", async () => {
  const signal = AbortSignal.abort(new Error("task retired"))
  await expect(waitForBrowserPreviewUrlReachable(url, { signal })).rejects.toThrow("task retired")
  await expect(persistBrowserPreviewEvidenceBatch([], signal)).rejects.toThrow("task retired")
})

test("native and capsule launches project the selected runtime into nested browser options", async () => {
  const runtime = spyOn(capsule, "activeExecutionCapsuleRuntimeFact").mockResolvedValue({
    descriptorSHA256: "a".repeat(64),
    runtimeIdentitySHA256: "b".repeat(64),
    network: "none",
    resources: {
      memory_max_bytes: 1073741824,
      tasks_max: 64,
      nofile_max: 256,
      tmpfs_max_bytes: 1048576,
      cpu_quota_percent: 100,
    },
    outerVisibleRoot: "/workspace",
    nodePath: "/usr/bin/node",
    ripgrepPath: "/usr/bin/rg",
    browserPlaywrightRequirePath: "/opt/opencorvus-browser/node_modules/playwright/index.js",
    browserExecutablePath: "/opt/opencorvus-browser/chromium/chrome-headless-shell",
    packageToolInactivityMs: 30000,
  })
  const executable = spyOn(BrowserRuntime, "findBrowserExecutable").mockResolvedValue("host-browser")
  try {
    expect(await sidecarLaunchOptions("task", 30000)).toMatchObject({
      executablePath: "/opt/opencorvus-browser/chromium/chrome-headless-shell",
      headless: true,
    })
    expect(await sidecarLaunchOptions("host", 30000)).toMatchObject({ executablePath: "host-browser", headless: true })
  } finally {
    runtime.mockRestore()
    executable.mockRestore()
  }
})
