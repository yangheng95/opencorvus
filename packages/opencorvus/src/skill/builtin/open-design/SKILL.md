---
name: open-design
description: Multi-direction UI/UX artboard canvas and visual deliverable studio. Explore 3 distinct design directions side-by-side on an interactive infinite canvas with CSS redline/token inspection, extract and lock brand specs from screenshots or codebases, and craft exportable multi-card visual carousels, posters, and SVG infographics.
license: MIT
aliases:
  - design canvas
  - open design
  - huashu design
  - multi-variant UI exploration
  - UI redline spec
  - brand spec studio
  - visual carousel builder
  - infographic studio
  - 多方案设计画布
  - 设计探索工作台
  - 三方向UI对比
  - 品牌设计规范提取
  - 走马灯图文卡片
  - 矢量信息图设计
auto_detect:
  task_signals:
    request_text_any:
      - open-design
      - huashu
      - 设计画布
      - 多套设计方案
      - 三个设计方向
      - 几套风格对比
      - 品牌规范提取
      - 视觉走马灯
      - 小红书卡片
      - 信息图海报
      - design canvas
      - design directions
      - artboard comparison
      - UI variants
      - redline spec
      - visual carousel
      - infographic poster
priority: 63
---

# Open Design — Multi-Direction Artboard Canvas & Visual Deliverable Studio

Use this Skill when the user wants **design exploration across multiple visual directions**, a **Figma / Claude-Design-style interactive multi-artboard canvas with token & redline inspection**, **brand specification extraction**, or **structured visual communication assets** (multi-slide social/launch carousels, App Store / product showcase cards, publication infographics, and comparison posters).

> **Single-Source Composition Boundary**:
> - For single-page aesthetic palettes and layout archetypes, consult `design-taste-frontend` as the single palette/typography authority rather than inventing duplicate token tables.
> - For building a single standalone production web app or dashboard, pair with `web-artifacts-builder`.
> - For native editable Office `.pptx` / `.docx` / `.xlsx` files, use `work-artifacts`.

## Progressive Reference Loading

Load supporting references on demand via `skill({ name: "open-design", file: "..." })`:

- `references/artboard-canvas-architecture.md` — Architecture for interactive infinite-canvas `.canvas.html` deliverables hosting 3 distinct design directions + state matrix artboards (`Default`, `Hover/Active`, `Empty`, `Error`, `Dark`), pan/zoom stage, and click-to-inspect **CSS Token & Redline Spec Inspector**.
- `references/visual-deliverable-formats.md` — Exact dimensions, safe-zone grids, typography scales, and client-side PNG/SVG batch export blueprints for multi-card carousels (`3:4` / `4:5` / `16:9`), product launch cards, and vector infographics.

## 1. Brand & Reference Extraction Protocol (`brand-spec`)

Before generating visual directions or assets:

1. **Existing Repository**: Inspect CSS custom properties (`tokens.css`, Tailwind config, theme files) so brand colors, radii, and font stacks remain authoritative.
2. **Reference Screenshot / Image Attachment**: If the user supplies a reference image or brand screenshot and `vision_inspect` is available (reveal via `capability_search` if deferred), call `vision_inspect({ action: "inspect", filePath })` to extract exact pixel dimensions, dominant hex colors, relative luminance, and WCAG contrast ratios, then use `read({ filePath, imageRegion })` on key focal regions instead of guessing hex codes by eye.
3. Freeze the extracted tokens (Surface Ladder, Primary/Secondary Ink, Accent, Semantic Status, Font Pairing, Radius & Spacing Rhythm) in the canvas's `BRAND_SPEC` object (and write `brand-spec.md` only when requested or managing a multi-asset campaign).

## 2. The Three-Direction Exploration Protocol

Whenever the user asks to explore UI directions, redesign a screen with options, or use an open-design canvas:

1. Formulate **3 genuinely distinct directions** — varying **spatial composition, density, and material mood**, NOT just swapping 3 accent hex colors on the exact same wireframe:
   - *Example A — High-Density Precision Workbench*: Tight `4px/8px` grid, tabular metrics strip, split master-detail pane, 1px hairline discipline;
   - *Example B — Editorial Calm & Narrative Hierarchy*: Generous whitespace, asymmetric `7:5` focal composition, high-contrast serif/sans hierarchy, progressive disclosure;
   - *Example C — Tactile Modular Studio*: Concentric rounded Bento surfaces (`16px` → `10px`), interactive command header, visual status micro-charts.
2. Either **present the 3 concise direction briefs first** (when the user asked to align before building) OR **render all 3 live interactive artboards side-by-side on one `.canvas.html` stage** so the user can compare and interact with real working UI immediately!

## 3. Interactive Artboard & Redline Inspector Capabilities

Load `references/artboard-canvas-architecture.md`. Every `.canvas.html` deliverable must provide:

- **Infinite Stage Navigation**: Pan/zoom canvas (`Fit All 3 Directions`, `1:1 100%`, quick jump pills `Direction A / B / C`), plus viewport width switcher (`Desktop 1280` / `Compact 1024` / `Mobile 390` when multi-device comparison is requested).
- **State Matrix Toggle**: Switch artboards across `populated`, `empty`, `loading`, and `error` states so edge cases are designed up front, never left as afterthoughts.
- **Inspect Mode (`Redline & Token Inspector`)**: Toggleable inspector overlay where hovering/clicking any marked UI region (`data-design-part`, `data-tokens`) highlights its bounding box, pixel dimensions, padding/gap callouts, contrast ratio badge, and a one-click **Copy CSS / HTML Snippet** drawer.

## 4. Visual Carousels, Showcase Cards & Vector Infographics

Load `references/visual-deliverable-formats.md` when producing social carousels, launch visuals, or infographics:

- Render every slide/card at exact fixed pixel artboard coordinates (`1080×1440` `3:4`, `1080×1350` `4:5`, or `1920×1080` `16:9`) scaled cleanly via CSS transform inside an interactive **Carousel & Export Studio** HTML page.
- Include working **Export Current Card PNG (2x)** and **Export All Slides** controls powered by inline SVG/Canvas serialization, zero clipped CJK/Latin headlines, and real rendered visual QA before delivery.
