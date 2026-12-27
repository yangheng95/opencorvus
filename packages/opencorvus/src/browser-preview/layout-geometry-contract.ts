import z from "zod"
import { BrowserPreviewRegionBox, BrowserPreviewRegionLocator } from "./region-schema"
import { BrowserPreviewViewportID } from "./viewport"

export const BrowserPreviewLayoutGeometryWidthSample = z
  .object({
    id: z.string().min(1),
    width: z.number().int().positive(),
    height: z.number().int().positive().optional(),
  })
  .strict()
export type BrowserPreviewLayoutGeometryWidthSample = z.infer<typeof BrowserPreviewLayoutGeometryWidthSample>

export const BrowserPreviewLayoutGeometryRegion = z
  .object({
    regionID: z.string().min(1),
    locator: BrowserPreviewRegionLocator,
    sourceBBox: BrowserPreviewRegionBox.optional(),
    sourceRefs: z.array(z.string().min(1)).default([]),
  })
  .strict()
export type BrowserPreviewLayoutGeometryRegion = z.infer<typeof BrowserPreviewLayoutGeometryRegion>

export const BrowserPreviewLayoutGeometryAlignmentEdge = z.enum([
  "left",
  "right",
  "top",
  "bottom",
  "center-x",
  "center-y",
  "width",
  "height",
])
export type BrowserPreviewLayoutGeometryAlignmentEdge = z.infer<typeof BrowserPreviewLayoutGeometryAlignmentEdge>

export const BrowserPreviewLayoutGeometryAlignmentGroup = z
  .object({
    id: z.string().min(1),
    regionIDs: z.array(z.string().min(1)).min(2),
    edges: z.array(BrowserPreviewLayoutGeometryAlignmentEdge).min(1),
  })
  .strict()
export type BrowserPreviewLayoutGeometryAlignmentGroup = z.infer<typeof BrowserPreviewLayoutGeometryAlignmentGroup>

export const BrowserPreviewLayoutGeometryDiagnosticRequest = z
  .object({
    targetID: z.string().min(1),
    viewportID: BrowserPreviewViewportID,
    route: z.string().min(1).default("/"),
    regions: BrowserPreviewLayoutGeometryRegion.array().min(1),
    alignmentGroups: BrowserPreviewLayoutGeometryAlignmentGroup.array()
      .default([])
      .describe(
        "Explicit groups of implementation regions that should share page rails, edges, centers, or dimensions. Produces numeric diagnostics only.",
      ),
    widthSamples: BrowserPreviewLayoutGeometryWidthSample.array()
      .default([])
      .describe(
        "Explicit additional desktop width samples for same-component scaling diagnostics. The selected viewport is always captured first.",
      ),
  })
  .strict()
  .superRefine((input, ctx) => {
    const samples = [input.viewportID, ...input.widthSamples.map(sample => sample.id)]
    if (new Set(samples).size !== samples.length)
      ctx.addIssue({ code: "custom", path: ["widthSamples"], message: "Sample IDs must be unique." })
    const regions = new Set(input.regions.map(region => region.regionID))
    if (regions.size !== input.regions.length)
      ctx.addIssue({ code: "custom", path: ["regions"], message: "Region IDs must be unique." })
    const groups = new Set<string>()
    for (const [index, group] of input.alignmentGroups.entries()) {
      const issue = (field: "id" | "regionIDs", message: string) =>
        ctx.addIssue({ code: "custom", path: ["alignmentGroups", index, field], message, params: { reason: "invalid_alignment_group" } })
      if (groups.has(group.id)) issue("id", "Alignment group IDs must be unique.")
      groups.add(group.id)
      if (new Set(group.regionIDs).size !== group.regionIDs.length)
        issue("regionIDs", "Alignment groups must compare distinct regions.")
      for (const id of group.regionIDs)
        if (!regions.has(id)) issue("regionIDs", "Undeclared alignment region: " + id)
    }
  })
export type BrowserPreviewLayoutGeometryDiagnosticRequest = z.infer<
  typeof BrowserPreviewLayoutGeometryDiagnosticRequest
