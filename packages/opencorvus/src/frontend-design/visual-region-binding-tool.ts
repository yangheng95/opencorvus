import { Filesystem } from "@/util/filesystem"
import { Identifier } from "@/id/id"
import { tool } from "ai"
import { materializeExactTool } from "@/agent/exact-tool-factory"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { buildMultimodalToolResult } from "@/tool/multimodal-result"
import { browserPreviewRegionIdentityKey } from "@/browser-preview/region-schema"
import {
  VisualRegionBindingInputRegionSchema, VisualRegionBindingManifestSchema, VisualRegionSlicingStrategySchema,
} from "./visual-region-binding-schema"
import {
  sharp, type MaterializedVisualRegionBinding, type SourceImageDimensions, resolveProjectPath, manifestStem,
  assertBoxInsideImage, assertHorizontalComponentBandCuts, safePathSegment, cropFileNameFor, writeBBoxOverlay,
  writeCoordinateOverview, writeCoordinateBand, writeContactSheet, assertInsideProject,
} from "./visual-region-render"

export interface FrontendVisualRegionBindingToolEvent {
  name: "create_visual_region_coordinate_atlas" | "create_visual_region_binding_package"
  status: "started" | "passed" | "failed"
  details?: Record<string, unknown>
}

const VisualRegionBindingInputSchema = z.object({
  sourceImagePath: z
    .string()
    .min(1)
    .describe(
      "Full-page source reference PNG. Use a task-runtime PNG such as webpage-evidence/desktop-reference-full.png.",
    ),
  manifestPath: z
    .string()
    .min(1)
    .optional()
    .describe(
      "VisualRegionBinding manifest output path. Defaults to the isolated invocation directory. Set an explicit project path to export.",
    ),
  packageName: z
    .string()
    .min(1)
    .optional()
    .describe("Artifact package directory name under the task frontend-design runtime package."),
  slicing_strategy: VisualRegionSlicingStrategySchema.describe(
    "Declared crop strategy used to bind bounded visual evidence for projected consumers.",
  ),
  regions: z.array(VisualRegionBindingInputRegionSchema).min(1),
})

const VisualRegionCoordinateAtlasInputSchema = z.object({
  sourceImagePath: z
    .string()
    .min(1)
    .describe("Full-page source reference PNG to annotate with absolute screenshot coordinates."),
  atlasName: z
    .string()
    .min(1)
    .optional()
    .describe("Artifact package directory name under the task frontend-design runtime package."),
  bandHeight: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Height of each vertical coordinate band in source pixels. Default 900."),
  gridStep: z.number().int().positive().optional().describe("Grid spacing in source pixels. Default 100."),
})

type VisualRegionBindingInput = z.infer<typeof VisualRegionBindingInputSchema>
type VisualRegionCoordinateAtlasInput = z.infer<typeof VisualRegionCoordinateAtlasInputSchema>

type MaterializedVisualRegionAtlasImage = {
  kind: "overview" | "band"
  filename: string
  artifact: string
  absolutePath: string
  y?: number
  height?: number
}

type VisualInvocation = { sessionID: string; toolPartID: string }

function visualInvocation(options: unknown): VisualInvocation {
  const meta = (options as { opencorvus?: Partial<VisualInvocation> })?.opencorvus
  if (!meta?.sessionID || !meta.toolPartID) throw new Error("Visual regions require a Session and Tool request Part")
  return { sessionID: meta.sessionID, toolPartID: meta.toolPartID }
}

function invocationDirectory(input: VisualInvocation) {
  return Identifier.deterministic("part", JSON.stringify(["visual-regions", input.sessionID, input.toolPartID]))
}

