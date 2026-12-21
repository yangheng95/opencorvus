import { WebpageCaptureViewport } from "@opencorvus-ai/plugin"
import path from "node:path"
import {
  type SourceInputProvenance,
  type SourceProjectVisualIteration,
  type SourceBounds,
  type SourceProjectLayoutWidthContract,
} from "./project-model"
import { asRecord, readPositiveInteger } from "./project-values"
import { readJsonOptional } from "./project-files"
import { buildSourceProjectVisualIterationViewports } from "./project-scaffold"
import { asSourceBounds } from "./compiled-assets"

export async function buildSourceProjectVisualIteration(
  webpageEvidenceDir: string,
  provenance: SourceInputProvenance,
): Promise<SourceProjectVisualIteration> {
  const manifest = asRecord(
    await readJsonOptional(path.join(webpageEvidenceDir, "web-clone-source-manifest.json"), provenance),
  )
  const manifestProvenance = asRecord(manifest.provenance)
  const primary = {
    ...WebpageCaptureViewport.parse(manifestProvenance.captureViewport),
    evidenceSource: "capture_viewport" as const,
  }
  const viewportMatrix = buildSourceProjectVisualIterationViewports(primary)
  const layoutWidthContract = await buildSourceProjectLayoutWidthContract({
    webpageEvidenceDir,
    viewportWidth: primary.width,
    referenceImageWidth: readPositiveInteger(asRecord(manifestProvenance.reference).width),
    provenance,
  })
  return {
    evidenceMethod: "task_scoped_preview_screenshots",
    viewportMatrix,
    layoutWidthContract,
    rule: "Use the desktop-reference viewport as the primary inspected preview screenshot for changed regions. Preserve the layout width contract instead of bootstrapping the page into a guessed fixed-width shell.",
  }
}

interface LayoutBoundEvidence {
  nodeId?: string
  tag?: string
  role?: string
  depth?: number
  bounds: SourceBounds
}

async function buildSourceProjectLayoutWidthContract(input: {
  webpageEvidenceDir: string
  viewportWidth: number
  referenceImageWidth?: number
  provenance: SourceInputProvenance
}): Promise<SourceProjectLayoutWidthContract> {
  const [layoutMap, pageIr] = await Promise.all([
    readJsonOptional(path.join(input.webpageEvidenceDir, "source-ir", "layout-map.json"), input.provenance),
    readJsonOptional(path.join(input.webpageEvidenceDir, "page.ir.json"), input.provenance),
  ])
  const bySourceNode = new Map<string, LayoutBoundEvidence>()
  for (const item of [
    ...extractLayoutBoundEvidenceFromLayoutMap(layoutMap),
    ...extractLayoutBoundEvidenceFromPageIr(pageIr),
  ]) {
    // The page tree carries the original depth, which its derived layout map omits.
    if (item.nodeId) bySourceNode.set(item.nodeId, item)
  }
  const candidates = [...bySourceNode.values()].filter((item) => isLayoutWidthCandidate(item))
  const fullWidth = candidates.filter((item) => isFullWidthLayoutBound(item.bounds, input.viewportWidth))
  const centered = candidates.filter((item) => isCenteredLayoutBound(item.bounds, input.viewportWidth))
  const referenceEvidence =
    input.referenceImageWidth === undefined
      ? []
      : Math.abs(input.referenceImageWidth - input.viewportWidth) <= 2
        ? [`reference image width matches captured viewport ${input.viewportWidth}px`]
        : [
            `reference image width ${input.referenceImageWidth}px differs from captured viewport ${input.viewportWidth}px`,
          ]
  const fullWidthEvidence = fullWidth.slice(0, 4).map((item) => formatLayoutBoundEvidence(item))
  const centeredEvidence = centered.slice(0, 4).map((item) => formatLayoutBoundEvidence(item))
  const rootFullWidth = fullWidth.some((item) => /^(?:html|body|main)$/i.test(item.tag ?? ""))
  const sectionFullWidth = fullWidth.some((item) => /^(?:header|footer|nav|section|article)$/i.test(item.tag ?? ""))
  const mode: SourceProjectLayoutWidthContract["mode"] =
    fullWidth.length >= 2 || (rootFullWidth && sectionFullWidth)
      ? "full_width"
      : centered.length >= 2 && fullWidth.length === 0
        ? "centered_container"
        : "unknown"
  const rule =
    mode === "full_width"
      ? "Treat the page canvas and major bands as viewport-width for horizontal width mode only; do not wrap the whole page in a fixed max-width shell. Preserve internal gutters, columns, and cards from region evidence. This width contract does not impose page height, footer y, scrollY, or blank vertical filler."
      : mode === "centered_container"
        ? "Treat the page as a centered content shell for horizontal width mode only; preserve the measured container width and gutters from layout evidence instead of expanding all sections to the viewport. This width contract does not impose page height, footer y, scrollY, or blank vertical filler."
        : "Width mode is not proven by layout-map/page.ir evidence; inspect reference pixels and layout bounds before choosing a page container width. Do not infer page height, footer y, scrollY, or blank vertical filler from this contract."
  return {
    mode,
    viewportWidth: input.viewportWidth,
    referenceImageWidth: input.referenceImageWidth,
    fullWidthElementCount: fullWidth.length,
    centeredElementCount: centered.length,
    evidence: [...referenceEvidence, ...(mode === "centered_container" ? centeredEvidence : fullWidthEvidence)],
    rule,
  }
}

