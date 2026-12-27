import { Filesystem } from "@/util/filesystem"
import path from "node:path"
import z from "zod"
import { requireRuntimePackage } from "@/runtime/package-require"
import {
  VisualRegionBindingInputRegionSchema, VisualRegionBoxSchema, type VisualRegionBindingManifest,
} from "./visual-region-binding-schema"

export const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")

export type MaterializedVisualRegionBinding = VisualRegionBindingManifest["regions"][number]
export type SourceImageDimensions = {
  width: number
  height: number
}

export function resolveProjectPath(input: string, label: string, projectRoot: string): string {
  const resolved = path.isAbsolute(input) ? path.resolve(input) : path.resolve(projectRoot, input)
  assertInsideProject(resolved, label, projectRoot)
  return resolved
}

export function manifestStem(input: string): string {
  const basename = path.basename(input, path.extname(input))
  return basename || "visual-region-binding"
}

export function assertBoxInsideImage(
  box: z.infer<typeof VisualRegionBoxSchema>,
  imageWidth: number,
  imageHeight: number,
  regionID: string,
): void {
  if (box.x + box.width > imageWidth || box.y + box.height > imageHeight) {
    throw new Error(
      `VisualRegionBinding bbox for ${regionID} exceeds source image bounds: ` +
        `box=${box.x},${box.y},${box.width},${box.height} image=${imageWidth}x${imageHeight}`,
    )
  }
}

export function assertHorizontalComponentBandCuts(regions: z.infer<typeof VisualRegionBindingInputRegionSchema>[]): void {
  const seenOrders = new Set<number>()
  let previous: z.infer<typeof VisualRegionBindingInputRegionSchema> | undefined
  for (const [index, region] of regions.entries()) {
    const expectedOrder = index + 1
    if (region.source_order !== expectedOrder) {
      throw new Error(
        `horizontal_component_bands requires regions to be submitted in contiguous source_order: ` +
          `expected ${expectedOrder} for ${region.region_id}, got ${region.source_order}`,
      )
    }
    if (seenOrders.has(region.source_order)) {
      throw new Error(`Duplicate horizontal component source_order: ${region.source_order}`)
    }
    seenOrders.add(region.source_order)

    if (previous && region.source_bbox.y < previous.source_bbox.y + previous.source_bbox.height) {
      throw new Error(
        `horizontal_component_bands regions must not vertically overlap: ` +
          `${previous.region_id} order ${previous.source_order} ends at y=${
            previous.source_bbox.y + previous.source_bbox.height
          }, ${region.region_id} order ${region.source_order} starts at y=${region.source_bbox.y}`,
      )
    }
    previous = region
  }
}

export function safePathSegment(input: string): string {
  const value = input
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!value || value === "." || value === "..") throw new Error(`Invalid VisualRegionBinding path segment: ${input}`)
  return value
}

export function cropFileNameFor(
  index: number,
  region: z.infer<typeof VisualRegionBindingInputRegionSchema>,
  sourceDimensions: SourceImageDimensions,
): string {
  const box = region.source_bbox
  const ordinal = String(index + 1).padStart(2, "0")
  return (
    [
      `${ordinal}-${safePathSegment(region.region_id)}`,
      `src${sourceDimensions.width}x${sourceDimensions.height}`,
      `x${box.x}-y${box.y}-w${box.width}-h${box.height}`,
    ].join("__") + ".png"
  )
}

export async function writeBBoxOverlay(input: {
  sourceImagePath: string
  outputPath: string
  sourceDimensions: SourceImageDimensions
  regions: MaterializedVisualRegionBinding[]
}): Promise<void> {
  const overlay = `
    <svg width="${input.sourceDimensions.width}" height="${input.sourceDimensions.height}" xmlns="http://www.w3.org/2000/svg">
      ${input.regions
        .map((region, index) => {
          const box = region.source_bbox
          const color = overlayColor(index)
          const label = `${index + 1}. ${region.region_id} ${box.x},${box.y},${box.width},${box.height}`
          const labelY = Math.max(18, box.y + 18)
          return `
            <rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="none" stroke="${color}" stroke-width="4"/>
            <rect x="${box.x}" y="${Math.max(0, labelY - 16)}" width="${Math.min(input.sourceDimensions.width - box.x, label.length * 7 + 14)}" height="20" fill="${color}" opacity="0.88"/>
            <text x="${box.x + 6}" y="${labelY}" font-family="Arial, sans-serif" font-size="13" font-weight="700" fill="#ffffff">${escapeXml(label)}</text>
          `
        })
        .join("\n")}
    </svg>
  `
  await Filesystem.writeAtomic(
    input.outputPath,
    await sharp(input.sourceImagePath)
      .composite([{ input: Buffer.from(overlay), left: 0, top: 0 }])
      .png()
      .toBuffer(),
  )
}

export async function writeCoordinateOverview(input: {
  sourceImagePath: string
  outputPath: string
  sourceDimensions: SourceImageDimensions
  bandHeight: number
}): Promise<void> {
  const outputWidth = Math.min(900, input.sourceDimensions.width)
  const scale = outputWidth / input.sourceDimensions.width
  const outputHeight = Math.max(1, Math.round(input.sourceDimensions.height * scale))
  const lines: string[] = []
  for (let y = 0, index = 1; y < input.sourceDimensions.height; y += input.bandHeight, index += 1) {
    const scaledY = Math.round(y * scale)
    const scaledHeight = Math.round(Math.min(input.bandHeight, input.sourceDimensions.height - y) * scale)
    const color = overlayColor(index - 1)
    lines.push(
      `<rect x="0" y="${scaledY}" width="${outputWidth}" height="${scaledHeight}" fill="none" stroke="${color}" stroke-width="3"/>`,
      `<rect x="0" y="${Math.max(0, scaledY)}" width="190" height="22" fill="${color}" opacity="0.9"/>`,
      `<text x="8" y="${Math.max(16, scaledY + 16)}" font-family="Arial, sans-serif" font-size="13" font-weight="700" fill="#ffffff">band ${index}: y=${y}</text>`,
    )
  }
  const overlay = `<svg width="${outputWidth}" height="${outputHeight}" xmlns="http://www.w3.org/2000/svg">${lines.join("\n")}</svg>`
  await Filesystem.writeAtomic(
    input.outputPath,
    await sharp(input.sourceImagePath)
      .resize({ width: outputWidth })
      .composite([{ input: Buffer.from(overlay), left: 0, top: 0 }])
      .png()
      .toBuffer(),
  )
}

