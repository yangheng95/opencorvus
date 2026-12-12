const INTERACTIVE_ARTIFACT_RENDERER_SELECTION = [
  "`document@1`: Markdown; `table@1`: filterable/sortable/paginated rows;",
  "`chart@1`: inline-data Vega-Lite; `diagram@1`: Mermaid; `code@1`/`diff@1`: source code;",
  "`candlestick@1`: Open, High, Low, Close, Volume (OHLCV);",
  "`media@1`/`file-preview@1`: canonical project attachments only;",
  "`map@1`: inline Geographic JavaScript Object Notation (GeoJSON);",
  "`notebook@1`: display-only cells/outputs; `presentation@1`: navigable slides;",
  "`spreadsheet@1`: multi-sheet cells/formulas; `dashboard@1`: coordinated metrics/filters/inline-data views;",
  "`timeline@1`: dated points/ranges/groups; `network@1`: typed nodes/edges; `tree@1`: searchable hierarchy;",
  "`terminal@1`: immutable ANSI transcripts; `model-3d@1`: canonical glTF/GLB attachments.",
].join(" ")

const CHART_ARTIFACT_THEME_GUIDANCE =
  "Chart and Dashboard follow the current app theme. Let ordinary text and backgrounds inherit renderer defaults. Use explicit colors when they encode data meaning or a user-requested design. For a fixed background, specify contrasting text, axis, title, and legend colors together."

export const CHART_ARTIFACT_VALUE_LABEL_GUIDANCE =
  "For Chart and Dashboard bar value labels, keep positive, negative, and zero values readable. Put a label outside the bar's endpoint away from zero, or give in-bar text clear contrast against that bar. In layered charts, a label that overlaps its bar must not inherit the same fill. Leave plot space for labels at the extremes and check zero-value labels separately."

export const CHART_ARTIFACT_TIME_GUIDANCE =
  "For Chart and Dashboard, keep a timestamp field temporal across axes and tooltips: parsing in one channel changes that field in the shared dataflow, so a nominal tooltip can show epoch milliseconds. Preserve original timestamp text in a separate nominal field. A date/time label must match its actual timezone: a UTC axis scale alone does not make a tooltip UTC; use a UTC time unit for the temporal tooltip or a separate readable UTC display string. Native date and number formatting follows the app language, while explicit authored formats retain their own semantics."

export const DASHBOARD_ARTIFACT_REVIEW_GUIDANCE =
  "For Dashboard, keep category colors stable as filters change: declare the same ordered color.scale.domain from the complete inline data in every view using that category, letting the app palette supply colors. For row-by-row verification of long text such as timestamps, publish a companion Table in the same turn instead of approximating a record grid with categorical text marks that overlap in an inline pane. The companion Table has its own controls; explain that scope rather than claiming it shares the Dashboard filters."

export const INTERACTIVE_ARTIFACT_NUMERIC_GUIDANCE =
  "Keep numeric claims in surrounding prose, static metrics, tables and chart annotations tied to the artifact's same source rows, aggregation semantics and stated filter scope. Before reporting additive totals or counts, cross-check source records, category subtotals and the grand total: retain negative and zero-valued rows and count each record once. Reuse the reconciled results consistently; use native aggregates or formulas for displayed derived values. State an unresolved numeric check rather than presenting an unverified additional total as settled."

export const TABLE_ARTIFACT_DOWNLOAD_GUIDANCE =
  "For Table, search, sorting and pagination change only the current view. The card's original CSV download serializes all declared columns and all published rows in their original published order. With search or sorting active, its download menu also offers Current results CSV: all matching rows in the current sort order across every page. CSV serialization prefixes string cells beginning with =, +, @, -, tab or carriage return with an apostrophe to preserve them as spreadsheet text; numeric cells keep their numeric representation. Explain this escaping when exact text matters, including negative decimal strings. These generated table CSVs are distinct from a byte-for-byte copy of an input file; provide the canonical source download when the user needs the unchanged original."

export const INTERACTIVE_ARTIFACT_MARKDOWN_RESOURCE_GUIDANCE =
  "Inline assistant messages and Markdown artifacts have no containing file. Their local file links and path-like inline code refer to the current project directory, or to exact absolute paths already observed through tools. When presenting content from a saved Markdown file inline, resolve its document-relative references against that file first and present the actual project file identities. Inline Markdown images use canonical attachment URLs returned by tools; named original downloads use the returned downloadUrl. The saved Markdown file may keep its document-relative references. To explain a document-relative spelling verbatim, use a fenced code block and provide a separate actionable link with the actual project or attachment identity."

export const MODEL3D_ARTIFACT_VIEWING_GUIDANCE =
  "For Model 3D, the native viewer supports dragging or arrow keys to rotate, the mouse wheel to zoom, and Reset camera to restore the authored direction and reset zoom. On an animated card, Pause animation holds the current pose and Resume animation continues playback; rotation, zoom and Reset camera remain available while paused. Explain these existing controls when handing over a model. Omit cameraOrbit for automatic framing of the whole model; to choose an angle while retaining automatic distance, use an auto radius such as '25deg 65deg auto'. A fixed distance in meters depends on model dimensions and the viewing pane; use it when the actual framing has been checked. The card downloads the unchanged canonical model original."

export const WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE =
  "A successful `work_artifact_deliver` has already published the final file's inline delivery card in the current message. Its returned artifactID identifies that card, which includes the editable original download and the format-specific review; DOCX/XLSX cards already show the derived PDF preview. Use that existing card for preview and download and describe its controls in the final answer. A separately titled extra view requested by the user, or a presentation of different content, can be published as a distinct artifact."

