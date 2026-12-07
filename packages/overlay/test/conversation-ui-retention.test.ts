import { expect, test } from "bun:test"
import { EditorSelection } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import * as ui from "../src/store/conversation-ui"

const authority = { revision: 701 }
const conversation = () => ui.conversationUiStore.conversations[ui.conversationUiStore.activeKey]!
const owners = [
  {
    name: "diff", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactDiffPosition(id, {
      original: { selection: EditorSelection.single(n), scroll: EditorView.scrollIntoView(n) },
      modified: { selection: EditorSelection.single(n + 1), scroll: EditorView.scrollIntoView(n + 1) },
      lineWrapping: true, scroll: { top: n, left: 0 }, expanded: { original: [n], modified: [n + 1] },
    }, authority),
    read: (id: string) => ui.artifactDiffPosition(id, authority),
    record: () => ui.conversationUiStore.artifactDiffPositions,
  },
  {
    name: "table", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactTableDisplayState(id, { query: `row-${n}`, tablePageIndex: n }, authority),
    read: (id: string) => ui.artifactTableDisplayState(id, authority),
    record: () => ui.conversationUiStore.artifactTableDisplays,
  },
  {
    name: "pdf", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactPdfView(id, { page: n + 1, zoomIntent: "page", rotation: 90 }, authority),
    read: (id: string) => ui.artifactPdfView(id, authority),
    record: () => ui.conversationUiStore.artifactPdfViews,
  },
  {
    name: "code", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactCodeSource(id, "published", `edited-${n}`, authority),
    read: (id: string) => ui.artifactCodeSource(id, "published", authority),
    record: () => ui.conversationUiStore.artifactCodeReaders,
  },
  {
    name: "workbook", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactSpreadsheetSnapshot(id, JSON.stringify({ id, revision: n }), authority),
    read: (id: string) => ui.artifactSpreadsheetSnapshot(id, authority),
    record: () => ui.conversationUiStore.artifactSpreadsheetDrafts,
  },
  {
    name: "presentation", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactPresentationPosition(id, { indices: { h: 1, v: 0 }, notesVisible: true, notesScrollTop: n }, authority),
    read: (id: string) => ui.artifactPresentationPosition(id, authority),
    record: () => ui.conversationUiStore.artifactPresentationPositions,
  },
  {
    name: "timeline", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactTimelinePosition(id, { window: { start: n, end: n + 60_000 }, selection: [`item-${n}`] }, authority),
    read: (id: string) => ui.artifactTimelinePosition(id, authority),
    record: () => ui.conversationUiStore.artifactTimelinePositions,
  },
  {
    name: "terminal", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactTerminalPosition(id, { columns: 120, rows: 24, line: n, following: n === 999 }, authority),
    read: (id: string) => ui.artifactTerminalPosition(id, authority),
    record: () => ui.conversationUiStore.artifactTerminalPositions,
  },
  {
    name: "media", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactMediaPosition(id, n, authority),
    read: (id: string) => ui.artifactMediaPosition(id, authority),
    record: () => ui.conversationUiStore.artifactMediaPositions,
  },
  {
    name: "candlestick", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactCandlestickPosition(id, { from: n - 0.25, to: n + 48.75 }, authority),
    read: (id: string) => ui.artifactCandlestickPosition(id, authority),
    record: () => ui.conversationUiStore.artifactCandlestickPositions,
  },
  {
    name: "card", bound: 200,
    write: (id: string, n: number) => ui.setCardExpanded(id, n === 999),
    read: (id: string) => ui.cardExpanded(id, false),
    record: () => conversation().expandedCards,
  },
  {
    name: "disclosure", bound: 200,
    write: (id: string, n: number) => ui.setConversationDisclosureExpanded(id, n === 999),
    read: (id: string) => ui.conversationDisclosureExpanded(id, false),
    record: () => conversation().expandedDisclosures,
  },
  {
    name: "source", bound: 200,
    write: (id: string, n: number) => ui.setSourceExcerptReadingPosition(id, { top: n }),
    read: (id: string) => ui.sourceExcerptReadingPosition(id),
    record: () => conversation().sourceExcerptPositions,
  },
  {
    name: "tool", bound: 200,
    write: (id: string, n: number) => ui.setToolPayloadDisplayState(id, { limit: n }),
    read: (id: string) => ui.toolPayloadDisplayState(id),
    record: () => conversation().toolPayloadDisplays,
  },
  {
    name: "artifact", bound: 200,
    write: (id: string, n: number) => ui.setConversationArtifactDisplayState(id, { query: `query-${n}` }),
    read: (id: string) => ui.conversationArtifactDisplayState(id),
    record: () => conversation().artifactDisplays,
  },
  {
    name: "side", bound: 200,
    write: (id: string, n: number) => ui.setSideChatReadingPosition(id, { top: n, following: false }),
    read: (id: string) => ui.sideChatReadingPosition(id),
    record: () => conversation().sideChatReadingPositions,
  },
  {
    name: "main", bound: 50,
    write: (id: string, n: number) => ui.setMainReadingPosition(id, { top: n, following: false, viewportWidth: 1280 }),
    read: (id: string) => ui.mainReadingPosition(id),
    record: () => ui.conversationUiStore.mainReadingPositions,
  },
]

