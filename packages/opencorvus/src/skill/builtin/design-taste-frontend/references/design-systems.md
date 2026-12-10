# Curated Domain Design Systems

Select ONE system that fits the user's domain, audience, and density dials. Adapt accent hues to any explicit brand authority, while keeping the 4-tier neutral surface discipline and optical typography scale intact.

## 1. Porcelain Satin Workstation (Apple-inspired Light Utility / SaaS / AI Harness)
- **Best for**: Productivity tools, workspaces, dashboards, documentation hubs, modern consumer-pro web apps.
- **Surface Ladder**:
  - Canvas/Chrome: `#F5F5F7`
  - Primary Surface: `#FFFFFF`
  - Inset/Recessed: `#EFEFF3`
  - Elevated/Popover: `#FFFFFF` with `0 12px 32px rgba(15, 23, 42, 0.08)` + `1px solid rgba(15, 23, 42, 0.08)`
- **Ink & Accent**:
  - Primary Ink: `#111827` | Secondary: `#4B5563` | Muted: `#6B7280`
  - Accent: `#0071E3` (hover `#005BBF`, soft wash `rgba(0, 113, 227, 0.10)`)
- **Geometry**: Outer panels `16px`, inner cards `12px`, controls `8px–10px`, badges/chips `999px` (concentric radii!). Zero heavy `backdrop-filter` blur passes.
- **Typography**: `-apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Inter", sans-serif`

## 2. Editorial Broadsheet & Research Report (Warm Paper / Magazine / Analysis)
- **Best for**: Market reports, whitepapers, essays, case studies, cultural/editorial landing pages, executive briefings.
- **Surface Ladder**:
  - Canvas: `#FAF8F4` | Surface: `#FFFFFF` | Inset: `#F2EEE6` | Rule: `#E3DDD1`
- **Ink & Accent**:
  - Primary Ink: `#1A1816` | Secondary: `#4F4A42` | Muted: `#7A7368`
  - Accent: `#9A3412` (burnt sienna) or `#1E3A5F` (editorial navy)
- **Geometry**: Crisp `2px–6px` corners, 1px hairline section dividers, generous `64–96px` vertical section cadence, `66ch` optimal reading measure.
- **Typography**:
  - Display: `"Instrument Serif", "Newsreader", "Georgia", "Noto Serif SC", "Songti SC", serif`
  - Body: `"Inter", "PingFang SC", "Noto Sans SC", system-ui, sans-serif`
  - Numbers/Tags: `"IBM Plex Mono", "JetBrains Mono", monospace` with `tabular-nums`

## 3. Institutional Financial & Quantitative Terminal (High-Density Precision)
- **Best for**: Financial models, equity/macro research, portfolio trackers, risk monitors, trading analytics.
- **Surface Ladder (Light Institutional)**:
  - Canvas: `#F4F6F9` | Surface: `#FFFFFF` | Inset: `#EBF0F5` | Hairline: `#D8E0EA`
- **Surface Ladder (Dark Terminal)**:
  - Canvas: `#0B0F17` | Surface: `#111827` | Inset: `#162032` | Hairline: `#22304A`
- **Ink & Semantic Colors**:
  - Accent: `#1D4ED8` (light) / `#60A5FA` (dark)
  - Positive: `#15803D` / `#34D399` | Negative: `#B91C1C` / `#F87171` | Caution: `#B45309` / `#FBBF24`
  - Note regional conventions (in China A-share financial views, verify red-up / green-down when requested).
- **Rules**: Every numeric column MUST be right-aligned with `font-variant-numeric: tabular-nums`, explicit units (`¥M`, `%`, `bps`), compact `36px–40px` row rhythm, and sortable/filterable headers.

## 4. Modern Developer & Infrastructure Precision (Linear / Stripe / Vercel-caliber)
- **Best for**: Developer platforms, API docs, architecture portals, CLI/SDK showcases, observability tools.
- **Surface Ladder (Dark Graphite)**:
  - Canvas: `#0D0E12` | Surface: `#14161D` | Inset: `#1B1E28` | Hairline: `rgba(255, 255, 255, 0.09)`
- **Ink & Accent**:
  - Primary Ink: `#F3F5FA` | Secondary: `#A5AEC2` | Muted: `#6C768D`
  - Accent: `#3B82F6` or `#10B981` (restrained single accent; never rainbow neon glow)
- **Typography**:
  - Display/UI: `"Geist", "Inter", "PingFang SC", sans-serif` with tight `-0.025em` display tracking
  - Code/Metrics: `"JetBrains Mono", "Geist Mono", "Cascadia Code", monospace`

## 5. Warm Craft Studio & Product Showcase (Tactile Minimalism)
- **Best for**: Consumer hardware, architecture/interior studios, culinary/hospitality, luxury portfolios, design brands.
- **Surface Ladder**:
  - Canvas: `#F4F1EA` | Surface: `#FCFBF8` | Inset: `#EAE4D8` | Dark Contrast Band: `#1C1917`
- **Ink & Accent**:
  - Ink: `#1C1917` | Muted: `#6A6258` | Accent: `#2F4F3E` (forest) or `#8C5A3C` (terracotta)
- **Rules**: Generous whitespace, asymmetric 5:7 or 7:5 grids, subtle 1px rules, photographic or crisp geometric visual anchors, zero noisy badges.

## 6. Scientific & Data Story Publication (Nature / Distill / NYT Graphics Craft)
- **Best for**: Research visualizations, benchmark comparisons, interactive explainers, policy/data journalism.
- **Surface Ladder**:
  - Canvas: `#FFFFFF` | Callout/Figure Frame: `#F8FAFC` | Gridline: `#E2E8F0`
- **Data Palette (Colorblind-safe Okabe-Ito / Tableau-inspired)**:
  - `#1F5AA6` (cobalt), `#D95F02` (vermilion), `#1B9E77` (teal), `#7570B3` (slate violet), `#E6AB02` (ochre), `#64748B` (neutral baseline)
- **Rules**: Direct annotation labels on lines/bars where legible, clear subtitle stating units and sample size, source line beneath every chart, interactive hover tooltips and scenario toggles.

## Shared Optical Typography & Spacing Contract

- **Type Scale**:
  - Hero Display: `clamp(2.25rem, 4.2vw, 3.75rem)`, line-height `1.08`, tracking `-0.03em`
  - Section H2: `clamp(1.5rem, 2.4vw, 2.125rem)`, line-height `1.18`, tracking `-0.02em`
  - Card/Subsection H3: `1.125rem–1.25rem`, line-height `1.3`, weight `600`
  - Body: `0.9375rem–1rem` (`15–16px`), line-height `1.6`
  - Caption/Meta: `0.8125rem` (`13px`), line-height `1.45`
- **Spacing Scale**: Strict `4px / 8px / 12px / 16px / 24px / 32px / 48px / 64px / 96px` rhythm.
- **Contrast Floor**: Body text `>= 4.5:1` WCAG AA; large headings & interactive borders `>= 3:1`.