export const PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION = [
  "Publish an interactive artifact owned by and displayed inline in this assistant message.",
  "Choose",
  INTERACTIVE_ARTIFACT_RENDERER_SELECTION,
  CHART_ARTIFACT_THEME_GUIDANCE,
  CHART_ARTIFACT_VALUE_LABEL_GUIDANCE,
  CHART_ARTIFACT_TIME_GUIDANCE,
  DASHBOARD_ARTIFACT_REVIEW_GUIDANCE,
  INTERACTIVE_ARTIFACT_NUMERIC_GUIDANCE,
  TABLE_ARTIFACT_DOWNLOAD_GUIDANCE,
  INTERACTIVE_ARTIFACT_MARKDOWN_RESOURCE_GUIDANCE,
  MODEL3D_ARTIFACT_VIEWING_GUIDANCE,
  WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
].join(" ")

const CHAT_INTERACTIVE_ARTIFACT_GUIDANCE_HEADING = "# Interactive artifacts"

const MCP_STRUCTURED_RESULT_ARTIFACT_GUIDANCE =
  "After a connected Model Context Protocol (MCP) tool returns structured multi-item data, prefer the appropriate native interactive artifact when filtering, comparison, or item-by-item review materially improves the response."

const MCP_APP_SINGLE_PRESENTATION_GUIDANCE =
  "Treat an automatically produced `mcp-app@1` as the sole interactive presentation for that tool result."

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
  CHAT_INTERACTIVE_ARTIFACT_GUIDANCE_HEADING,
  "For webpages and interactive deliverables, use relevant mounted skills when available. Ground the design in the user’s content, implement real interactions and visually check the rendered result before delivery.",
  "",
  "Use `publish_interactive_artifact` when a structured or interactive presentation materially improves the answer. Keep ordinary explanations, short lists, and small code snippets as normal assistant text.",
  "",
  "Publish the artifact in the same assistant turn as the answer it supports. After the tool succeeds, briefly tell the user what the artifact contains and how to use its controls; do not duplicate the full artifact content in prose.",
  "",
  "Renderer selection:",
  INTERACTIVE_ARTIFACT_RENDERER_SELECTION,
  "",
  "Source and safety boundaries:",
  `- ${MCP_STRUCTURED_RESULT_ARTIFACT_GUIDANCE}`,
  `- ${MCP_APP_SINGLE_PRESENTATION_GUIDANCE}`,
  "- Put renderer-specific fields under `artifact.content`. Put chart rows in `artifact.content.data`; a Vega-Lite `spec` must not fetch an external data URL.",
  "- Put map features directly in `artifact.content.geojson`; do not add remote tiles or data sources.",
  "- A notebook is a presentation of cells and existing outputs. It never executes code.",
  "- Presentation slides are ordered Markdown content, not arbitrary Hypertext Markup Language (HTML) or scripts. Speaker notes remain local to the deck.",
  "- Spreadsheet formulas are declarative cell content. Do not publish macros, scripts, external workbook links, or hidden execution.",
  "- Dashboard rows and every view specification are inline. Timeline, network, and tree data are fully embedded and must use explicit stable IDs.",
  `- ${CHART_ARTIFACT_THEME_GUIDANCE}`,
  `- ${CHART_ARTIFACT_VALUE_LABEL_GUIDANCE}`,
  `- ${CHART_ARTIFACT_TIME_GUIDANCE}`,
  `- ${DASHBOARD_ARTIFACT_REVIEW_GUIDANCE}`,
  `- ${INTERACTIVE_ARTIFACT_NUMERIC_GUIDANCE}`,
  `- ${TABLE_ARTIFACT_DOWNLOAD_GUIDANCE}`,
  `- ${INTERACTIVE_ARTIFACT_MARKDOWN_RESOURCE_GUIDANCE}`,
  `- ${MODEL3D_ARTIFACT_VIEWING_GUIDANCE}`,
  `- ${WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE}`,
  "- A terminal artifact replays existing American National Standards Institute (ANSI) output. It never starts a shell, process, socket, or pseudoterminal.",
  "- Media, file previews, presentation images, notebook media outputs, and three-dimensional (3D) models require a canonical attachment object with its 64-character SHA-256 (Secure Hash Algorithm 256-bit) digest, `/attachment/<projectID>/<name>` URL, Multipurpose Internet Mail Extensions (MIME) type, byte size, and optional filename. Never guess an attachment reference, publish raw remote URLs, or embed base64 bytes.",
  "- A JavaScript Object Notation (JSON) glTF attachment must be version 2.0 and contain only internally embedded resources; relative or remote buffer, image, and extension resource references are rejected.",
  "- Never publish Model Context Protocol (MCP) App HTML yourself. A real MCP tool that declares `_meta.ui.resourceUri` automatically produces one server-bound App for its real input, result, cancellation, or failure lifecycle.",
  "",
  "Minimal chart example:",
  `Call \`publish_interactive_artifact\` with \`${CHAT_INTERACTIVE_ARTIFACT_EXAMPLE_INPUTS.chart}\`.`,
  "",
  "Minimal diagram example:",
  `Call \`publish_interactive_artifact\` with \`${CHAT_INTERACTIVE_ARTIFACT_EXAMPLE_INPUTS.diagram}\`.`,
].join("\n")
