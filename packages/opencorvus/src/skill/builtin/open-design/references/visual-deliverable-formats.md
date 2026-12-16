# Visual Deliverable Formats — Carousels, Showcase Cards & Vector Infographics

Use these specifications when producing multi-slide social/product carousels (e.g., Xiaohongshu / LinkedIn / X launch threads), App Store / feature showcase cards, or standalone infographics and posters.

## 1. Canonical Artboard Dimensions & Safe Zones

Always author each card at fixed logical pixel dimensions and scale the preview wrapper via CSS `transform: scale(...)` so typography, line breaks, and exports remain pixel-identical at every window size:

| Format | Logical Size (`W × H`) | Aspect | Safe Margin | Primary Use Case |
| --- | --- | --- | --- | --- |
| **Portrait Carousel (RED / Social)** | `1080 × 1440` | `3:4` | `72px` sides, `88px` top/bottom | Multi-card knowledge breakdowns, product feature stories, tutorials |
| **Editorial Feed Deck** | `1080 × 1350` | `4:5` | `72px` all sides | Case studies, architecture summaries, executive slides |
| **Widescreen Launch / Showcase** | `1920 × 1080` | `16:9` | `96px` sides, `80px` top/bottom | Hero release cards, keynote visual frames, comparison matrices |
| **Tall Infographic Poster** | `1200 × 2000` (or content-fit) | `3:5` | `80px` all sides | Architecture cheat-sheets, timeline posters, benchmark summaries |

## 2. Multi-Card Carousel Narrative Rhythm (`5–9` Cards)

Structure a carousel as a cohesive visual publication with consistent header/footer running metadata (`Brand / Topic` top-left, `01 / 07` tabular index top-right):

1. **Card 01 — High-Tension Cover**: Unmistakable thesis headline (`64px–84px`, max 3 lines, tight leading `1.12`), 1 concrete proof figure or crisp vector visual anchor (never a wall of body copy on Card 01).
2. **Cards 02..N-1 — One Core Idea Per Card**: Combine ONE visual proof (annotated diagram, mini UI mockup, before/after split, metric chart, or structured comparison table) with at most 3 concise callouts (`26px–30px` body minimum on `1080px`-wide artboards — smaller text becomes unreadable on mobile feeds!).
3. **Card N — Actionable Summary / Checklist**: Scannable takeaway matrix or cheat-sheet card worth bookmarking.

## 3. Reliable Client-Side High-DPI PNG & SVG Export

Avoid external screenshot CDNs (`html2canvas` from remote unpkg links fails offline and corrupts modern CSS):

- **Best Path for Infographics & Posters**: Author each card/poster as **pure semantic `<svg viewBox="0 0 W H">`** (using `<foreignObject>` only when rich wrapped HTML tables are needed, or pure SVG `<text>` / `<tspan>` + geometric vector charts/diagrams). Pure inline `<svg>` serializes cleanly to both `.svg` and `2x` `<canvas>` `.png` offline with zero CORS taint!
- **Interactive Studio Wrapper**:
  - Provide `Grid Overview` (see all cards at once to audit visual rhythm and consistency across the deck) + `Focus Slide` mode (`←` / `→` keyboard navigation) + **`Download Current SVG / PNG`** buttons.
  - Before delivering, inspect every slide in `Grid Overview` in a rendered browser viewport to confirm zero text overflow, consistent baseline margins, and >= 4.5:1 contrast on every card.
