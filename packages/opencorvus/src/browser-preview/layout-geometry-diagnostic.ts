import { BROWSER_PREVIEW_LAYOUT_GEOMETRY_SCRIPT } from "./layout-geometry-script"
export { LAYOUT_GEOMETRY_NAVIGATION } from "./layout-geometry-script"
import fs from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { BrowserRuntime } from "@/browser/runtime"
import { BrowserNodeSidecarError, runTaskBrowserNodeSidecar } from "@/browser/runtime/node-executor"
import { sidecarLaunchOptions } from "@/browser/runtime/sidecar-launch"
import { Identifier } from "@/id/id"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { RUNTIME_CAPTURE_DEFAULTS } from "@/runtime/capture-contract"
import {
  findBrowserPreviewTargetByID, persistBrowserPreviewEvidenceBatch, type PersistBrowserPreviewEvidenceInput,
} from "./persist"
import { throwAfterBrowserPreviewPublicationCleanup } from "./publication-cleanup"
import { BrowserPreviewRegionBox } from "./region-schema"
import { browserPreviewViewportByID, BrowserPreviewViewportID } from "./viewport"
import {
  BrowserPreviewLayoutGeometryWidthSample, BrowserPreviewLayoutGeometryRegion,
  BrowserPreviewLayoutGeometryAlignmentEdge, BrowserPreviewLayoutGeometryAlignmentGroup,
  BrowserPreviewLayoutGeometryDiagnosticRequest, type BrowserPreviewLayoutGeometryRegionSample,
  type BrowserPreviewLayoutGeometrySourceDelta, type BrowserPreviewLayoutGeometryWidthBehavior,
  type BrowserPreviewLayoutGeometryAlignmentSummary, type BrowserPreviewLayoutGeometrySample,
  type BrowserPreviewLayoutGeometryResult, LayoutGeometrySidecarResultSchema, type LayoutGeometrySidecarSuccess,
} from "./layout-geometry-contract"
export {
  BrowserPreviewLayoutGeometryDiagnosticRequest, type BrowserPreviewLayoutGeometryResult,
} from "./layout-geometry-contract"

type CaptureLayoutGeometryInput = {
  projectRoot: string
  taskID: string
  targetID: string
  viewportID: BrowserPreviewViewportID
  route: string
  regions: BrowserPreviewLayoutGeometryRegion[]
  alignmentGroups: BrowserPreviewLayoutGeometryAlignmentGroup[]
  widthSamples: BrowserPreviewLayoutGeometryWidthSample[]
  signal?: AbortSignal
}

type AdmittedLayoutInput = CaptureLayoutGeometryInput & { target: NonNullable<ReturnType<typeof findBrowserPreviewTargetByID>> }

type CaptureLayoutGeometry = (input: AdmittedLayoutInput) => Promise<{
  samples: BrowserPreviewLayoutGeometrySample[]
  diagnostics: string[]
}>