export function createVisualRegionBindingPackageToolFactory(input: {
  taskID?: string
  onToolEvent?: (event: FrontendVisualRegionBindingToolEvent) => void | Promise<void>
  onToolMaterialized?: (toolID: string) => void
}) {
  const toolFactories = {
    create_visual_region_coordinate_atlas: () =>
      tool({
        description:
          "Create a screenshot coordinate atlas from a real full-page source PNG before authoring VisualRegionBinding bboxes. " +
          "Writes an overview plus vertical band images with absolute x/y grid labels, returns those PNGs as visible tool attachments, and writes an atlas manifest. " +
          "Use the attached atlas images as the visual source for bbox decisions; DOM parent boxes and guessed section containers are not authoritative region cuts.",
        inputSchema: VisualRegionCoordinateAtlasInputSchema,
        execute: async (params, options) => {
          await input.onToolEvent?.({
            name: "create_visual_region_coordinate_atlas",
            status: "started",
            details: { sourceImagePath: params.sourceImagePath },
          })
          try {
            const result = await materializeVisualRegionCoordinateAtlas({
              ...params,
              ...visualInvocation(options),
              taskID: input.taskID,
            })
            await input.onToolEvent?.({
              name: "create_visual_region_coordinate_atlas",
              status: "passed",
              details: {
                manifestPath: result.manifestPath,
                atlasImageCount: result.atlasImages.length,
                sourceImageDimensions: result.sourceImageDimensions,
              },
            })
            const multimodal = await buildFrontendDesignImageResult({
              text: [
                "# Visual region coordinate atlas materialized",
                "",
                `- Manifest: \`${result.manifestPath}\``,
                `- Source PNG: \`${result.sourceImagePath}\``,
                `- Source dimensions: ${result.sourceImageDimensions.width}x${result.sourceImageDimensions.height}`,
                `- Band height: ${result.bandHeight}`,
                `- Grid step: ${result.gridStep}`,
                "",
                "Read the attached atlas images and author VisualRegionBinding bboxes from visible region boundaries. Do not use DOM parent containers as the source of truth for region cuts.",
                "After choosing bboxes, call `create_visual_region_binding_package`, then inspect the returned overlay/contact sheet attachments and rerun if any cut is too broad, duplicated, missing, or visually off-boundary.",
              ].join("\n"),
              images: result.atlasImages.map((artifact) => ({
                path: artifact.absolutePath,
                filename: artifact.filename,
              })),
            })
            return {
              title: "Visual region coordinate atlas materialized",
              output: multimodal.text,
              attachments: multimodal.attachments,
              metadata: result,
            }
          } catch (error) {
            await input.onToolEvent?.({
              name: "create_visual_region_coordinate_atlas",
              status: "failed",
              details: { error: error instanceof Error ? error.message : String(error) },
            })
            throw error
          }
        },
      }),
    create_visual_region_binding_package: () =>
      tool({
        description:
          "Materialize a VisualRegionBinding handoff package from a real source reference PNG and source bboxes. " +
          "Writes real per-region PNG crops, a bbox overlay image, a region contact sheet, and a JSON manifest with source_reference_artifact, source_bbox, viewport, region_scope, crop_intent, target_route, implementation_locator, and component_files. " +
          "Use this after reading a coordinate atlas and authoring bbox JSON from visible region boundaries. Do not use SVG wrappers, screenshot-only HTML, prose-only references, fake crops, DOM parent-container guesses, or uninspected bbox guesses.",
        inputSchema: VisualRegionBindingInputSchema,
        execute: async (params, options) => {
          await input.onToolEvent?.({
            name: "create_visual_region_binding_package",
            status: "started",
            details: { regionCount: params.regions.length },
          })
          try {
            const result = await materializeVisualRegionBindingPackage({
              ...params,
              ...visualInvocation(options),
              taskID: input.taskID,
            })
            await input.onToolEvent?.({
              name: "create_visual_region_binding_package",
              status: "passed",
              details: {
                manifestPath: result.manifestPath,
                cropCount: result.regions.length,
                cropArtifacts: result.regions.map((region) => region.source_reference_artifact),
                bboxOverlayArtifact: result.bboxOverlayArtifact,
                contactSheetArtifact: result.contactSheetArtifact,
              },
            })
            const multimodal = await buildFrontendDesignImageResult({
              text: [
                "# VisualRegionBinding package materialized",
                "",
                `- Manifest: \`${result.manifestPath}\``,
                `- Source PNG: \`${result.sourceImagePath}\``,
                `- Regions: ${result.regions.length}`,
                `- BBox overlay: \`${result.bboxOverlayArtifact}\``,
                `- Contact sheet: \`${result.contactSheetArtifact}\``,
                "",
                "The overlay and contact sheet are attached to this tool result. Inspect them before the visible final message; if any crop boundary is wrong, rerun this tool with corrected bboxes.",
              ].join("\n"),
              images: [
                {
                  path: resolveProjectPath(
                    result.bboxOverlayArtifact,
                    "bboxOverlayArtifact",
                    frontendDesignTaskProjectRoot(input.taskID),
                  ),
                },
                {
                  path: resolveProjectPath(
                    result.contactSheetArtifact,
                    "contactSheetArtifact",
                    frontendDesignTaskProjectRoot(input.taskID),
                  ),
                },
              ],
            })
            return {
              title: "VisualRegionBinding package materialized",
              output: multimodal.text,
              attachments: multimodal.attachments,
              metadata: result,
            }
          } catch (error) {
            await input.onToolEvent?.({
              name: "create_visual_region_binding_package",
              status: "failed",
              details: { error: error instanceof Error ? error.message : String(error) },
            })
            throw error
          }
        },
      }),
  }
  return {
    materializeExact: (toolID: string) => materializeExactTool(toolFactories, toolID, input.onToolMaterialized),
  }
}

