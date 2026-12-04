import { expect, test } from "bun:test"
import * as ui from "../src/store/conversation-ui"

const authority = { revision: 701 }
const conversation = () => ui.conversationUiStore.conversations[ui.conversationUiStore.activeKey]!
const owners = [
  {
    name: "code", bound: 200, scoped: true,
    write: (id: string, n: number) => ui.setArtifactCodeSource(id, "published", `edited-${n}`, authority),
    read: (id: string) => ui.artifactCodeSource(id, "published", authority),
    record: () => ui.conversationUiStore.artifactCodeDrafts,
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
  ui.setConversationArtifactDisplayState("artifact-current", { tablePageIndex: 3, tableSorting: [{ id: "amount", desc: true }] })
  ui.setConversationArtifactDisplayState("artifact-current", { query: "north" })
  expect(ui.conversationArtifactDisplayState("artifact-current")).toEqual({
    tablePageIndex: 3, tableSorting: [{ id: "amount", desc: true }], query: "north",
  })
})