for (const owner of owners) {
  test(`${owner.name} retains refreshed values and unchanged-value refreshes within its existing bound`, () => {
    ui.loadConversationUiStateForSource({ kind: "session", id: `retention-${owner.name}` }, authority)
    const id = (n: number) => `${owner.name}-${n}`
    for (let n = 0; n < owner.bound; n++) owner.write(id(n), n)
    owner.write(id(0), 999)
    const refreshed = owner.read(id(0))
    owner.write(id(owner.bound), owner.bound)
    expect(owner.read(id(0))).toEqual(refreshed)
    const unchanged = owner.read(id(2))
    owner.write(id(2), 2)
    owner.write(id(owner.bound + 1), owner.bound + 1)
    expect(owner.read(id(2))).toEqual(unchanged)
    expect(owner.read(id(0))).toEqual(refreshed)
    const expected = [
      ...Array.from({ length: owner.bound - 4 }, (_, n) => id(n + 4)),
      id(0), id(owner.bound), id(2), id(owner.bound + 1),
    ]
    expect(Object.keys(owner.record())).toEqual(owner.scoped
      ? expected.map((key) => JSON.stringify([authority.revision, key]))
      : expected)
  })
}

test("retired timeline windows and selections retain their complete canonical reader and authority identity", () => {
  const first = { window: { start: 1797577170000, end: 1797577230000 }, selection: ["ops-06-handoff"] }
  const second = { window: { start: 1796612400000, end: 1796616000000 }, selection: ["ops-01-prep"] }
  const other = { window: { start: 1797000000000, end: 1797010000000 }, selection: [] }
  ui.setArtifactTimelinePosition("timeline-canonical-one", first, { revision: 801 })
  ui.setArtifactTimelinePosition("timeline-canonical-two", second, { revision: 801 })
  ui.setArtifactTimelinePosition("timeline-canonical-one", other, { revision: 802 })
  expect(ui.artifactTimelinePosition("timeline-canonical-one", { revision: 801 })).toEqual(first)
  expect(ui.artifactTimelinePosition("timeline-canonical-two", { revision: 801 })).toEqual(second)
  expect(ui.artifactTimelinePosition("timeline-canonical-one", { revision: 802 })).toEqual(other)
})

test("retired media seconds retain fractions and explicit beginning by canonical reader and authority", () => {
  const first = JSON.stringify(["artifact-reader", "interactive", "audio-session", "publication-A"])
  const second = JSON.stringify(["artifact-reader", "interactive", "audio-session", "publication-B"])
  const video = JSON.stringify(["artifact-reader", "interactive", "video-session", "publication-A"])
  ui.setArtifactMediaPosition(first, 10.943963, { revision: 1201 })
  ui.setArtifactMediaPosition(second, 21.028362, { revision: 1201 })
  ui.setArtifactMediaPosition(first, 4.25, { revision: 1202 })
  ui.setArtifactMediaPosition(video, 10.849236, { revision: 1201 })
  ui.loadConversationUiStateForSource({ kind: "session", id: "another-audio-project" }, { revision: 1201 })
  ui.clearConversationUiState()
  expect([
    ui.artifactMediaPosition(first, { revision: 1201 }),
    ui.artifactMediaPosition(second, { revision: 1201 }),
    ui.artifactMediaPosition(first, { revision: 1202 }),
    ui.artifactMediaPosition(video, { revision: 1201 }),
  ]).toEqual([10.943963, 21.028362, 4.25, 10.849236])
  ui.setArtifactMediaPosition(first, 0, { revision: 1201 })
  ui.setArtifactMediaPosition(video, 30, { revision: 1201 })
  expect([
    ui.artifactMediaPosition(first, { revision: 1201 }),
    ui.artifactMediaPosition(second, { revision: 1201 }),
    ui.artifactMediaPosition(first, { revision: 1202 }),
    ui.artifactMediaPosition(video, { revision: 1201 }),
  ]).toEqual([0, 21.028362, 4.25, 30])
})

test("retired transcripts retain native geometry, logical row and bottom intent by reader and authority", () => {
  const id = JSON.stringify(["artifact-reader", "interactive", "session-log", "publication-one"])
  const otherID = JSON.stringify(["artifact-reader", "interactive", "session-log", "publication-two"])
  const first = { columns: 136, rows: 28, line: 74, following: false }
  const second = { columns: 88, rows: 20, line: 168, following: true }
  const other = { columns: 120, rows: 25, line: 12, following: false }
  ui.setArtifactTerminalPosition(id, first, { revision: 1101 })
  ui.setArtifactTerminalPosition(otherID, second, { revision: 1101 })
  ui.setArtifactTerminalPosition(id, other, { revision: 1102 })
  ui.loadConversationUiStateForSource({ kind: "session", id: "another-log-conversation" }, { revision: 1101 })
  ui.clearConversationUiState()
  expect([
    ui.artifactTerminalPosition(id, { revision: 1101 }),
    ui.artifactTerminalPosition(otherID, { revision: 1101 }),
    ui.artifactTerminalPosition(id, { revision: 1102 }),
  ]).toEqual([first, second, other])
  const updated = { columns: 96, rows: 32, line: 176, following: true }
  ui.setArtifactTerminalPosition(id, updated, { revision: 1101 })
  expect([
    ui.artifactTerminalPosition(id, { revision: 1101 }),
    ui.artifactTerminalPosition(otherID, { revision: 1101 }),
    ui.artifactTerminalPosition(id, { revision: 1102 }),
  ]).toEqual([updated, second, other])
})

