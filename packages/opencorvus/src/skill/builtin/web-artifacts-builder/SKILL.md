---
name: web-artifacts-builder
description: Build rich, interactive, production-grade standalone HTML webpages and multi-component web applications (dashboards, interactive reports, landing pages, calculators, visualizations, SaaS prototypes). Combines cohesive CSS token systems, crisp inline SVG iconography and data visualization, complete interactive state, accessibility, and real-browser visual self-QA.
aliases:
  - webpage builder
  - html builder
  - interactive webpage
  - web app builder
  - single-file html
  - react webpage
  - 制作网页
  - 生成网页
  - 交互式网页
  - 单文件HTML
  - 网页开发
  - 数据看板网页
auto_detect:
  task_signals:
    request_text_any:
      - 做一个网页
      - 生成网页
      - 制作网页
      - 交互网页
      - 交互式网页
      - html
      - webpage
      - web page
      - landing page
      - interactive dashboard
      - web app
      - 官网
      - 落地页
      - 可视化页面
priority: 62
---

# Web Artifacts Builder

Use this Skill whenever producing a standalone HTML webpage, interactive report, data dashboard, showcase landing page, or multi-component frontend application. It synthesizes best practices from `anthropics/skills` (`web-artifacts-builder` + `frontend-design`) and `vercel-labs/agent-skills` (`web-design-guidelines`) for OpenCorvus.

Load `design-taste-frontend` alongside this Skill for aesthetic direction, domain palettes, and layout archetypes.

## Progressive Reference Loading

Load supporting references on demand via `skill({ name: "web-artifacts-builder", file: "..." })`:

- `references/standalone-html-architecture.md` — Architecture blueprint for self-contained zero-build `.html` deliverables (CSS `@layer` token system, responsive grid/container patterns, crisp inline SVG icon & chart helpers, rich state management, offline resilience, print styling).
- `references/webapp-engineering-standards.md` — Production standards for React/Vite/Tailwind/Solid web apps (accessible headless primitives, compound component composition, semantic landmarks, keyboard navigation, performance, and real-browser visual self-QA).

## 1. Choose the Right Delivery Architecture

Select the cleanest architecture for the user's request — never deliver a half-styled toy HTML skeleton:

1. **Standalone Interactive HTML (`*.html`)** — Default when the user asks for "a webpage", "an interactive report", "a showcase page", "a calculator/tool", or a portable single-file deliverable outside an existing frontend app.
   - Must be **100% self-contained and offline-ready**: inline CSS (`<style>`) with a full design-token system, crisp inline SVG icons and charts (or bundled/gracefully degrading visualization), and clean modular vanilla JS (`<script type="module">` or IIFE) driving genuine interactivity.
   - Load `references/standalone-html-architecture.md`.
   - For copy controls, report success only after `navigator.clipboard.writeText(text)` fulfills. Embedded previews can deny access. If unavailable or rejected, show and select the exact read-only text and explain how to copy it manually in the page language. A legacy `execCommand("copy")` result cannot confirm delivery. Clear stale feedback when the text changes.
2. **Project Web Application (`React` / `Solid` / `Vue` + `Vite` / framework)** — Default when working inside an existing frontend project or when the user asks for a multi-route/full-stack app.
   - Reuse the repository's existing framework, component primitives (Radix / shadcn / Kobalte / Tailwind), and token system.
   - Load `references/webapp-engineering-standards.md`.

### Working from screenshots and existing interfaces

The requested region and reference design take precedence over generic layout defaults. Preserve its hierarchy, density, spacing, labels and control order. Exclude surrounding host controls. Before reusing a shared label, check ambiguous glyphs against repeated occurrences in the original images and the source.

Across images, track each item by identity through reordering. Distinguish focus, selection and unsaved edits from committed values. Implement the transitions between views using the existing data and business rules. Check each state against its own reference.

### Size each region for its content

A wider page can give a control group less space when a second column appears. Use the region's available width after padding, gaps and scrollbars. Let intrinsic sizing or a container query change the arrangement when the longest real label, value and unit no longer fit. Keep comparable values aligned and preserve readable type.

Keep related controls together. Wrap between groups first. If a group itself is too wide, give it a full row, a balanced grid or a stack. When correcting a screenshot, check other instances of the same pattern, including controls inside nested panels.

## 2. Non-Negotiable Craft Floor (Never Ship "Simple / Naive" Pages)

Every webpage produced under this Skill must meet ALL six pillars:

1. **Cohesive Visual Identity**: Define a complete `:root` CSS token system (4-tier surface ladder, ink ramp, single intentional accent, semantic tones, radius scale, shadow scale, typography scale, spacing scale). Support crisp light/dark theming when appropriate for dashboards/tools.
2. **Rich, Domain-Authentic Content & Structure**: For open-ended briefs, aim for 4–6 purposeful sections or coordinated workbench regions with clear hierarchy. Every number, label, and insight must be grounded in the user's data or verified research.
3. **Genuine Interactivity**: Include meaningful interactive controls tailored to the page job — e.g., cross-filtering charts & KPIs, sortable/searchable tables with detail drawers, scenario sliders / live calculators, tabbed views, step-by-step interactive walkthroughs, keyboard shortcuts, or theme/density toggles. Every visible control must work cleanly.
4. **Publication-Grade Data Visualization & SVG Craft**: Never use ASCII bars, ugly raw `<progress>`, or stretched bitmap placeholders. Build clean responsive inline SVG charts (bar, grouped bar, line/area with interactive hover crosshairs & tooltips, donut/ring, sparklines, waterfall, comparison bars) or use a real charting library with explicit axis labels, units, legends, and zero overlapping text.
5. **Crisp Iconography & Micro-Craft**: Use a single consistent `16px–20px` `stroke-width="1.65"` geometric SVG icon set (`viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`). Never sprinkle raw emoji (`🚀`, `🔥`, `💡`, `✅`) as UI chrome.
6. **Accessibility & Viewport Polish**: Semantic HTML landmarks (`<header>`, `<nav>`, `<main>`, `<section>`, `<footer>`), accessible `aria-label` / `aria-pressed` / `aria-selected` states, visible `:focus-visible` rings, `tabular-nums` on every numeric column/KPI, zero horizontal overflow, and clean print layout where relevant.

## 3. Mandatory Visual Self-QA Loop

Respect the user's tool and browser restrictions. Report which checks you could perform and which remain unverified.

1. Open the rendered page in its intended desktop surface. Check the requested widths, including an embedded preview when applicable. Inspect both sides of layout changes that add or remove columns.
2. Inspect the actual rendered screenshot(s) — verify above-the-fold composition, typography scale, alignment, chart legibility, contrast, and zero clipped text.
3. Exercise the interactive controls (filters, tabs, sort headers, modals/drawers, inputs) and inspect the visible results. Check for runtime errors. When permitted in an isolated session, verify the first copy by pasting a distinct, non-sensitive sample into a scratch field. Check the pasted content against the intended value.
4. Fix every visual or functional flaw found and re-inspect before handing off the deliverable.
