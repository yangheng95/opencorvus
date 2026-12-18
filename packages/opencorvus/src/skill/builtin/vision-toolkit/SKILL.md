---
name: vision-toolkit
description: Quantitative visual diagnostics, coordinate ruler grounding, palette & WCAG contrast extraction, long-screenshot region reading, and SSIM/pixel-diff verification using `vision_inspect` and `read` (`imageRegion`).
license: MIT
aliases:
  - vision inspect
  - visual diff
  - pixel diff
  - screenshot grounding
  - color palette extractor
  - UI screenshot restoration
  - 视觉工具箱
  - 图像诊断
  - 像素对比
  - 截图坐标定位
  - 色板与对比度提取
auto_detect:
  task_signals:
    has_attachment_image: true
    request_text_any:
      - 像素对比
      - 视觉差异
      - 截图复刻
      - 按图还原
      - 提取色板
      - 提取颜色
      - 对比度检查
      - 坐标网格
      - pixel diff
      - visual diff
      - screenshot clone
      - extract palette
      - contrast audit
      - coordinate grid
priority: 59
required_tools:
  - vision_inspect
  - read
---

# Vision Toolkit — Quantitative Image Diagnostics, Grounding & Visual Diff Loop

Use this Skill whenever working with UI reference screenshots, design mockups, long scrolling captures, chart/diagram images, or before/after visual regression comparisons.

> If `vision_inspect` is missing from the active tools, request it with `capability_search({ queries: ["vision_inspect"] })`.

## Single-Source Tool Division (`vision_inspect` + `read`)

OpenCorvus splits visual engineering cleanly across two complementary tools — never use shell scripts or guesswork when these deterministic native primitives apply:

1. **`vision_inspect({ action: "inspect", filePath, maxColors? })`** — **Quantitative Metadata, Bounds & Palette**:
   - Returns oriented dimensions, `contentBounds` in pixels and `normalized1000` coordinates, `contentPixelRatio`, and a `palette` ranked by frequency. Each entry counts an exact red, green, blue and alpha (RGBA) value. Its `share` is the fraction of visible pixels (alpha at least 16 of 255) with that value. Use `hex` directly in styles. Opaque colors use `#RRGGBB`. For translucent colors, `#RRGGBBAA` already includes the opacity.
   - Bounds include differences in opacity even when the foreground and background have identical colors. If most outer pixels are transparent, bounds follow the visible silhouette. The tool returns null for `contrastVsBackground` and `onBackground` when the background is unknown or translucent.
2. **`vision_inspect({ action: "grid", filePath, gridDivisions? })`** — **Spatial Coordinate Grounding**:
   - The annotated image keeps the oriented original's size. Top and left show normalized coordinates, bottom and right show pixels. Dense marks are thinned to fit. `gridTicks` lists all boundaries from index 0 to `gridDivisions` inclusive. For a crop from columns i to j, use `xPixels[i]` and width `xPixels[j] - xPixels[i]`. Use `yPixels` the same way for rows. Use `normalized1000` for proportional boundaries.
3. **`read({ filePath, imageRegion })`** (or batch `read({ files: [...] })`) — **Precision Cropping & Magnification**
   - For thin marks or exact edges, pass `contentBounds.pixels` directly as `imageRegion`. Its zero-based `{x, y, width, height}` must fit the oriented original. Add integer `zoom` for magnification.
   - For an exact pixel color, use `imageRegion: {x, y, width: 1, height: 1}`. The read receipt includes the measured sRGB color and alpha in `#RRGGBBAA` before zoom. Scripts can read `metadata.imageRegion.pixelRGBA` or the corresponding batch snapshot. Use `files` to sample multiple points on the original. A blended edge can have a different color from the fill.
   - Use `{x1, y1, x2, y2}` in `0..1000` for proportional areas. For a difference, apply `diffRegions[i].pixels` to the reference. If the dimensions differ, use `diffRegions[i].candidatePixels` on the candidate. The same `normalized1000` area covers both but can include extra pixels.
   - Pass `snapshots[i].read` directly to `read` or as a `files` entry to view the measured version after a file changes. For an inspected original in `memory.history_context`, use the corresponding `attachmentRefs[i].read` when provided. Set `imageRegion` on those arguments for a crop. In a comparison, snapshot 0 is the baseline and snapshot 1 is the candidate. The grid and heatmap are separate derived images.
