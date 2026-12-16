# Interactive Multi-Direction Artboard Canvas Blueprint (`*.canvas.html`)

Build a standalone, offline-ready `.canvas.html` design studio whenever exploring multiple UI directions or delivering an interactive design handoff with redline specs.

## 1. Stage Layout & Chrome

Structure the page as a crisp neutral workspace (`#E8EAEE` light / `#0D1017` dark dotted stage) so artboard colors are never distorted by chromatic chrome:

1. **Top Studio Bar (`48px` fixed)**:
   - Left: Project / Screen title + **Direction Quick-Jump Segmented Control** (`All 3 Artboards`, `A · <Name>`, `B · <Name>`, `C · <Name>`).
   - Center: **State Matrix Switcher** (`Populated`, `Empty`, `Loading`, `Error`) + **Theme Toggle** (`Light` / `Dark`).
   - Right: **`Inspect Redlines` Toggle** (`aria-pressed`), Zoom (`-`, `100%`, `+`, `Fit Stage`), and **`Export Tokens CSS`**.
2. **Infinite Pan/Zoom Artboard Stage**:
   - Container `#stage-viewport` (`overflow: hidden`, pointer drag-to-pan when clicking stage background, `Ctrl/Cmd + Wheel` zoom `0.25x`–`2.0x`).
   - Inner `#stage-plane` (`display: flex; gap: 96px; align-items: flex-start; transform-origin: 0 0`).
   - Each artboard frame `<section class="artboard" data-direction="a|b|c">` has:
     - **Artboard Header Above Frame**: Direction ID badge (`A`), aesthetic name, 1-line rationale (who it serves best + key trade-off), and frame pixel dimensions (`1280 × 820`);
     - **Isolated Token Scope**: Scope CSS custom properties per artboard (`[data-direction="a"] { --surface-0: ...; --font-display: ...; --radius-card: ... }`) so all 3 directions coexist on one DOM without CSS variable collision!
     - **Real Interactive Controls Inside Each Artboard**: Tabs, filters, search inputs, segmented toggles, and hover states inside each artboard work normally when `Inspect Redlines` is off.
3. **Right Design Token & Redline Handoff Drawer (`340px`, opens in Inspect Mode or Token View)**:
   - **Token Swatch Table**: Complete color ramp (hex + contrast ratio badge), typography scale (`font-family`, `size`, `line-height`, `letter-spacing`), spacing & radius tokens, and a working **`Copy :root CSS`** button.
   - **Selected Component Spec**: When `Inspect Redlines` is active and the user clicks any `[data-design-part]` element inside an artboard, display:
     - Computed `width × height`, `padding`, `gap`, `border-radius`, `font` shorthand, foreground/background hex + live WCAG contrast ratio (`>= 4.5:1 AA Pass`);
     - Clean, self-contained HTML + CSS snippet for that exact component with a working **`Copy Snippet`** button.

## 2. Live Redline Overlay Mechanics

When `Inspect Redlines` is toggled ON:

- Intercept clicks inside `.artboard` (`event.preventDefault(); event.stopPropagation();`).
- Draw a crisp `1px solid #0071E3` (`#FF3B30` on hover target) selection box and dashed distance guide lines (`top/right/bottom/left` padding or distance to parent/sibling) with `11px` monospace pill callouts (`24px`, `16px`).
- Compute real metrics directly via `getBoundingClientRect()` (divided by current stage zoom `scale`) and `getComputedStyle(el)` so reported pixel dimensions and typography values are **100% truthful to the rendered DOM**, never hardcoded guesses!

## 3. Anti-Slop Differentiation Rules Across Directions A / B / C

Verify before delivery that Directions A, B, and C differ across **at least three structural axes**:

1. **Navigation & Spatial Topology**: e.g., Slim Left Rail + Split Detail vs Top Command Bar + Asymmetric Bento vs Sticky Narrative + Live Inspector.
2. **Typography & Information Density**: e.g., Compact `13px/14px` tabular data density vs Editorial `16px` serif-display contrast vs Modular tactile cards.
3. **Surface & Elevation Language**: e.g., Flat 1px hairline grid (`2px–6px` radius) vs Soft layered porcelain elevation (`14px` outer / `10px` inner concentric radius) vs High-contrast dark terminal telemetry.