export async function diagnoseBrowserPreviewLayoutGeometry(
  input: CaptureLayoutGeometryInput & { captureForTest?: CaptureLayoutGeometry },
): Promise<BrowserPreviewLayoutGeometryResult> {
  const { targetID, viewportID, route, regions, widthSamples } = input
  BrowserPreviewLayoutGeometryDiagnosticRequest.parse({ targetID, viewportID, route, regions, alignmentGroups: input.alignmentGroups, widthSamples })
  const target = findBrowserPreviewTargetByID({ taskID: input.taskID, targetID: input.targetID })
  if (!target) throw new Error(`Browser preview target not found: ${input.targetID}`)
  const capture = input.captureForTest ?? captureBrowserPreviewLayoutGeometryWithSidecar
  const jobID = Identifier.ascending("artifact")
  const projectRoot = path.resolve(input.projectRoot)
  const outDir = ProjectRuntimePaths.browserPreviewJobRoot(projectRoot, input.taskID, jobID)
  input.signal?.throwIfAborted()
  const captured = await capture({ ...input, target })
  input.signal?.throwIfAborted()
  const samples = captured.samples.map((sample) => ({
    ...sample,
    regions: sample.regions.map((region) => attachSourceDelta(region)),
  }))
  const widthBehavior = summarizeWidthBehavior(samples)
  const alignmentGroups = summarizeAlignmentGroups(samples, input.alignmentGroups)
  const diagnostics = [
    ...captured.diagnostics,
    ...samples.flatMap((sample) =>
      sample.regions
        .filter((region) => region.status === "failed")
        .map((region) => `${sample.sampleID}:${region.regionID}: ${region.reason ?? "capture failed"}`),
    ),
  ]
  const status: BrowserPreviewLayoutGeometryResult["status"] = samples.every((sample) =>
    sample.regions.every((region) => region.status === "captured"),
  )
    ? "passed"
    : "failed"
  const manifest = {
    operation: "layout-geometry" as const,
    status,
    taskID: input.taskID,
    targetID: input.targetID,
    viewportID: input.viewportID,
    route: input.route,
    jobID,
    samples,
    widthBehavior,
    alignmentGroups,
    diagnostics,
  }
  const evidenceID = Identifier.ascending("artifact")
  const manifestPath = path.join(outDir, "layout-geometry.json")
  const evidenceInput: PersistBrowserPreviewEvidenceInput = {
    projectRoot,
    taskID: input.taskID,
    targetID: input.targetID,
    viewportID: input.viewportID,
    targetLocator: target.locator,
    operationKind: "layout-geometry",
    manifestPath,
    status,
    summary:
      status === "passed"
        ? `layout geometry captured for ${samples.length} viewport sample(s)`
        : `layout geometry captured with ${diagnostics.length} diagnostic issue(s)`,
    capture: manifest,
    diagnostics,
  }
  await fs.mkdir(ProjectRuntimePaths.taskRoot(projectRoot, input.taskID), { recursive: true })
  const preparedDir = await fs.mkdtemp(
    path.join(ProjectRuntimePaths.taskRoot(projectRoot, input.taskID), ".browser-preview-layout-preparing-"),
  )
  let published = false
  try {
    await fs.writeFile(path.join(preparedDir, "layout-geometry.json"), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", signal: input.signal })
    await fs.mkdir(path.dirname(outDir), { recursive: true })
    input.signal?.throwIfAborted()
    await fs.rename(preparedDir, outDir)
    published = true
    await persistBrowserPreviewEvidenceBatch([{ id: evidenceID, input: evidenceInput }], input.signal)
    return { ...manifest, evidenceID, manifestPath }
  } catch (error) {
    return await throwAfterBrowserPreviewPublicationCleanup({
      primaryFailure: error,
      residualPath: published ? outDir : preparedDir,
    })
  }
}

function attachSourceDelta(
  region: BrowserPreviewLayoutGeometryRegionSample,
): BrowserPreviewLayoutGeometryRegionSample {
  if (region.status !== "captured" || !region.borderBox || !region.sourceBBox) return region
  return {
    ...region,
    sourceDelta: computeSourceDelta(region.sourceBBox, region.borderBox),
  }
}

function computeSourceDelta(
  source: BrowserPreviewRegionBox,
  implementation: BrowserPreviewRegionBox,
): BrowserPreviewLayoutGeometrySourceDelta {
  const sourceRight = source.x + source.width
  const sourceBottom = source.y + source.height
  const implementationRight = implementation.x + implementation.width
  const implementationBottom = implementation.y + implementation.height
  const scaleX = implementation.width / source.width
  const scaleY = implementation.height / source.height
  return {
    sizeDelta: {
      width: round(implementation.width - source.width),
      height: round(implementation.height - source.height),
    },
    edgeDelta: {
      left: round(implementation.x - source.x),
      right: round(implementationRight - sourceRight),
      top: round(implementation.y - source.y),
      bottom: round(implementationBottom - sourceBottom),
    },
    scale: {
      x: round(scaleX),
      y: round(scaleY),
      uniformDelta: round(Math.abs(scaleX - scaleY)),
    },
    centerDelta: {
      x: round(implementation.x + implementation.width / 2 - (source.x + source.width / 2)),
      y: round(implementation.y + implementation.height / 2 - (source.y + source.height / 2)),
    },
  }
}

function summarizeWidthBehavior(
  samples: BrowserPreviewLayoutGeometrySample[],
): BrowserPreviewLayoutGeometryWidthBehavior[] {
  const primary = samples.find((sample) => sample.primary)
  if (!primary) return []
  const byRegion = new Map(primary.regions.map((region) => [region.regionID, region]))
  const out: BrowserPreviewLayoutGeometryWidthBehavior[] = []
  for (const sample of samples) {
    if (sample.sampleID === primary.sampleID) continue
    for (const region of sample.regions) {
      const base = byRegion.get(region.regionID)
      if (!base?.borderBox || !region.borderBox) continue
      out.push({
        regionID: region.regionID,
        fromSampleID: primary.sampleID,
        toSampleID: sample.sampleID,
        viewportWidthDelta: sample.viewport.width - primary.viewport.width,
        borderBoxWidthDelta: round(region.borderBox.width - base.borderBox.width),
        viewportWidthRatio: round(sample.viewport.width / primary.viewport.width),
        borderBoxWidthRatio: round(region.borderBox.width / base.borderBox.width),
        leftEdgeDelta: round(region.borderBox.x - base.borderBox.x),
        rightEdgeDelta: round((region.edgeOffsets?.viewportRight ?? 0) - (base.edgeOffsets?.viewportRight ?? 0)),
      })
    }
  }
  return out
}

function summarizeAlignmentGroups(
  samples: BrowserPreviewLayoutGeometrySample[],
  groups: readonly BrowserPreviewLayoutGeometryAlignmentGroup[],
): BrowserPreviewLayoutGeometryAlignmentSummary[] {
  const out: BrowserPreviewLayoutGeometryAlignmentSummary[] = []
  for (const sample of samples) {
    const regions = new Map(sample.regions.map((region) => [region.regionID, region]))
    for (const group of groups) {
      for (const edge of group.edges) {
        const values = group.regionIDs
          .map((regionID) => {
            const value = regionValue(regions.get(regionID), edge)
            return value === undefined ? undefined : { regionID, value }
          })
          .filter((item): item is { regionID: string; value: number } => Boolean(item))
        const missingRegionIDs = group.regionIDs.filter(
          (regionID) => !values.some((value) => value.regionID === regionID),
        )
        if (missingRegionIDs.length > 0) {
          out.push({
            sampleID: sample.sampleID,
            groupID: group.id,
            edge,
            status: "incomplete",
            regionIDs: group.regionIDs,
            missingRegionIDs,
            values,
          })
          continue
        }
        const numeric = values.map((value) => value.value)
        const min = round(Math.min(...numeric))
        const max = round(Math.max(...numeric))
        out.push({
          sampleID: sample.sampleID,
          groupID: group.id,
          edge,
          status: "captured",
          regionIDs: group.regionIDs,
          missingRegionIDs: [],
          values,
          min,
          max,
          spread: round(max - min),
        })
      }
    }
  }
  return out
}

function regionValue(
  region: BrowserPreviewLayoutGeometryRegionSample | undefined,
  edge: BrowserPreviewLayoutGeometryAlignmentEdge,
): number | undefined {
  if (!region || region.status !== "captured" || !region.borderBox) return undefined
  const box = region.borderBox
  switch (edge) {
    case "left":
      return round(box.x)
    case "right":
      return round(box.x + box.width)
    case "top":
      return round(box.y)
    case "bottom":
      return round(box.y + box.height)
    case "center-x":
      return round(box.x + box.width / 2)
    case "center-y":
      return round(box.y + box.height / 2)
    case "width":
      return round(box.width)
    case "height":
      return round(box.height)
  }
}

async function captureBrowserPreviewLayoutGeometryWithSidecar(
  input: AdmittedLayoutInput,
): Promise<{ samples: BrowserPreviewLayoutGeometrySample[]; diagnostics: string[] }> {
  const { target } = input
  const primaryViewport = browserPreviewViewportByID(target.viewports, input.viewportID)
  const launchTimeoutMs = BrowserRuntime.resolveBrowserLaunchTimeoutMs(undefined)
  const navigationTimeoutMs = RUNTIME_CAPTURE_DEFAULTS.wait_timeout_ms
  const primarySample = {
    id: input.viewportID,
    width: primaryViewport.width,
    height: primaryViewport.height,
    primary: true,
  }
  const additionalSamples = input.widthSamples.map((sample) => ({
    id: sample.id,
    width: sample.width,
    height: sample.height ?? primaryViewport.height,
    primary: false,
  }))
  const processIdentity = { taskID: input.taskID, cwd: input.projectRoot }
  const sidecar = await runTaskBrowserNodeSidecar<unknown>(processIdentity, {
    script: BROWSER_PREVIEW_LAYOUT_GEOMETRY_SCRIPT,
    payload: {
      url: target.url,
      route: input.route,
      launchOptions: await sidecarLaunchOptions(processIdentity, launchTimeoutMs),
      navigationTimeoutMs,
      settleMs: RUNTIME_CAPTURE_DEFAULTS.settle_ms,
      samples: [primarySample, ...additionalSamples],
      regions: input.regions,
    },
    inactivityTimeoutMs:
      launchTimeoutMs +
      (1 + input.widthSamples.length) * (navigationTimeoutMs + RUNTIME_CAPTURE_DEFAULTS.settle_ms + 10_000) +
      30_000,
    label: "Browser preview layout geometry diagnostic",
    signal: input.signal,
  }).catch((error) => {
    if (error instanceof BrowserNodeSidecarError) throw error
    throw new Error(error instanceof Error ? error.message : String(error), { cause: error })
  })
  const sidecarResult = LayoutGeometrySidecarResultSchema.parse(sidecar.result)
  if (!sidecarResult.ok) {
    throw new Error(
      `Browser preview layout geometry diagnostic failed: ${sidecarResult.message}${
        sidecarResult.stack ? `\n${sidecarResult.stack}` : ""
      }`,
    )
  }
  if (sidecar.exitCode !== 0) {
    throw new Error(
      `Browser preview layout geometry diagnostic exited with ${sidecar.signal ?? sidecar.exitCode}. ${sidecar.stderr.trim()}`,
    )
  }
  const samples = requireExactLayoutGeometrySidecarSet({
    requestedSamples: [primarySample, ...additionalSamples],
    requestedRegions: input.regions,
    expectedPageURL: new URL(input.route, target.url).toString(),
    samples: sidecarResult.samples,
  })
  return { samples, diagnostics: sidecarResult.diagnostics }
}

function requireExactLayoutGeometrySidecarSet(input: {
  requestedSamples: Array<{ id: string; width: number; height: number; primary: boolean }>
  requestedRegions: BrowserPreviewLayoutGeometryRegion[]
  expectedPageURL: string
  samples: LayoutGeometrySidecarSuccess["samples"]
}): BrowserPreviewLayoutGeometrySample[] {
  const expectedSamples = new Map(input.requestedSamples.map((sample) => [sample.id, sample]))
  const actualSamples = new Set<string>()
  const expectedRegions = new Map(input.requestedRegions.map((region) => [region.regionID, region]))
  for (const sample of input.samples) {
    const expected = expectedSamples.get(sample.sampleID)
    if (!expected) throw new Error(`Unknown Browser Preview layout sample: ${sample.sampleID}`)
    if (actualSamples.has(sample.sampleID))
      throw new Error(`Duplicate Browser Preview layout sample: ${sample.sampleID}`)
    if (
      sample.primary !== expected.primary ||
      sample.viewport.width !== expected.width ||
      sample.viewport.height !== expected.height ||
      sample.page.viewport.width !== expected.width ||
      sample.page.viewport.height !== expected.height
    ) {
      throw new Error(`Browser Preview layout sample does not match its request: ${sample.sampleID}`)
    }
    if (sample.page.url !== input.expectedPageURL) {
      throw new Error(`Browser Preview layout page URL does not match its request: ${sample.sampleID}`)
    }
    const actualRegions = new Set<string>()
    for (const region of sample.regions) {
      const expectedRegion = expectedRegions.get(region.regionID)
      if (!expectedRegion) {
        throw new Error(`Unknown Browser Preview layout region: ${sample.sampleID}/${region.regionID}`)
      }
      if (actualRegions.has(region.regionID)) {
        throw new Error(`Duplicate Browser Preview layout region: ${sample.sampleID}/${region.regionID}`)
      }
      if (
        !isDeepStrictEqual(region.locator, expectedRegion.locator) ||
        !isDeepStrictEqual(region.sourceBBox, expectedRegion.sourceBBox) ||
        !isDeepStrictEqual(region.sourceRefs, expectedRegion.sourceRefs)
      ) {
        throw new Error(
          `Browser Preview layout region does not match its request: ${sample.sampleID}/${region.regionID}`,
        )
      }
      actualRegions.add(region.regionID)
    }
    for (const regionID of expectedRegions.keys()) {
      if (!actualRegions.has(regionID))
        throw new Error(`Missing Browser Preview layout region: ${sample.sampleID}/${regionID}`)
    }
    actualSamples.add(sample.sampleID)
  }
  for (const sampleID of expectedSamples.keys()) {
    if (!actualSamples.has(sampleID)) throw new Error(`Missing Browser Preview layout sample: ${sampleID}`)
  }
  return input.samples
}

function round(value: number): number {
  return Number(value.toFixed(3))
}