4. **`vision_inspect({ action: "diff", filePath, comparePath, threshold? })`** — **SSIM + Pixel-Diff Heatmap & Changed Regions**:
   - Compares `filePath` (reference) against `comparePath` (candidate). The score can round to 100 even when the images differ. `mismatchedPixels` and `diffRegions` describe red marks on the perceptual heatmap.
   - For equal dimensions, `exactChanges.changedPixels` counts all color and opacity changes, including `unmarkedPixels` missed by the heatmap. Hidden color under two fully transparent pixels is ignored. Inspect both `diffRegions` and `exactChanges.unmarkedRegions`.
   - Each region's `sample` is the largest rectangle where all changed pixels share the same pair of colors. Its zero-based `x`, `y`, `width` and `height` mark the exact patch with the measured `referenceRGBA` and `candidateRGBA` colors in `#RRGGBBAA`. If its area equals `changedPixels`, it covers the whole change in that region. For text and icons, check the measured candidate color against the source before changing a style. Gradients, thin edges and translucent layers can produce blended colors.
   - For neighboring fills, `additionalSamples` can show other uniform color pairs in the same region. Each patch spans at least two rows and columns. Check each candidate color against the code. Samples describe only their measured patches, so use the original crops to check the rest.
   - When present, `rectangles` gives a complete, non-overlapping set of changes for the region, including the sampled area. Apply that set once. The outer `pixels` box can include gaps and unrelated marks.
   - For different sizes, `exactChanges` is null. Use `nativeSamples.regions` to locate fine strokes or color changes that resizing can hide. The tool matches pixel centers in both directions on the original images. `affectedReferencePixels` counts each reference location once. Gradients and normal differences in sampling can produce large regions. Check the original crops with `pixels` and `candidatePixels` before deciding what to change. For omitted regions use `nativeSamples.remainingRegions.bounds`.

---

## Core Visual Workflows

### 1. Screenshot-to-Code / Reference UI Parity Restoration
1. Call `vision_inspect({ action: "inspect", filePath, maxColors: 12 })` on the reference for dimensions and palette colors. The `background` estimate can average several shades. For a small accent or a specific surface, inspect a precise crop from `read` using its returned attachment locator.
2. Call `vision_inspect({ action: "grid", filePath, gridDivisions: 10 })` to map exact layout column proportions (`x1..x2` in `0..1000`) and vertical section rhythm (`y1..y2`).
3. For dense typography, icons, tables, or micro-controls, batch-crop focal regions at `zoom: 2` via `read({ files: [{ filePath, imageRegion: { x1, y1, x2, y2, zoom: 2 } }, ...] })`.
4. After rendering your implementation at the matching viewport (`browser_session` / `browser_observe` with `screenshot: true`), run `vision_inspect({ action: "diff", filePath: referencePath, comparePath: renderedAttachmentUrl })` to inspect `ssimScore`, `diffRegions`, and the heatmap, then zoom into top `diffRegions` and fix layout/color discrepancies.

### 2. Long Scrolling Screenshots & High-Density Diagrams
- Full-page captures (`e.g., 1440×6000`) lose small text if read only as one whole image.
- First call `vision_inspect({ action: "inspect", filePath })` to check exact `width × height`. When `height > 2000`, read overlapping horizontal bands cleanly in one batch call via `read`:
  - e.g., `[{ filePath, imageRegion: { x1: 0, y1: 0, x2: 1000, y2: 280 } }, { filePath, imageRegion: { x1: 0, y1: 250, x2: 1000, y2: 530 } }, ...]`.

### 3. Visual Accessibility & Contrast Audit
- Palette contrast ratios use the swatch composited over white, black or an opaque estimated background. For a Web Content Accessibility Guidelines (WCAG) AA text check, use the actual adjacent colors after compositing. Compare the unrounded ratio against 4.5 for normal text or 3 for large text.