test("PDF views retain page, zoom, rotation and explicit find intent by canonical reader and authority", () => {
  const id = JSON.stringify(["artifact-reader", "interactive", "session-pdf", "publication-one"])
  const otherID = JSON.stringify(["artifact-reader", "interactive", "session-pdf", "publication-two"])
  const first = { page: 5, zoomIntent: "page" as const, rotation: 90,
    find: { open: true, query: "cafe", caseSensitive: false, entireWord: true, matchDiacritics: true } }
  const second = { page: 4, zoomIntent: 1.25, rotation: 0,
    find: { open: true, query: "gear", caseSensitive: true, entireWord: false, matchDiacritics: false } }
  const otherAuthority = { page: 2, zoomIntent: 2.5, rotation: 270,
    find: { open: true, query: "Café", caseSensitive: true, entireWord: true, matchDiacritics: true } }
  ui.setArtifactPdfView(id, first, { revision: 1001 })
  ui.setArtifactPdfView(otherID, second, { revision: 1001 })
  ui.setArtifactPdfView(id, otherAuthority, { revision: 1002 })
  ui.loadConversationUiStateForSource({ kind: "session", id: "pdf-another-conversation" }, { revision: 1001 })
  ui.clearConversationUiState()
  expect([
    ui.artifactPdfView(id, { revision: 1001 }),
    ui.artifactPdfView(otherID, { revision: 1001 }),
    ui.artifactPdfView(id, { revision: 1002 }),
  ]).toEqual([first, second, otherAuthority])
  const updated = { page: 4, zoomIntent: 0.75, rotation: 180,
    find: { open: false, query: "", caseSensitive: false, entireWord: true, matchDiacritics: true } }
  ui.setArtifactPdfView(id, updated, { revision: 1001 })
  expect([
    ui.artifactPdfView(id, { revision: 1001 }),
    ui.artifactPdfView(otherID, { revision: 1001 }),
    ui.artifactPdfView(id, { revision: 1002 }),
  ]).toEqual([updated, second, otherAuthority])
})

test("retired interval windows preserve fractional extrapolation, reader and authority identity, and the latest explicit fit", () => {
  const first = { from: -4.25, to: 43.75 }
  const second = { from: 35.125, to: 82.625 }
  const other = { from: 12.5, to: 27.5 }
  const fitted = { from: -0.5, to: 95.5 }
  ui.setArtifactCandlestickPosition("interval-one", first, { revision: 901 })
  ui.setArtifactCandlestickPosition("interval-two", second, { revision: 901 })
  ui.setArtifactCandlestickPosition("interval-one", other, { revision: 902 })
  expect([
    ui.artifactCandlestickPosition("interval-one", { revision: 901 }),
    ui.artifactCandlestickPosition("interval-two", { revision: 901 }),
    ui.artifactCandlestickPosition("interval-one", { revision: 902 }),
  ]).toEqual([first, second, other])
  ui.setArtifactCandlestickPosition("interval-one", fitted, { revision: 901 })
  expect([
    ui.artifactCandlestickPosition("interval-one", { revision: 901 }),
    ui.artifactCandlestickPosition("interval-two", { revision: 901 }),
    ui.artifactCandlestickPosition("interval-one", { revision: 902 }),
  ]).toEqual([fitted, second, other])
})

test("refreshing a reading entry preserves its complete merged fields and other entry identities", () => {
  ui.loadConversationUiStateForSource({ kind: "session", id: "retention-fields" }, authority)
  ui.setToolPayloadDisplayState("tool-current", { raw: true, expanded: true, readingPosition: { top: 88 } })
  ui.setToolPayloadDisplayState("tool-other", { raw: false, limit: 50 })
  const other = ui.toolPayloadDisplayState("tool-other")
  ui.setToolPayloadDisplayState("tool-current", { limit: 300 })
  expect(ui.toolPayloadDisplayState("tool-current")).toEqual({
    raw: true, expanded: true, readingPosition: { top: 88 }, limit: 300,
  })
  expect(ui.toolPayloadDisplayState("tool-other")).toBe(other)
  ui.setConversationArtifactDisplayState("artifact-current", { dashboardFilters: { region: "north", refund: false } })
  ui.setConversationArtifactDisplayState("artifact-current", { query: "north" })
  expect(ui.conversationArtifactDisplayState("artifact-current")).toEqual({
    dashboardFilters: { region: "north", refund: false }, query: "north",
  })
})
