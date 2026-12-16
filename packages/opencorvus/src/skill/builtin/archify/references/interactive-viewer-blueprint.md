# Archify Interactive Standalone HTML + SVG Viewer Blueprint

Every standalone `.html` diagram explorer produced by `archify` must be **100% self-contained** (zero external CDN scripts that fail offline) and structured as a precision 3-region engineering workbench.

## 1. Visual Token System (Light & Dark Engineering Blueprints)

Define theme variables on `:root` and `[data-theme="dark"]` so both HTML chrome and inline `<svg>` shapes switch instantaneously:

- **Light (Porcelain Engineering Sheet — default)**:
  - `--bg-canvas: #F6F7F9`, `--bg-grid-dot: #D8DEE9`, `--bg-panel: #FFFFFF`, `--bg-subtle: #EEF1F6`
  - `--ink-primary: #0F172A`, `--ink-secondary: #475569`, `--ink-muted: #64748B`
  - `--border-hairline: #DCE2EC`, `--border-strong: #94A3B8`
  - `--accent-focus: #2563EB`, `--accent-upstream: #0284C7`, `--accent-downstream: #059669`, `--accent-warn: #D97706`
- **Dark (Graphite Precision Blueprint)**:
  - `--bg-canvas: #0B0E14`, `--bg-grid-dot: #1E2638`, `--bg-panel: #121722`, `--bg-subtle: #1A2130`
  - `--ink-primary: #F1F5F9`, `--ink-secondary: #94A3B8`, `--ink-muted: #64748B`
  - `--border-hairline: #232C3F`, `--border-strong: #475569`
  - `--accent-focus: #60A5FA`, `--accent-upstream: #38BDF8`, `--accent-downstream: #34D399`, `--accent-warn: #FBBF24`

## 2. Three-Region Workbench Chrome

1. **Top Command Bar (`52px` fixed height)**:
   - Left: Diagram title, verified baseline badge (e.g. `HEAD` / branch), and perspective tabs (`01 · Topology`, `02 · Sequence`, ...);
   - Center: Live search input (`/` shortcut, clears on `Esc`, matches title, file path, symbol, and edge labels);
   - Right: `Flow Trace` toggle button, zoom controls (`-`, `100%`, `+`, `Fit`), `Theme` toggle, `Export SVG`, and `Export 2x PNG`.
2. **Main Interactive SVG Viewport (`flex: 1`, `overflow: hidden`, dotted architectural background)**:
   - Outer `<svg id="archify-svg">` with `<defs>` markers (crisp `8×6` arrowheads matching stroke colors for neutral, focus, upstream, downstream) and `<g id="viewport-transform" transform="translate(tx, ty) scale(k)">`.
   - Render order inside `<g id="viewport-transform">`:
     1. `<g id="layer-bands">` (swimlane background frames & titles)
     2. `<g id="edges-layer">` (routed paths + animated flow particles)
     3. `<g id="edge-labels-layer">` (pill backplates + crisp monospace/sans labels)
     4. `<g id="nodes-layer">` (interactive `<g class="node-card" tabindex="0" role="button">` cards)
   - Bottom-left floating **Legend & Lineage Key** pill (`Selected`, `Upstream Callers`, `Downstream Effects`, `Sync` vs `Async`).
3. **Right Evidence & Lineage Drawer (`340px–380px` width, collapsible)**:
   - Default state (no node selected): Perspective executive summary, architectural invariants, layer filter chips, and quick clickable "Key Entrypoints / Hot Paths" presets.
   - Selected node state:
     - Node title, kind badge, layer chip, and summary;
     - **Source Evidence Card**: Exact `file:line` path with a working `Copy Path` button (using `navigator.clipboard.writeText` with read-only selection fallback), key exported symbols, and bulleted invariants;
     - **Upstream Incoming (`N`)** & **Downstream Outgoing (`M`)** interactive lists — clicking any neighbor jumps focus smoothly to that node!

## 3. Deterministic Coordinate & Edge Routing Rules (Zero Overlap)

Never guess random `(x, y)` coordinates manually:

1. **Measure Node Width & Height from Text**:
   - Compute width from character widths (`CJK char ≈ 14px`, `ASCII char ≈ 8.2px`, min `210px`, max `290px` with clean 2-line wrap).
   - Fixed predictable card height (`84px–104px`: top badge/kind row + bold title + 2-line muted summary).
2. **Grid / Rank Placement**:
   - Place nodes by `(layerIndex, colIndex)` with generous gutters (`colGap = 56px`, `layerGap = 88px`, `lanePadding = 32px`), centering rows within each swimlane band so vertical flow arrows travel straight or with gentle symmetric bends.
3. **Port Distribution & Smooth Orthogonal / Cubic Routing**:
   - When a node has multiple outgoing bottom edges or incoming top edges, distribute connection ports across `[centerX - span/2 ... centerX + span/2]` sorted by target `x` so edges never share one overlapping vertical stem or cross needlessly.
   - Place edge label pills at `t = 0.5` (or `0.38` / `0.62` for adjacent edges) with an opaque `var(--bg-panel)` rounded `<rect>` behind `<text>` so lines never slice through characters.

## 4. Upstream & Downstream Lineage BFS Algorithm

Implement true multi-hop reachability (or toggleable `1-hop` / `Full Lineage`):

```js
function traceLineage(edges, selectedId) {
  const upstreamNodes = new Set(), downstreamNodes = new Set();
  const upstreamEdges = new Set(), downstreamEdges = new Set();
  const revQueue = [selectedId], fwdQueue = [selectedId];
  while (revQueue.length) {
    const cur = revQueue.shift();
    for (const e of edges) {
      if (e.to === cur && !upstreamEdges.has(e.id)) {
        upstreamEdges.add(e.id);
        if (e.from !== selectedId && !upstreamNodes.has(e.from)) {
          upstreamNodes.add(e.from);
          revQueue.push(e.from);
        }
      }
    }
  }
  while (fwdQueue.length) {
    const cur = fwdQueue.shift();
    for (const e of edges) {
      if (e.from === cur && !downstreamEdges.has(e.id)) {
        downstreamEdges.add(e.id);
        if (e.to !== selectedId && !downstreamNodes.has(e.to)) {
          downstreamNodes.add(e.to);
          fwdQueue.push(e.to);
        }
      }
    }
  }
  return { upstreamNodes, downstreamNodes, upstreamEdges, downstreamEdges };
}
```

## 5. Animated Flow Particles & Crisp Export

- **Flow Particles**: For active edges when `flowTraceEnabled` is `true` (and `!matchMedia('(prefers-reduced-motion: reduce)').matches`), attach an `<animateMotion dur="2.4s" repeatCount="indefinite" rotate="auto"><mpath href="#edge-path-id"/></animateMotion>` glowing `<circle r="3.2"/>` (or CSS `stroke-dashoffset` animation).
- **Standalone SVG & 2x PNG Export**:
  - Clone `<svg>`, set `viewBox` to the full diagram bounding box (`bbox + 48px` margin) with identity `transform="translate(0,0) scale(1)"`, inline computed CSS custom properties so exported files look identical outside the HTML page, strip transient `<animateMotion>` nodes for clean static export, download `.svg` via `Blob`, and rasterize onto an offscreen `2 * width × 2 * height` `<canvas>` (`ctx.scale(2, 2)`) filled with `--bg-canvas` to download a crisp Retina `.png`.