async function materializeVisualRegionCoordinateAtlas(
  input: VisualRegionCoordinateAtlasInput & VisualInvocation & { taskID?: string },
): Promise<{
  manifestPath: string
  sourceImagePath: string
  sourceImageDimensions: SourceImageDimensions
  atlasDirectory: string
  bandHeight: number
  gridStep: number
  atlasImages: MaterializedVisualRegionAtlasImage[]
}> {
  if (!input.taskID)
    throw new Error("create_visual_region_coordinate_atlas requires a task-scoped frontend_design taskID")

  const runtime = frontendDesignRuntimeContext(input.taskID)
  const sourceImagePath = resolveProjectPath(input.sourceImagePath, "sourceImagePath", runtime.projectRoot)
  if (path.extname(sourceImagePath).toLowerCase() !== ".png") {
    throw new Error(`VisualRegionBinding source image must be a PNG: ${input.sourceImagePath}`)
  }

  const sourceMeta = await sharp(sourceImagePath).metadata()
  if (!sourceMeta.width || !sourceMeta.height) throw new Error(`Cannot read source PNG dimensions: ${sourceImagePath}`)
  if (sourceMeta.format !== "png")
    throw new Error(`VisualRegionBinding source image must decode as PNG: ${sourceImagePath}`)

  const bandHeight = input.bandHeight ?? 900
  const gridStep = input.gridStep ?? 100
  const atlasName = safePathSegment(input.atlasName ?? "visual-region-coordinate-atlas")
  const atlasDirectory = path.join(
    runtime.paths.absoluteDir,
    "visual-region-atlases",
    invocationDirectory(input),
    atlasName,
  )
  assertInsideProject(atlasDirectory, "atlasDirectory", runtime.projectRoot)
  await fs.mkdir(atlasDirectory, { recursive: true })

  const atlasImages: MaterializedVisualRegionAtlasImage[] = []
  const overviewPath = path.join(atlasDirectory, `overview__src${sourceMeta.width}x${sourceMeta.height}.png`)
  await writeCoordinateOverview({
    sourceImagePath,
    outputPath: overviewPath,
    sourceDimensions: { width: sourceMeta.width, height: sourceMeta.height },
    bandHeight,
  })
  atlasImages.push({
    kind: "overview",
    filename: path.basename(overviewPath),
    artifact: publicPath(overviewPath, runtime.projectRoot),
    absolutePath: overviewPath,
  })

  for (let y = 0, index = 1; y < sourceMeta.height; y += bandHeight, index += 1) {
    const height = Math.min(bandHeight, sourceMeta.height - y)
    const bandPath = path.join(
      atlasDirectory,
      `band-${String(index).padStart(2, "0")}__src${sourceMeta.width}x${sourceMeta.height}__y${y}-h${height}.png`,
    )
    await writeCoordinateBand({
      sourceImagePath,
      outputPath: bandPath,
      sourceDimensions: { width: sourceMeta.width, height: sourceMeta.height },
      y,
      height,
      gridStep,
    })
    atlasImages.push({
      kind: "band",
      filename: path.basename(bandPath),
      artifact: publicPath(bandPath, runtime.projectRoot),
      absolutePath: bandPath,
      y,
      height,
    })
  }

  const manifestPath = path.join(atlasDirectory, "manifest.json")
  const manifest = {
    version: 1,
    purpose: "visual-region-coordinate-atlas",
    generated_at: new Date().toISOString(),
    source_image: publicPath(sourceImagePath, runtime.projectRoot),
    source_image_dimensions: { width: sourceMeta.width, height: sourceMeta.height },
    band_height: bandHeight,
    grid_step: gridStep,
    atlas_directory: publicPath(atlasDirectory, runtime.projectRoot),
    atlas_images: atlasImages.map(({ absolutePath: _absolutePath, ...artifact }) => artifact),
  }
  await Filesystem.writeAtomic(manifestPath, JSON.stringify(manifest, null, 2))

  return {
    manifestPath: publicPath(manifestPath, runtime.projectRoot),
    sourceImagePath: publicPath(sourceImagePath, runtime.projectRoot),
    sourceImageDimensions: { width: sourceMeta.width, height: sourceMeta.height },
    atlasDirectory: publicPath(atlasDirectory, runtime.projectRoot),
    bandHeight,
    gridStep,
    atlasImages,
  }
}

