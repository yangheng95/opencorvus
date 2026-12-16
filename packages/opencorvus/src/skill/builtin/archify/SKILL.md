---
name: archify
description: Turn repository codebases, system designs, Git/PR diffs, or Mermaid drafts into self-contained, interactive standalone HTML architecture and flow explorers with pan/zoom SVG canvases, upstream/downstream dependency tracing, animated flow particles, real file:line evidence drawers, dark/light themes, and crisp SVG/PNG exports.
license: MIT
aliases:
  - architecture diagram
  - system architecture visualizer
  - interactive diagram
  - codebase map
  - dataflow diagram
  - sequence walkthrough
  - PR architecture walkthrough
  - 架构图
  - 交互式架构图
  - 系统拓扑图
  - 调用链可视化
  - 数据流图
  - 代码架构可视化
  - 时序流程图
auto_detect:
  task_signals:
    request_text_any:
      - archify
      - 架构图
      - 系统拓扑
      - 调用链图
      - 数据流图
      - 状态流转图
      - 代码可视化
      - 模块依赖图
      - PR导读图
      - architecture diagram
      - interactive diagram
      - system topology
      - codebase map
      - request lifecycle diagram
      - data lineage diagram
priority: 64
---

# Archify — Interactive Architecture & System Flow Explorer

Use this Skill whenever the user asks to visualize a codebase, explain how a subsystem works visually, map a request/data lifecycle, walk through a Pull Request or diff visually, or upgrade a rough Mermaid sketch into an interactive, publication-grade diagram deliverable.

## Progressive Reference Loading

Load supporting references on demand via `skill({ name: "archify", file: "..." })`:

- `references/diagram-paradigms.md` — 6 canonical visual paradigms (Layered System Topology, Request Lifecycle & Sequence Trace, Data Lineage & Pipeline, Deterministic State Machine, Module Dependency DAG, PR / Diff Impact Walkthrough) with graph JSON contracts and visual encoding rules.
- `references/interactive-viewer-blueprint.md` — Production zero-build standalone `.html` + inline `<svg>` viewer architecture featuring pan/zoom, search & layer filters, upstream/downstream lineage tracing, animated flow particles, right-side `file:line` Code Evidence Drawer, light/dark toggle, layout collision checks, and one-click `.svg` + `2x` `.png` export.

## 1. Choose Delivery Surface Intentionally

- **Quick Inline Chat Diagram** (user only asks for a brief schematic inside chat without saving a file): Use `publish_interactive_artifact` (`diagram@1` or `network@1`) directly.
- **Full Archify Explorer Deliverable** (user asks for an architecture diagram file, interactive system map, codebase visualization, PR visual walkthrough, or exportable SVG/PNG diagram): Author a **100% self-contained standalone `.html` file** following `references/interactive-viewer-blueprint.md`. OpenCorvus's File Editor renders standalone `.html` files live in the workspace preview.

## 2. Ground Every Node & Edge in Verified Evidence

Never invent fictional services, fake filenames, or guessed call arrows when visualizing an existing repository:

1. Use `glob`, `list`, `search_code`, `read`, or `code_intel` (or `bash` `git diff` for PR walkthroughs) to collect real module boundaries, entrypoints, state stores, protocols, and invariants.
2. Bind every repository-backed node and critical edge to exact `evidence` metadata:
   - `file`: workspace-relative path (e.g. `packages/opencorvus/src/runtime/extension-host.ts`);
   - `lines`: 1-based line span (e.g. `L322-L596`);
   - `role`: concise 1-sentence responsibility;
   - `invariants`: key guarantees, failure contracts, or data ownership rules.
3. For greenfield / conceptual system designs (no existing repo), label nodes clearly as `[Proposed]` and bind each node's drawer to concrete interface contracts, protocols, and failure modes.

## 3. Model Structured Graph Data Before Coordinates

Load `references/diagram-paradigms.md` and compile a clean typed `ARCHIFY_MODEL` JSON object inside the HTML `<script>` rather than hand-coding raw tangled `<path d="...">` spaghetti:

- Keep each view focused on **8–28 primary nodes** grouped into **3–6 named layers/lanes**. If a system has 50+ files, organize into **switchable perspective tabs** (e.g., `01 · Macro System Topology`, `02 · Turn Execution Sequence`, `03 · Persistence & Event Flow`) inside the single explorer rather than cramming 60 tiny boxes onto one unreadable canvas.
- Compute deterministic grid/rank coordinates from layer/lane indices and node widths so boxes never overlap, horizontal/vertical gutters stay uniform (`>= 48px` col gap, `>= 64px` layer gap), and edge routing uses clean orthogonal rounded elbows or smooth cubic Bezier curves with explicit port offsets (preventing parallel edges from stacking on the same line).

## 4. Non-Negotiable Interactive Explorer Capabilities

Load `references/interactive-viewer-blueprint.md`. Every standalone Archify `.html` deliverable must provide:

1. **Viewport Pan, Zoom & Fit-to-Screen**: Smooth wheel zoom (`0.35x`–`3.0x` anchored at cursor), drag-to-pan, `+` / `-` / `Fit` toolbar buttons, and keyboard shortcuts (`0` reset, `/` focus search, `Esc` clear selection).
2. **Upstream & Downstream Lineage Tracing**: Clicking any node selects it, opens the **Evidence & Contract Inspector Drawer**, highlights its complete **upstream callers/inputs** (e.g., cobalt/cyan accent) and **downstream callees/effects** (e.g., emerald/amber accent), and dims unrelated nodes/edges to `0.18` opacity so signal paths pop immediately.
3. **Animated Flow Trace Particles**: Toggleable motion particles (`Flow Trace: On/Off`, honoring `prefers-reduced-motion`) gliding along active or selected edges in the exact direction of request/data travel.
4. **Live Search, Layer Chips & Perspective Tabs**: Instant filter/highlight by node title, file path, symbol, or protocol tag; layer toggle chips; and perspective tabs when multiple diagram paradigms are included.
5. **Dual Theme & Crisp Vector/Bitmap Export**: Instant Light (Porcelain Engineering Sheet) / Dark (Graphite Precision Blueprint) toggle updating CSS + SVG variables together, plus working **Export SVG** and **Export 2x PNG** buttons that serialize the clean diagram with embedded styles and resolved colors.

## 5. Layout & Visual Quality Gate

Before finishing:

- Verify zero node-to-node overlap, zero text clipped outside node boxes (measure CJK characters at `~1.0em` width and ASCII at `~0.58em` width + horizontal padding), and edge labels placed on opaque pill backplates clear of node borders.
- Open the generated `.html` in a real rendered browser viewport (`browser_session` / `browser_observe` with `screenshot: true` or `browser_preview_capture`) when available, inspect the rendered layout, click a node to verify lineage highlighting and the evidence drawer, and fix any visual overlap or console error before delivery.
