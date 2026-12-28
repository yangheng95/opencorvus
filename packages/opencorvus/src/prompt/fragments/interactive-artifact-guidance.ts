const INTERACTIVE_ARTIFACT_RENDERER_SELECTION =
  "`document@1` (Markdown), `table@1` (filterable/sortable/paginated rows), `chart@1` (inline-data Vega-Lite v6), `diagram@1` (Mermaid), `code@1`/`diff@1` (source), `candlestick@1` (OHLCV), `media@1`/`file-preview@1` (canonical project attachments), `map@1` (inline GeoJSON only, with an application-managed external basemap and offline rendering when unavailable. Never supply remote styles, tiles, scripts, or data), `notebook@1` (display-only cells/outputs, never executes code), `presentation@1` (ordered Markdown slides, no HTML/scripts), `spreadsheet@1` (declarative cells/formulas, no macros/external links), `dashboard@1` (coordinated inline views/filters), `timeline@1`/`network@1`/`tree@1` (inline stable IDs), `terminal@1` (immutable ANSI replay), `model-3d@1` (canonical glTF 2.0/GLB attachments with embedded resources only)."

export const CHART_ARTIFACT_BAR_SPACING_GUIDANCE =
  "For separate categorical bars, omit mark.size and set scale.paddingInner on the categorical axis to preserve gaps after layout."

export const CHART_ARTIFACT_THEME_GUIDANCE =
  "Let Chart/Dashboard text marks, labels and backgrounds inherit the light/dark theme. Reserve fixed colors for data meaning or requested designs with matching foreground and background contrast."

export const CHART_ARTIFACT_VALUE_LABEL_GUIDANCE =
  "Chart/Dashboard bar labels must stay readable across positive, negative, and zero values (place outside bar endpoints away from zero or use contrasting fill; check zero labels separately)."

export const CHART_ARTIFACT_TIME_GUIDANCE =
  "Keep timestamps temporal across axes and tooltips (preserve raw timestamp text in a separate nominal field; use explicit UTC time units or UTC display strings when claiming UTC)."

export const DASHBOARD_ARTIFACT_REVIEW_GUIDANCE =
  "Declare the same ordered `color.scale.domain` across Dashboard views for filter-stable category colors; pair row-level long-text inspection with a separate companion `table@1` (note its independent controls)."

export const INTERACTIVE_ARTIFACT_NUMERIC_GUIDANCE =
  "Reconcile additive totals, category subtotals, negative/zero rows, and filter scopes across prose, tables, and charts before stating totals; flag any unverified derived number."

export const TABLE_ARTIFACT_DOWNLOAD_GUIDANCE =
  "Table original CSV exports all published rows/columns; active search/sort adds Current results CSV. String cells starting with `=`, `+`, `@`, `-`, tab, or CR are apostrophe-prefixed for spreadsheet safety while numbers stay numeric (provide canonical attachment download when exact raw file bytes are needed)."

export const INTERACTIVE_ARTIFACT_MARKDOWN_RESOURCE_GUIDANCE =
  "Resolve saved Markdown document-relative links against that file to project paths or canonical `/attachment/<projectID>/<name>` / `downloadUrl` links when presenting inline."

export const MODEL3D_ARTIFACT_VIEWING_GUIDANCE =
  "Model 3D viewer supports drag/arrow rotate, wheel zoom, Reset camera, and Pause/Resume animation; omit `cameraOrbit` or use `'25deg 65deg auto'` unless fixed meter distance was verified."

export const WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE =
  "A successful `work_artifact_deliver` already publishes the inline delivery card (`artifactID`, editable original download, and DOCX/XLSX PDF preview); reference that card instead of re-publishing duplicate content."

export const PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION = [
  "Publish an inline interactive artifact under `artifact` (`schemaVersion: '1'`, `title`, `content: { renderer, ... }`).",
  "Renderers:",
  INTERACTIVE_ARTIFACT_RENDERER_SELECTION,
  "All data/specs must be inline (never fetch remote URLs or embed base64; media/3D require canonical 64-hex SHA-256 project attachment objects; never author `mcp-app@1` HTML manually).",
  CHART_ARTIFACT_BAR_SPACING_GUIDANCE,
  CHART_ARTIFACT_THEME_GUIDANCE,
  CHART_ARTIFACT_VALUE_LABEL_GUIDANCE,
  CHART_ARTIFACT_TIME_GUIDANCE,
  DASHBOARD_ARTIFACT_REVIEW_GUIDANCE,
  INTERACTIVE_ARTIFACT_NUMERIC_GUIDANCE,
  TABLE_ARTIFACT_DOWNLOAD_GUIDANCE,
  INTERACTIVE_ARTIFACT_MARKDOWN_RESOURCE_GUIDANCE,
  MODEL3D_ARTIFACT_VIEWING_GUIDANCE,
].join(" ")

export const CHAT_INTERACTIVE_ARTIFACT_EXAMPLE_INPUTS = {
  chart: JSON.stringify({
    artifact: {
      schemaVersion: "1",
      title: "Issues by status",
      content: {
        renderer: "chart@1",
        spec: {
          mark: "bar",
          encoding: {
            x: { field: "status", type: "nominal" },
            y: { field: "count", type: "quantitative" },
          },
        },
        data: [
          { status: "Open", count: 8 },
          { status: "Closed", count: 5 },
        ],
      },
    },
  }),
  diagram: JSON.stringify({
    artifact: {
      schemaVersion: "1",
      title: "Request flow",
      content: {
        renderer: "diagram@1",
        source: "flowchart LR\n  User --> Chat\n  Chat --> Tool",
      },
    },
  }),
} as const

export const CHAT_INTERACTIVE_ARTIFACT_GUIDANCE = [
  "# Interactive artifacts",
  "Keep ordinary explanations, short lists, and small code snippets as normal Markdown text. When a structured chart, table, diagram, dashboard, presentation, spreadsheet, timeline, map, or 3D/media preview materially improves inspection, reveal `publish_interactive_artifact` via `capability_search` (if not already in your active tool definitions) and publish it in the same turn, then briefly summarize its controls without duplicating full data in prose.",
  "- After a connected Model Context Protocol (MCP) tool returns structured multi-item data, prefer the appropriate native interactive artifact when filtering, comparison, or item-by-item review materially improves the response.",
  "- Treat an automatically produced `mcp-app@1` as the sole interactive presentation for that tool result.",
].join("\n")