export async function materializeVisualRegionBindingPackage(
  input: VisualRegionBindingInput & VisualInvocation & { taskID?: string },
): Promise<{
  manifestPath: string
  sourceImagePath: string
  sourceImageDimensions: SourceImageDimensions
  slicingStrategy: z.infer<typeof VisualRegionSlicingStrategySchema>
  cropDirectory: string
  bboxOverlayArtifact: string
  contactSheetArtifact: string
  regions: MaterializedVisualRegionBinding[]
}> {
  if (!input.taskID)
    throw new Error("create_visual_region_binding_package requires a task-scoped frontend_design taskID")

  const runtime = frontendDesignRuntimeContext(input.taskID)
  const sourceImagePath = resolveProjectPath(input.sourceImagePath, "sourceImagePath", runtime.projectRoot)
  if (path.extname(sourceImagePath).toLowerCase() !== ".png") {
    throw new Error(`VisualRegionBinding source image must be a PNG: ${input.sourceImagePath}`)
  }

  const sourceMeta = await sharp(sourceImagePath).metadata()
  if (!sourceMeta.width || !sourceMeta.height) throw new Error(`Cannot read source PNG dimensions: ${sourceImagePath}`)
  if (sourceMeta.format !== "png")
    throw new Error(`VisualRegionBinding source image must decode as PNG: ${sourceImagePath}`)

  assertHorizontalComponentBandCuts(input.regions)

  const packageName = safePathSegment(input.packageName ?? manifestStem(input.manifestPath ?? "visual-region-binding"))
  const cropDirectory = path.join(
    runtime.paths.absoluteDir,
    "visual-region-bindings",
    invocationDirectory(input),
    packageName,
  )
  assertInsideProject(cropDirectory, "cropDirectory", runtime.projectRoot)
  await fs.mkdir(cropDirectory, { recursive: true })

  const regions: MaterializedVisualRegionBinding[] = []
  const bindingKeys = new Set<string>()
  const cropArtifacts: Array<{ region: MaterializedVisualRegionBinding; cropPath: string }> = []
  for (const [index, region] of input.regions.entries()) {
    assertBoxInsideImage(region.source_bbox, sourceMeta.width, sourceMeta.height, region.region_id)
    const bindingKey = browserPreviewRegionIdentityKey({ viewport_id: region.viewport, state_id: region.state_id, region_id: region.region_id })
    if (bindingKeys.has(bindingKey)) {
      throw new Error(`Duplicate VisualRegionBinding for viewport, state and region: ${bindingKey}`)
    }
    bindingKeys.add(bindingKey)
    const cropFileName = cropFileNameFor(index, region, { width: sourceMeta.width, height: sourceMeta.height })
    const cropPath = path.join(cropDirectory, cropFileName)
    await Filesystem.writeAtomic(
      cropPath,
      await sharp(sourceImagePath)
        .extract({
          left: region.source_bbox.x,
          top: region.source_bbox.y,
          width: region.source_bbox.width,
          height: region.source_bbox.height,
        })
        .png()
        .toBuffer(),
    )
    const materialized = {
      ...region,
      reference_region_key: bindingKey,
      source_crop_filename: cropFileName,
      source_reference_artifact: publicPath(cropPath, runtime.projectRoot),
    }
    regions.push(materialized)
    cropArtifacts.push({ region: materialized, cropPath })
  }

  const bboxOverlayPath = path.join(cropDirectory, `bbox-overlay__src${sourceMeta.width}x${sourceMeta.height}.png`)
  await writeBBoxOverlay({
    sourceImagePath,
    outputPath: bboxOverlayPath,
    sourceDimensions: { width: sourceMeta.width, height: sourceMeta.height },
    regions,
  })
  const contactSheetPath = path.join(
    cropDirectory,
    `region-contact-sheet__src${sourceMeta.width}x${sourceMeta.height}.png`,
  )
  await writeContactSheet({ outputPath: contactSheetPath, cropArtifacts })

  const manifestPath = input.manifestPath
    ? resolveProjectPath(input.manifestPath, "manifestPath", runtime.projectRoot)
    : path.join(cropDirectory, "manifest.json")
  if (path.extname(manifestPath).toLowerCase() !== ".json") {
    throw new Error(`VisualRegionBinding manifestPath must be a JSON file: ${input.manifestPath}`)
  }
  await fs.mkdir(path.dirname(manifestPath), { recursive: true })
  const manifest = VisualRegionBindingManifestSchema.parse({
    version: 1,
    purpose: "visual-region-binding-package",
    generated_at: new Date().toISOString(),
    manifest_path: publicPath(manifestPath, runtime.projectRoot),
    source_image: publicPath(sourceImagePath, runtime.projectRoot),
    source_image_dimensions: { width: sourceMeta.width, height: sourceMeta.height },
    slicing_strategy: input.slicing_strategy,
    crop_directory: publicPath(cropDirectory, runtime.projectRoot),
    bbox_overlay_artifact: publicPath(bboxOverlayPath, runtime.projectRoot),
    contact_sheet_artifact: publicPath(contactSheetPath, runtime.projectRoot),
    regions,
  })
  await Filesystem.writeAtomic(manifestPath, JSON.stringify(manifest, null, 2))

  return {
    manifestPath: publicPath(manifestPath, runtime.projectRoot),
    sourceImagePath: publicPath(sourceImagePath, runtime.projectRoot),
    sourceImageDimensions: { width: sourceMeta.width, height: sourceMeta.height },
    slicingStrategy: input.slicing_strategy,
    cropDirectory: publicPath(cropDirectory, runtime.projectRoot),
    bboxOverlayArtifact: publicPath(bboxOverlayPath, runtime.projectRoot),
    contactSheetArtifact: publicPath(contactSheetPath, runtime.projectRoot),
    regions,
  }
}

async function buildFrontendDesignImageResult(input: {
  text: string
  images: Array<{ path: string; filename?: string }>
}): Promise<{ text: string; attachments: Array<{ type: "file"; mime: string; url: string; filename?: string }> }> {
  const projectID = Instance.project.id
  return buildMultimodalToolResult({
    projectID,
    text: input.text,
    images: input.images.map((image) => ({ ...image, mime: "image/png" })),
  })
}

function publicPath(input: string, projectRoot: string): string {
  const relative = path.relative(projectRoot, input)
  const value = relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : input
  return value.replaceAll("\\", "/")
}

function frontendDesignTaskProjectRoot(taskID: string | undefined): string {
  if (!taskID) throw new Error("VisualRegionBinding tools require a task-scoped frontend_design taskID")
  return taskPrimaryProjectRoot(taskID, { activeProjectID: Instance.project.id })
}

function frontendDesignRuntimeContext(taskID: string): {
  projectRoot: string
  paths: ReturnType<typeof ProjectRuntimePaths.frontendDesignPaths>
} {
  const projectRoot = frontendDesignTaskProjectRoot(taskID)
  return {
    projectRoot,
    paths: ProjectRuntimePaths.frontendDesignPaths(projectRoot, taskID),
  }
}
