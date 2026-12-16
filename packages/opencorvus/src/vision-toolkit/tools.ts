import { Tool } from "@/tool/tool"
import { VisionInspectParamsSchema } from "./protocol"
import { getVisionToolkitService } from "./service"

export const VisionInspectTool = Tool.define<typeof VisionInspectParamsSchema, Record<string, unknown>>(
  "vision_inspect",
  {
    description:
      "Quantitative raster image diagnostics complementing `read` (`imageRegion`). `inspect` extracts exact pixel dimensions, non-background content bounds (pixels + `0..1000` normalized coordinates for `read.imageRegion`), content density, dominant hex palette, and WCAG 2.1 contrast ratios. `grid` renders a high-contrast `0..1000` + pixel coordinate ruler grid overlay attachment for exact spatial grounding. `diff` compares `filePath` (baseline) vs `comparePath` (candidate) with SSIM + pixelmatch, clustered changed bounding boxes (pixels + `0..1000`), and a diff heatmap attachment.",
    parameters: VisionInspectParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getVisionToolkitService().execute(params, ctx)
    },
  },
)

export const VisionToolkitTools: readonly Tool.Info[] = Object.freeze([VisionInspectTool])
