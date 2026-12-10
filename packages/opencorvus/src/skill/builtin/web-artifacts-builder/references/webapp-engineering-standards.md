# Production Web Application Engineering Standards

Use these standards when building or refactoring multi-component web applications (React, Solid, Vue, Next.js, Vite + Tailwind + Radix/shadcn/Kobalte).

## 1. Component & Token Architecture
- **Single Source of Tokens**: Keep colors, typography, spacing, radii, and elevation in CSS custom properties (`tokens.css` / Tailwind theme variables). Never scatter arbitrary hex colors or random pixel radii across components.
- **Accessible Headless Primitives**: Use maintained primitives (Radix UI, shadcn/ui, Kobalte, Headless UI) for dialogs, popovers, dropdown menus, tabs, selects, and tooltips instead of fragile hand-rolled `<div>` menus without focus trapping or keyboard support.
- **Compound Composition Over Prop Explosion**: Prefer composable sub-components (`Card.Header`, `Card.Body`, `FilterBar.Item`) over monolithic components with 15 boolean flags.

## 2. Layout Stability & Performance
- Prevent layout shift (CLS): reserve explicit aspect ratios (`aspect-ratio`) or dimensions on media, chart containers, and skeletons.
- Guard every flex/grid text container with `min-width: 0` so long titles, file paths, or CJK/URL strings truncate or wrap cleanly rather than blowing out columns.
- Prefer CSS transitions on `transform`, `opacity`, `background-color`, and `border-color`; avoid animating `width`, `height`, `top`, `left`, or large-area `backdrop-filter: blur(...)` that tank GPU frame rates on laptops.
- Virtualize or paginate tables exceeding ~150 rows.

## 3. Accessibility & Interaction Completeness
- Landmarks: One `<main>`, logical `<h1>`→`<h2>`→`<h3>` heading hierarchy without skipped levels, `<button type="button">` for actions, `<a href>` for navigation.
- Keyboard: Full `Tab` order, visible `:focus-visible` outlines, `Escape` dismissal for overlays, `aria-live="polite"` for async filter counts and status notices.
- States: Every async view handles loading, populated, filtered-empty, and error-with-retry states explicitly.
- Localization & Formatting: Use `Intl.NumberFormat` and `Intl.DateTimeFormat` aligned with the active page locale, with `font-variant-numeric: tabular-nums` on every KPI and table metric.

## 4. Verification Before Delivery
1. Run project typecheck and production build.
2. Start the real dev/preview server and inspect rendered pages in a visible browser at desktop viewport (`1440×900`).
3. Exercise key interactive flows and capture visual evidence confirming layout, contrast, responsiveness, and zero console/network errors.
