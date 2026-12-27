import { MAX_VISION_IMAGE_DIMENSION, MAX_VISION_IMAGE_PIXELS } from "@/vision-toolkit/protocol"
import z from "zod"

export const BrowserPreviewViewportID = z.enum(["desktop", "tablet", "mobile"])
export type BrowserPreviewViewportID = z.infer<typeof BrowserPreviewViewportID>

export const BrowserPreviewViewport = z
  .object({
    id: BrowserPreviewViewportID,
    labelKey: z.string(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict()
  .superRefine((viewport, context) => {
    if (
      Math.max(viewport.width, viewport.height) > MAX_VISION_IMAGE_DIMENSION ||
      viewport.width * viewport.height > MAX_VISION_IMAGE_PIXELS
    ) {
      context.addIssue({
        code: "custom",
        message: `Preview viewport exceeds raster limits: ${viewport.width}x${viewport.height}`,
      })
    }
  })
export type BrowserPreviewViewport = z.infer<typeof BrowserPreviewViewport>

export const BrowserPreviewViewportList = BrowserPreviewViewport.array()
  .min(1)
  .max(3)
  .meta({ uniqueItems: true })
  .describe("Non-empty list of unique browser preview viewports (at most one entry per id: desktop, tablet, mobile).")
  .superRefine((viewports, context) => {
    const seen = new Set<BrowserPreviewViewportID>()
    for (const [index, viewport] of viewports.entries()) {
      if (seen.has(viewport.id)) {
        context.addIssue({
          code: "custom",
          path: [index, "id"],
          message: `Duplicate browser preview viewport ID: ${viewport.id}`,
        })
      }
      seen.add(viewport.id)
    }
  })

export class BrowserPreviewViewportNotFoundError extends Error {
  constructor(readonly viewportID: BrowserPreviewViewportID) {
    super(`Browser preview viewport not found on target: ${viewportID}`)
    this.name = "BrowserPreviewViewportNotFoundError"
  }
}

export function normalizeBrowserPreviewViewports(input: readonly BrowserPreviewViewport[]): BrowserPreviewViewport[] {
  return BrowserPreviewViewportList.parse(input)
}

export class UnsupportedPreviewViewportError extends RangeError {
  readonly code = "PREVIEW_VIEWPORT_UNSUPPORTED"
  constructor(readonly viewport: BrowserPreviewViewport) {
    super("Preview viewport exceeds raster limits: " + viewport.width + "x" + viewport.height)
    this.name = "UnsupportedPreviewViewportError"
  }
}

export function browserPreviewViewportByID(
  viewports: readonly BrowserPreviewViewport[],
  id: BrowserPreviewViewportID,
): BrowserPreviewViewport {
  const viewport = viewports.find((item) => item.id === id)
  if (!viewport) throw new BrowserPreviewViewportNotFoundError(id)
  if (Math.max(viewport.width, viewport.height) > MAX_VISION_IMAGE_DIMENSION ||
      viewport.width * viewport.height > MAX_VISION_IMAGE_PIXELS) throw new UnsupportedPreviewViewportError(viewport)
  return viewport
}
