import { expect, test } from "bun:test"
import {
  artifactTableDisplayState,
  clearConversationUiState,
  conversationUiStore,
  loadConversationUiStateForSource,
  setArtifactTableDisplayState,
} from "../src/store/conversation-ui"

test("a project resource retains merged table controls with no selected conversation", () => {
  clearConversationUiState()
  const id = JSON.stringify(["resource-text-table", ["zip-member", "accepted-archive", 3]])
  const authority = { revision: 1301 }
  setArtifactTableDisplayState(id, { query: "001 第一行", tablePageIndex: 1 }, authority)
  setArtifactTableDisplayState(id, { tableSorting: [{ id: "qty", desc: true }] }, authority)
  expect(artifactTableDisplayState(id, authority)).toEqual({
    query: "001 第一行", tablePageIndex: 1, tableSorting: [{ id: "qty", desc: true }],
  })
  setArtifactTableDisplayState(id, { tablePageIndex: 0 }, authority)
  expect(artifactTableDisplayState(id, authority)).toEqual({
    query: "001 第一行", tablePageIndex: 0, tableSorting: [{ id: "qty", desc: true }],
  })
})

test("original member occurrences, accepted archives and API authorities retain distinct views", () => {
  const keys = [
    ["archive-one", 2], ["archive-one", 3], ["archive-two", 2],
  ].map((member) => JSON.stringify(["resource-text-table", ["zip-member", ...member]]))
  const authority = { revision: 1302 }
  keys.forEach((id, index) => setArtifactTableDisplayState(id, { query: `record-${index}`, tablePageIndex: index }, authority))
  setArtifactTableDisplayState(keys[0]!, { query: "another-authority", tablePageIndex: 4 }, { revision: 1303 })
  expect(keys.map((id) => artifactTableDisplayState(id, authority))).toEqual([
    { query: "record-0", tablePageIndex: 0 }, { query: "record-1", tablePageIndex: 1 }, { query: "record-2", tablePageIndex: 2 },
  ])
  expect(artifactTableDisplayState(keys[0]!, { revision: 1303 })).toEqual({ query: "another-authority", tablePageIndex: 4 })
})

test("canonical Task resources and Session publications retain their reader through navigation", () => {
  const authority = { revision: 1304 }
  const resource = JSON.stringify(["artifact-reader", "resource", "task-one", "snapshot/csv"])
  const publication = JSON.stringify(["artifact-reader", "interactive", "session-one", "artifact-one"])
  loadConversationUiStateForSource({ kind: "task", id: "task-one" }, authority)
  setArtifactTableDisplayState(resource, { query: "001", tablePageIndex: 2 }, authority)
  clearConversationUiState()
  loadConversationUiStateForSource({ kind: "session", id: "session-one" }, authority)
  setArtifactTableDisplayState(publication, { query: "A-Ω", tableSorting: [{ id: "qty", desc: false }] }, authority)
  clearConversationUiState()
  expect([resource, publication].map((id) => artifactTableDisplayState(id, authority))).toEqual([
    { query: "001", tablePageIndex: 2 }, { query: "A-Ω", tableSorting: [{ id: "qty", desc: false }] },
  ])
})

test("Reset view replaces all three controls with their explicit original values", () => {
  const id = "table-reset-reader", authority = { revision: 1305 }
  setArtifactTableDisplayState(id, { query: "001", tableSorting: [{ id: "qty", desc: true }], tablePageIndex: 3 }, authority)
  setArtifactTableDisplayState(id, { query: "", tableSorting: [], tablePageIndex: 0 }, authority)
  expect(artifactTableDisplayState(id, authority)).toEqual({ query: "", tableSorting: [], tablePageIndex: 0 })
})

test("table reading retains the most recent two hundred original readers in refresh order", () => {
  const authority = { revision: 1306 }
  for (let index = 0; index < 205; index++) {
    setArtifactTableDisplayState(`table-${index}`, { query: `row-${index}`, tablePageIndex: index }, authority)
  }
  setArtifactTableDisplayState("table-5", { tableSorting: [{ id: "qty", desc: true }] }, authority)
  setArtifactTableDisplayState("table-205", { query: "latest", tablePageIndex: 0 }, authority)
  const ids = [...Array.from({ length: 198 }, (_, index) => `table-${index + 7}`), "table-5", "table-205"]
  expect(Object.keys(conversationUiStore.artifactTableDisplays)).toEqual(ids.map((id) => JSON.stringify([authority.revision, id])))
  expect(artifactTableDisplayState("table-5", authority)).toEqual({ query: "row-5", tablePageIndex: 5, tableSorting: [{ id: "qty", desc: true }] })
})