function extractLayoutBoundEvidenceFromLayoutMap(value: unknown): LayoutBoundEvidence[] {
  const elements = Array.isArray(asRecord(value).elements) ? (asRecord(value).elements as unknown[]) : []
  return elements
    .map((item): LayoutBoundEvidence | undefined => {
      const row = asRecord(item)
      const bounds = asSourceBounds(row.bounds)
      if (!bounds) return undefined
      return {
        nodeId: typeof row.nodeId === "string" ? row.nodeId : undefined,
        tag: typeof row.tag === "string" ? row.tag : undefined,
        role: typeof row.role === "string" ? row.role : undefined,
        bounds,
      }
    })
    .filter((item): item is LayoutBoundEvidence => !!item)
}

function extractLayoutBoundEvidenceFromPageIr(value: unknown): LayoutBoundEvidence[] {
  const out: LayoutBoundEvidence[] = []
  function visit(item: unknown, depth: number): void {
    if (!item || typeof item !== "object") return
    const row = item as Record<string, unknown>
    const bounds = asSourceBounds(asRecord(row.layout).bounds)
    if (bounds) {
      out.push({
        nodeId: typeof row.id === "string" ? row.id : undefined,
        tag: typeof row.tag === "string" ? row.tag : undefined,
        role: typeof asRecord(row.layout).role === "string" ? (asRecord(row.layout).role as string) : undefined,
        depth,
        bounds,
      })
    }
    visit(row.root, depth)
    if (Array.isArray(row.children)) {
      for (const child of row.children) visit(child, row.type === "document" ? depth : depth + 1)
    }
  }
  visit(value, 0)
  return out
}

function isLayoutWidthCandidate(item: LayoutBoundEvidence): boolean {
  if (item.depth !== undefined && item.depth > 2) return false
  const tag = (item.tag ?? "").toLowerCase()
  if (/^(html|body|main|header|footer|nav|section|article|aside)$/.test(tag)) return true
  return item.role === "main" || item.role === "banner" || item.role === "contentinfo"
}

function isFullWidthLayoutBound(bounds: SourceBounds, viewportWidth: number): boolean {
  return bounds.x <= 4 && bounds.w >= Math.max(0, viewportWidth - 8)
}

function isCenteredLayoutBound(bounds: SourceBounds, viewportWidth: number): boolean {
  if (bounds.w > viewportWidth * 0.92 || bounds.w < viewportWidth * 0.45) return false
  const expectedX = (viewportWidth - bounds.w) / 2
  return bounds.x >= 8 && Math.abs(bounds.x - expectedX) <= Math.max(24, viewportWidth * 0.04)
}

function formatLayoutBoundEvidence(item: LayoutBoundEvidence): string {
  const label = [item.tag, item.nodeId ? `#${item.nodeId}` : undefined].filter(Boolean).join("")
  return `${label || "element"} x=${item.bounds.x} w=${item.bounds.w}`
}
