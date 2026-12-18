import { Tool } from "@/tool/tool"
import { VisionInspectParamsSchema } from "./protocol"
import { getVisionToolkitService } from "./service"

export const VisionInspectTool = Tool.define<typeof VisionInspectParamsSchema, Record<string, unknown>>(
  "vision_inspect",
  {
    description:
      "Raster diagnostics for `read.imageRegion`. Pass `snapshots[i].read` directly to read or as a files entry to view the exact inspected input (0 for filePath, 1 for comparePath). Set imageRegion to contentBounds.pixels for an exact crop. For diff regions, read pixels from the reference and candidatePixels from a differently sized candidate. normalized1000 covers both. Use `snapshots[i].source.url` for original bytes. `inspect` returns oriented dimensions, content bounds (pixels and `0..1000`), visible and opaque fractions, density, the most frequent visible colors including alpha, and WCAG contrast after compositing over white, black or an opaque estimated background. Use each palette entry's hex (#RRGGBB or #RRGGBBAA) for code. Bounds include changes in opacity. A transparent surround uses the visible silhouette. Background contrast is null for a translucent or unknown background. `grid` returns a same-size coordinate overlay. For each boundary i, use gridTicks.xPixels[i] or yPixels[i] for exact crops and normalized1000[i] for proportional ones. Dense labels are thinned to fit. `diff` compares filePath to comparePath. SSIM and the heatmap are perceptual. diffRegions covers red marks. For equal dimensions, use exactChanges.changedPixels for color and alpha differences, including unmarkedRegions. In each region, sample spans the largest changed rectangle with a uniform pair of #RRGGBBAA colors. Optional additionalSamples show other pairs. Each pair applies only within its patch (x, y, width, height). Raster colors may be blended at edges and in gradients. When present, rectangles cover the entire change set of that region, including the sample. Use each rectangle's referenceRGBA and candidateRGBA. The outer box may have gaps. For different dimensions, nativeSamples.regions locates differences in original pixels, including detail lost to resizing. Resolution alone can change samples. Check both crops before editing. Fully transparent pairs ignore hidden RGB. Each remaining group includes bounds for omitted regions.",
    parameters: VisionInspectParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getVisionToolkitService().execute(params, ctx)
    },
  },
)

export const VisionToolkitTools: readonly Tool.Info[] = Object.freeze([VisionInspectTool])