>

type CssSpacingBox = {
  top: number
  right: number
  bottom: number
  left: number
}

type BrowserPreviewLayoutGeometryPage = {
  url: string
  title: string
  viewport: { width: number; height: number }
  scroll: { x: number; y: number }
  root: {
    clientWidth: number
    scrollWidth: number
    offsetWidth: number
    clientHeight: number
    scrollHeight: number
    offsetHeight: number
  }
  body: {
    clientWidth: number
    scrollWidth: number
    offsetWidth: number
    clientHeight: number
    scrollHeight: number
    offsetHeight: number
    margin: CssSpacingBox
  }
  overflow: {
    horizontal: boolean
    vertical: boolean
    overflowX: number
    overflowY: number
  }
}

type BrowserPreviewLayoutGeometryRegionDescriptor = {
  regionID: string
  locator: BrowserPreviewRegionLocator
  sourceBBox?: BrowserPreviewRegionBox
  sourceRefs: string[]
}

export type BrowserPreviewLayoutGeometryRegionSample = BrowserPreviewLayoutGeometryRegionDescriptor &
  (
    | {
        status: "failed"
        reason: string
        borderBox?: never
        viewportBox?: never
        margin?: never
        padding?: never
        gap?: never
        edgeOffsets?: never
        computed?: never
      }
    | {
        status: "captured"
        reason?: never
        borderBox: BrowserPreviewRegionBox
        viewportBox: BrowserPreviewRegionBox
        margin: CssSpacingBox
        padding: CssSpacingBox
        gap: { row: string; column: string }
        edgeOffsets: {
          viewportLeft: number
          viewportRight: number
          viewportTop: number
          viewportBottom: number
          pageLeft: number
          pageRight: number
          pageTop: number
          pageBottom: number
        }
        computed: {
          display: string
          position: string
          boxSizing: string
          width: string
          minWidth: string
          maxWidth: string
          height: string
          minHeight: string
          maxHeight: string
          overflowX: string
          overflowY: string
          transform: string
        }
      }
  ) & { sourceDelta?: BrowserPreviewLayoutGeometrySourceDelta }

export type BrowserPreviewLayoutGeometrySourceDelta = {
  sizeDelta: { width: number; height: number }
  edgeDelta: { left: number; right: number; top: number; bottom: number }
  scale: { x: number; y: number; uniformDelta: number }
  centerDelta: { x: number; y: number }
}

export type BrowserPreviewLayoutGeometryWidthBehavior = {
  regionID: string
  fromSampleID: string
  toSampleID: string
  viewportWidthDelta: number
  borderBoxWidthDelta: number
  viewportWidthRatio: number
  borderBoxWidthRatio?: number
  leftEdgeDelta?: number
  rightEdgeDelta?: number
}

export type BrowserPreviewLayoutGeometryAlignmentSummary = {
  sampleID: string
  groupID: string
  edge: BrowserPreviewLayoutGeometryAlignmentEdge
  status: "captured" | "incomplete"
  regionIDs: string[]
  missingRegionIDs: string[]
  values: Array<{ regionID: string; value: number }>
  min?: number
  max?: number
  spread?: number
}

export type BrowserPreviewLayoutGeometrySample = {
  sampleID: string
  primary: boolean
  viewport: { width: number; height: number }
  page: BrowserPreviewLayoutGeometryPage
  regions: BrowserPreviewLayoutGeometryRegionSample[]
}

export type BrowserPreviewLayoutGeometryResult = {
  operation: "layout-geometry"
  status: "passed" | "failed"
  taskID: string
  targetID: string
  viewportID: BrowserPreviewViewportID
  route: string
  jobID: string
  manifestPath: string
  evidenceID: string
  samples: BrowserPreviewLayoutGeometrySample[]
  widthBehavior: BrowserPreviewLayoutGeometryWidthBehavior[]
  alignmentGroups: BrowserPreviewLayoutGeometryAlignmentSummary[]
  diagnostics: string[]
}