export async function writeCoordinateBand(input: {
  sourceImagePath: string
  outputPath: string
  sourceDimensions: SourceImageDimensions
  y: number
  height: number
  gridStep: number
}): Promise<void> {
  const crop = await sharp(input.sourceImagePath)
    .extract({ left: 0, top: input.y, width: input.sourceDimensions.width, height: input.height })
    .png()
    .toBuffer()
  const verticalLines: string[] = []
  for (let x = 0; x <= input.sourceDimensions.width; x += input.gridStep) {
    verticalLines.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${input.height}" stroke="#111827" stroke-width="${x % 500 === 0 ? 2 : 1}" opacity="${x % 500 === 0 ? 0.35 : 0.16}"/>`,
      `<text x="${x + 4}" y="18" font-family="Arial, sans-serif" font-size="12" font-weight="700" fill="#111827">x=${x}</text>`,
    )
  }
  const horizontalLines: string[] = []
  for (let offset = 0; offset <= input.height; offset += input.gridStep) {
    const y = input.y + offset
    horizontalLines.push(
      `<line x1="0" y1="${offset}" x2="${input.sourceDimensions.width}" y2="${offset}" stroke="#dc2626" stroke-width="${y % 500 === 0 ? 2 : 1}" opacity="${y % 500 === 0 ? 0.42 : 0.18}"/>`,
      `<rect x="0" y="${Math.max(0, offset - 16)}" width="82" height="18" fill="#dc2626" opacity="0.84"/>`,
      `<text x="6" y="${Math.max(13, offset - 3)}" font-family="Arial, sans-serif" font-size="12" font-weight="700" fill="#ffffff">y=${y}</text>`,
    )
  }
  const header = `<rect x="0" y="0" width="${input.sourceDimensions.width}" height="30" fill="#ffffff" opacity="0.84"/>
    <text x="12" y="21" font-family="Arial, sans-serif" font-size="15" font-weight="700" fill="#111827">absolute screenshot coordinates: src=${input.sourceDimensions.width}x${input.sourceDimensions.height}, band y=${input.y}-${input.y + input.height}</text>`
  const overlay = `<svg width="${input.sourceDimensions.width}" height="${input.height}" xmlns="http://www.w3.org/2000/svg">${verticalLines.join("\n")}${horizontalLines.join("\n")}${header}</svg>`
  await Filesystem.writeAtomic(
    input.outputPath,
    await sharp(crop)
      .composite([{ input: Buffer.from(overlay), left: 0, top: 0 }])
      .png()
      .toBuffer(),
  )
}

export async function writeContactSheet(input: {
  outputPath: string
  cropArtifacts: Array<{ region: MaterializedVisualRegionBinding; cropPath: string }>
}): Promise<void> {
  const columns = 2
  const cellWidth = 440
  const cellHeight = 330
  const labelHeight = 54
  const rows = Math.ceil(input.cropArtifacts.length / columns)
  const composites: Array<{ input: Buffer; left: number; top: number }> = []
  for (const [index, artifact] of input.cropArtifacts.entries()) {
    const column = index % columns
    const row = Math.floor(index / columns)
    const left = column * cellWidth
    const top = row * cellHeight
    const box = artifact.region.source_bbox
    const label = `${index + 1}. ${artifact.region.region_id} | ${box.width}x${box.height} @ ${box.x},${box.y}`
    const labelSvg = `<svg width="${cellWidth}" height="${labelHeight}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#f6f7f9"/>
      <text x="12" y="22" font-family="Arial, sans-serif" font-size="14" font-weight="700" fill="#111827">${escapeXml(label)}</text>
      <text x="12" y="42" font-family="Arial, sans-serif" font-size="12" fill="#4b5563">${escapeXml(artifact.region.viewport)} | ${escapeXml(artifact.region.region_scope.slice(0, 72))}</text>
    </svg>`
    composites.push({ input: Buffer.from(labelSvg), left, top })
    const thumbnail = await sharp(artifact.cropPath)
      .resize({ width: cellWidth - 24, height: cellHeight - labelHeight - 16, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer()
    composites.push({ input: thumbnail, left: left + 12, top: top + labelHeight + 8 })
  }
  await Filesystem.writeAtomic(
    input.outputPath,
    await sharp({
      create: {
        width: columns * cellWidth,
        height: Math.max(cellHeight, rows * cellHeight),
        channels: 4,
        background: "#ffffff",
      },
    })
      .composite(composites)
      .png()
      .toBuffer(),
  )
}

function overlayColor(index: number): string {
  const colors = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#be123c", "#4f46e5"]
  return colors[index % colors.length]!
}

function escapeXml(input: string): string {
  return input.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
}

export function assertInsideProject(targetPath: string, label: string, projectRoot: string): void {
  const root = path.resolve(projectRoot)
  const target = path.resolve(targetPath)
  const relative = path.relative(root, target)
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${label} must stay inside the task primary project directory: ${target}`)
  }
}
