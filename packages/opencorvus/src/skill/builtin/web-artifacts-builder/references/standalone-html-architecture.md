# Standalone Zero-Build HTML Architecture Blueprint

Use this blueprint when authoring a self-contained `.html` deliverable so it renders instantly offline, feels like an authored studio product, and stays maintainable.

## 1. Document Head & CSS Layer Skeleton

Structure `<style>` with explicit cascade layers so tokens, resets, layout, components, and state overrides never fight each other:

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Meaningful Domain Title</title>
  <style>
    @layer tokens, reset, layout, components, utilities;

    @layer tokens {
      :root {
        /* 4-tier neutral surface ladder */
        --bg-canvas: #f5f5f7;
        --bg-surface: #ffffff;
        --bg-inset: #efeff3;
        --bg-elevated: #ffffff;
        /* Ink hierarchy */
        --ink-strong: #111827;
        --ink-body: #374151;
        --ink-muted: #6b7280;
        /* Hairlines & shadows */
        --border-subtle: rgba(17, 24, 39, 0.08);
        --border-strong: rgba(17, 24, 39, 0.14);
        --shadow-sm: 0 1px 2px rgba(17, 24, 39, 0.05);
        --shadow-md: 0 8px 24px rgba(17, 24, 39, 0.07);
        --shadow-lg: 0 18px 44px rgba(17, 24, 39, 0.12);
        /* Brand & semantic tokens */
        --accent: #0071e3;
        --accent-soft: rgba(0, 113, 227, 0.10);
        --good: #15803d;
        --good-soft: rgba(21, 128, 61, 0.10);
        --warn: #b45309;
        --warn-soft: rgba(180, 83, 9, 0.10);
        --bad: #b91c1c;
        --bad-soft: rgba(185, 28, 28, 0.10);
        /* Concentric radius scale */
        --r-xl: 20px;
        --r-lg: 14px;
        --r-md: 10px;
        --r-sm: 8px;
        --r-pill: 999px;
        /* Typography */
        --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Inter", sans-serif;
        --font-display: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Inter", sans-serif;
        --font-mono: ui-monospace, "SF Mono", "JetBrains Mono", "Cascadia Code", monospace;
      }
    }
  </style>
</head>
```

Adjust the palette and font stack to match the chosen domain system in `design-taste-frontend/references/design-systems.md` (do not hardcode one single palette for every domain).

## 2. Offline-First Resilience Rule

- Never depend on external CDN scripts or fonts to make layout, icons, or charts work — if a font link is optional, always provide high-craft local system/CJK fallback stacks so offline rendering remains razor sharp.
- Render all UI icons as crisp inline `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">` via a small reusable `<symbol>` sprite or JS icon helper.

## 3. Publication-Grade Inline SVG Data Visualization Pattern

When building charts inside standalone HTML without external dependencies:

- Compute explicit SVG `viewBox` dimensions (`width` × `height`), dedicated margins (`top`, `right`, `bottom`, `left`), clean horizontal gridlines (`stroke: var(--border-subtle)`), right-aligned y-axis ticks, and concise x-axis labels (truncate or stagger cleanly when > 8 categories).
- Add a floating HTML tooltip element positioned cleanly near the pointer on `mouseenter`/`mousemove`/`focus`, showing exact category, series name, formatted value, and share/delta.
- Bind chart rendering to a single centralized `state` object so changing a filter pill, date range, search query, or scenario slider re-renders KPI cards, charts, and data tables atomically!

## 4. Clean Single-Source State Pattern

Keep one plain JS state object + pure `render()` pipeline:

```js
const DATA = [/* grounded real records */];
const state = {
  activeTab: "overview",
  category: "all",
  query: "",
  sortBy: "value",
  sortDir: "desc",
  selectedId: null,
};

function filteredRows() { /* deterministic filter + sort */ }
function render() {
  const rows = filteredRows();
  renderKPIs(rows);
  renderCharts(rows);
  renderTable(rows);
  renderDetailDrawer(rows);
}
```

- Escape dynamic text via `textContent` or a strict `escapeHtml()` helper; never interpolate raw strings unsafely.
- Bind keyboard accessibility: `Escape` closes drawers/modals, arrow keys switch tabs (`role="tablist"`), and table sort buttons expose `aria-sort`.

## 5. Print & Export Polish

Include a compact `@media print` block that hides filter/navigation chrome, removes box shadows, prevents cards/charts from splitting mid-box (`break-inside: avoid`), and prints cleanly on A4/Letter paper.