const LayoutGeometryFinite = z.number().finite()
const LayoutGeometrySize = z
  .object({ width: z.number().int().positive(), height: z.number().int().positive() })
  .strict()
const LayoutGeometrySpacing = z
  .object({
    top: LayoutGeometryFinite,
    right: LayoutGeometryFinite,
    bottom: LayoutGeometryFinite,
    left: LayoutGeometryFinite,
  })
  .strict()
const LayoutGeometryPage = z
  .object({
    url: z.string(),
    title: z.string(),
    viewport: LayoutGeometrySize,
    scroll: z.object({ x: LayoutGeometryFinite, y: LayoutGeometryFinite }).strict(),
    root: z
      .object({
        clientWidth: LayoutGeometryFinite,
        scrollWidth: LayoutGeometryFinite,
        offsetWidth: LayoutGeometryFinite,
        clientHeight: LayoutGeometryFinite,
        scrollHeight: LayoutGeometryFinite,
        offsetHeight: LayoutGeometryFinite,
      })
      .strict(),
    body: z
      .object({
        clientWidth: LayoutGeometryFinite,
        scrollWidth: LayoutGeometryFinite,
        offsetWidth: LayoutGeometryFinite,
        clientHeight: LayoutGeometryFinite,
        scrollHeight: LayoutGeometryFinite,
        offsetHeight: LayoutGeometryFinite,
        margin: LayoutGeometrySpacing,
      })
      .strict(),
    overflow: z
      .object({
        horizontal: z.boolean(),
        vertical: z.boolean(),
        overflowX: LayoutGeometryFinite,
        overflowY: LayoutGeometryFinite,
      })
      .strict(),
  })
  .strict()
const LayoutGeometryRegionDescriptor = {
  regionID: z.string().min(1),
  locator: BrowserPreviewRegionLocator,
  sourceBBox: BrowserPreviewRegionBox.optional(),
  sourceRefs: z.array(z.string()),
}
const LayoutGeometryRegionSample = z.discriminatedUnion("status", [
  z.object({ ...LayoutGeometryRegionDescriptor, status: z.literal("failed"), reason: z.string().min(1) }).strict(),
  z
    .object({
      ...LayoutGeometryRegionDescriptor,
      status: z.literal("captured"),
      borderBox: BrowserPreviewRegionBox,
      viewportBox: BrowserPreviewRegionBox,
      margin: LayoutGeometrySpacing,
      padding: LayoutGeometrySpacing,
      gap: z.object({ row: z.string(), column: z.string() }).strict(),
      edgeOffsets: z
        .object({
          viewportLeft: LayoutGeometryFinite,
          viewportRight: LayoutGeometryFinite,
          viewportTop: LayoutGeometryFinite,
          viewportBottom: LayoutGeometryFinite,
          pageLeft: LayoutGeometryFinite,
          pageRight: LayoutGeometryFinite,
          pageTop: LayoutGeometryFinite,
          pageBottom: LayoutGeometryFinite,
        })
        .strict(),
      computed: z
        .object({
          display: z.string(),
          position: z.string(),
          boxSizing: z.string(),
          width: z.string(),
          minWidth: z.string(),
          maxWidth: z.string(),
          height: z.string(),
          minHeight: z.string(),
          maxHeight: z.string(),
          overflowX: z.string(),
          overflowY: z.string(),
          transform: z.string(),
        })
        .strict(),
    })
    .strict(),
])
export const LayoutGeometrySidecarResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      samples: z.array(
        z
          .object({
            sampleID: z.string().min(1),
            primary: z.boolean(),
            viewport: LayoutGeometrySize,
            page: LayoutGeometryPage,
            regions: z.array(LayoutGeometryRegionSample),
          })
          .strict(),
      ),
      diagnostics: z.array(z.string()),
    })
    .strict(),
  z.object({ ok: z.literal(false), message: z.string().min(1), stack: z.string().optional() }).strict(),
])
export type LayoutGeometrySidecarSuccess = Extract<z.infer<typeof LayoutGeometrySidecarResultSchema>, { ok: true }>
