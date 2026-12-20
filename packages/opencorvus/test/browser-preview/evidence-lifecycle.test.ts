import fs from "node:fs/promises"
import { PNG } from "pngjs"
import * as executor from "@/browser/runtime/node-executor"
import { BrowserRuntime } from "@/browser/runtime"
import {
  listTaskArtifactSnapshots,
  publishEngineArtifactResources,
  withTaskArtifactPublication,
} from "@/task-artifact/store"
import { sidecarLaunchOptions } from "@/browser-preview/sidecar-launch"
import * as capsule from "@/execution-capsule/runtime"
import { afterEach, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { Identifier } from "@/id/id"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Instance } from "@/project/instance"
import { requireRegionJobRoot } from "@/browser-preview/evidence-runner.identity"
import { capturePixelLayer } from "@/browser-preview/evidence-runner.finalize"
import { requireExactBrowserPreviewRegionCaptureSet } from "@/browser-preview/evidence-runner.match"
import { rasterBounds, compareBrowserPreviewRegions } from "@/browser-preview/region-comparison"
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

test("the region runner admits the reserved job root and per-image diagnostics on a shared route", () => {
  const projectRoot = process.cwd(),
    taskID = Identifier.ascending("task"),
    jobID = Identifier.ascending("artifact")
  const outDir = ProjectRuntimePaths.browserPreviewJobRoot(projectRoot, taskID, jobID)
  const root = requireRegionJobRoot({ projectRoot, taskID, jobID, outDir })
  const bindings = ["first", "second"].map((regionID) => ({
    regionID,
    viewportID: desktop.id,
    stateID: "default",
    route: "/",
    locator,
    expectedURL: url,
    viewport: size,
    screenshotPath: path.join(root, regionID + ".png"),
  }))
  const regions = bindings.map(({ regionID, viewportID, stateID, viewport, screenshotPath }, i) => {
    const fullpageSize = { width: size.width, height: size.height + 100 * i }
    return {
      regionID,
      viewportID,
      stateID,
      viewport,
      screenshotPath,
      fullpageSize,
      status: "completed",
      bbox: box,
      routeDiagnostics: {
        route: "/",
        url,
        final_url: url,
        status: 200,
        content_type: "text/html",
        body_length: 300,
        title: regionID,
        dom: { text_length: 10, node_count: 4, body_descendant_count: 2 },
        page_size: fullpageSize,
        navigation_error: "",
        failed_requests: [],
        console_errors: [],
        page_errors: [],
        valid_app_page: true,
        screenshot_path: screenshotPath,
      },
    }
  })
  expect(requireExactBrowserPreviewRegionCaptureSet({ bindings, regions })).toEqual(regions)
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

test("region comparison commits exact source and implementation resources under the reserved job", async () => {
  await using project = await memoryDirectory()
  const projectRoot = project.path
  await Instance.provide({
    directory: projectRoot,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask(
        { projectPath: projectRoot, title: "Regions" },
        prepareDirectoryTaskBinding,
      )
      const projectID = Instance.project.id
      const viewport = { width: 64, height: 64 }
      const target = await persistBrowserPreviewTarget({ taskID, url, viewports: [{ ...desktop, ...viewport }] })
      const root = ProjectRuntimePaths.taskRoot(projectRoot, taskID)
      await fs.mkdir(root, { recursive: true })
      const sourcePath = path.join(root, "source.png")
      const image = new PNG({ ...viewport })
      image.data.fill(255)
      for (let offset = 0; offset < image.data.length; offset += 8) image.data[offset] = 50
      const png = PNG.sync.write(image)
      await fs.writeFile(sourcePath, png)
      const source = await publishEngineArtifactResources({
        projectDirectory: projectRoot,
        projectID,
        taskID,
        producer: { owner_kind: "core", component_id: "browser-preview", operation_id: "test-source" },
        files: [{ sourcePath, resourcePath: "source.png", mediaType: "image/png" }],
      })
      const executable = spyOn(BrowserRuntime, "findBrowserExecutable").mockResolvedValue("test-browser")
      const transport = spyOn(executor, "runTaskBrowserNodeSidecar").mockImplementation(async (_, input) => {
        const { bindings } = input.payload as { bindings: Array<{ screenshotPath: string }> }
        const screenshotPath = bindings[0]!.screenshotPath
        await fs.mkdir(path.dirname(screenshotPath), { recursive: true })
        await fs.writeFile(screenshotPath, png)
        const receipt = {
          regionID: "heading",
          stateID: "default",
          viewportID: "desktop",
          viewport,
          screenshotPath,
          fullpageSize: viewport,
          status: "completed",
          bbox: box,
          routeDiagnostics: {
            route: "/",
            url,
            final_url: url,
            status: 200,
            content_type: "text/html",
            body_length: 300,
            title: "Result",
            dom: { text_length: 10, node_count: 4, body_descendant_count: 2 },
            page_size: viewport,
            navigation_error: "",
            failed_requests: [],
            console_errors: [],
            page_errors: [],
            valid_app_page: true,
            screenshot_path: screenshotPath,
          },
        }
        return { result: { ok: true, regions: [receipt] }, exitCode: 0, signal: null, stderr: "" }
      })
      try {
        const result = await compareBrowserPreviewRegions({
          taskID,
          projectID,
          projectRoot,
          targetID: target.id,
          bindings: [
            {
              viewport_id: "desktop",
              region_id: "heading",
              state_id: "default",
              crop_intent: "full-region",
              source: { reference_artifact: source.artifacts[0]!, bbox: box },
              implementation: { route: "/", locator },
            },
          ],
        })
        expect(result).toMatchObject({
          status: "passed",
          regions: [{ status: "completed", source_bbox: box, implementation_bbox: box }],
        })
        const saved = await readBrowserPreviewEvidenceByID({
          projectRoot,
          taskID,
          evidenceID: Object.values(result.evidenceIDs)[0]!,
        })
        expect(saved?.envelope.source_artifact_locators).toEqual([target.locator])
        expect(JSON.parse(saved!.bytesByRole.get("manifest")!.toString())).toMatchObject({ jobID: result.jobID })
        for (const role of ["implementation_crop", "source_crop", "side_by_side"]) {
          const decoded = PNG.sync.read(saved!.bytesByRole.get(role)!)
          expect([decoded.width, decoded.height]).toEqual(role === "side_by_side" ? [38, 105] : [11, 11])
        }
      } finally {
        transport.mockRestore()
        executable.mockRestore()
      }
    },
  })
}, 60000)

test("native and capsule launches project the selected runtime into nested browser options", async () => {
  const runtime = spyOn(capsule, "activeExecutionCapsuleRuntimeFact").mockResolvedValue({
    browserExecutablePath: "/opt/browser",
  } as NonNullable<Awaited<ReturnType<typeof capsule.activeExecutionCapsuleRuntimeFact>>>)
  const executable = spyOn(BrowserRuntime, "findBrowserExecutable").mockResolvedValue("host-browser")
  try {
    expect(await sidecarLaunchOptions("task", 30000)).toMatchObject({ executablePath: "/opt/browser", headless: true })
    expect(await sidecarLaunchOptions("host", 30000)).toMatchObject({ executablePath: "host-browser", headless: true })
  } finally {
    runtime.mockRestore()
    executable.mockRestore()
  }
})
