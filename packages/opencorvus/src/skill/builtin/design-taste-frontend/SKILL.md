---
name: design-taste-frontend
description: Apply context-aware visual design intelligence to webpages, dashboards, landing pages, and frontend product redesigns. Commit to a coherent domain aesthetic, consult curated design-system and layout references on demand, eliminate generic AI-template patterns, and verify through real rendered-page inspection.
aliases:
  - frontend design
  - UI/UX design
  - webpage design
  - landing page design
  - dashboard design
  - visual redesign
  - 网页设计
  - 前端设计
  - 前端美化
  - 界面设计
  - 页面重构
auto_detect:
  task_signals:
    request_text_any:
      - 网页
      - 页面设计
      - 前端
      - 官网
      - 落地页
      - 看板
      - 仪表盘
      - 界面重构
      - UI重构
      - webpage
      - landing page
      - frontend
      - dashboard
      - redesign
      - html page
priority: 60
---

# Design Taste for Frontend

Use this Skill to elevate the visual craft, typography, color hierarchy, and spatial rhythm of any webpage, interactive prototype, or frontend product while staying faithful to the user brief and active repository contract. It adapts Leonxlnx's Taste Skill with progressive-disclosure design intelligence inspired by `anthropics/skills` (`frontend-design`) and `ui-ux-pro-max`.

## Progressive Reference Loading

Load supporting references on demand via `skill({ name: "design-taste-frontend", file: "..." })` instead of guessing generic tokens:

- `references/design-systems.md` — Curated domain aesthetic systems (Porcelain Satin Workstation, Editorial Broadsheet, Financial Terminal, Modern Developer SaaS, Warm Craft Studio, Scientific Publication, Dark Telemetry) with exact CSS token palettes and CJK + Latin typography pairings.
- `references/layout-archetypes.md` — Composition grammars beyond generic 3-card grids (Asymmetric Editorial Hero, Hierarchical Bento Grid, Sticky-Visual Split Narrative, 3-Pane Precision Workbench, Scrollytelling Data Story) plus anti-slop rules.
- `references/visual-qa-checklist.md` — Rendered browser pre-flight inspection checklist covering hierarchy, contrast, wrapping, states, and visual sign-off.

## 1. Read the design situation

Before writing markup or CSS, derive a one-sentence design read from the user brief, audience, and existing codebase:

- product or page job and primary audience decision context;
- information density and interaction complexity;
- existing brand, token, component, and asset authority (preserve authoritative tokens/libraries when redesigning an existing app);
- explicit visual references and what each reference may influence;
- greenfield, preserve-redesign, overhaul-redesign, or reference-parity scope.

## 2. Set three contextual dials (1–10)

Record three explicit dials before choosing a design system:

- `DESIGN_VARIANCE`: compositional expressiveness and asymmetry (2–4 for dense workbenches, 6–8 for editorial/showcases);
- `MOTION_INTENSITY`: purposeful transitions and choreography (2–4 for utility tools, 5–7 for launches/stories);
- `VISUAL_DENSITY`: information and control density per viewport (3–5 for reading/marketing, 7–9 for financial/ops workstations).

Load `references/design-systems.md` and select ONE cohesive system matching the brief and dials. Never mix conflicting radius families, icon stroke styles, or drifting accent hues across sections.

## 3. Choose the real foundation

- In an existing repository, inspect `package.json`, tokens, and component primitives first and extend the existing foundation.
- For standalone HTML deliverables or greenfield web apps, also load `web-artifacts-builder` when it is listed in your active `<available_skills>` for production CSS architecture, SVG iconography/data visualization, and interactive state engineering.
- Keep one icon family (crisp 1.5px SVG strokes; never emoji UI chrome) and one component-system authority.

## 4. Commit to recognizable composition

Load `references/layout-archetypes.md` before structuring the page.

- **Typography**: Establish clear scale contrast between display headings, section headings, body copy (`15–16px`, `1.55–1.65` line height), and tabular-numeral metrics (`font-variant-numeric: tabular-nums`). Pair CJK + Latin stacks intentionally (`"PingFang SC"`, `"Noto Serif SC"`, `"Source Han Sans SC"`, `"Inter"`, `"Instrument Serif"`, `"IBM Plex Mono"`).
- **Color & Material**: Build a 4-tier neutral surface ladder (canvas → surface → inset → elevated) plus one primary accent and semantic status hues (`good`, `warn`, `bad`). Avoid gratuitous purple-pink gradients, heavy GPU `backdrop-filter` blur stacks, or muddy borders.
- **Layout Rhythm**: Vary section composition according to information meaning — combine an intentional hero or command bar, asymmetric focal sections, structured comparisons, data-backed visuals, and restrained footers. Use spacing, alignment, and 1px hairlines before wrapping everything in nested boxes.
- **Content Authenticity**: Ground every metric, table row, chart series, and label in the user's real request, project files, or verified research. Never emit placeholder copy (`Lorem ipsum`, `Acme Corp`, `Feature 1/2/3`, fake 99.9% testimonials).

## 5. Complete interaction states & purposeful motion

- Cover resting, hover, active, keyboard focus-visible, selected, disabled, loading, empty, and error states for every interactive control.
- Restrict motion to compositor-friendly `transform` and `opacity`, honor `prefers-reduced-motion`, and never animate perpetual distractions.

## 6. Eliminate AI-slop tells & finish with rendered QA

Before finishing, audit against every tell:

- unrequested neon-purple/cyan gradients or glowing blobs;
- centered heading + 3 identical equal-width icon cards repeated down the page;
- repetitive uppercase eyebrow pills above every section title;
- raw unstyled `<select>` / `<table>` / `<button>` controls or plain text bullet dumps masquerading as a webpage;
- oversized heroes pushing all real value below the fold.

Use `references/visual-qa-checklist.md` to inspect real screenshots of the intended layout. Fix visual and interactive defects and inspect the affected regions again. Respect the user's limits on tools and browser access, and identify any checks still outstanding.
