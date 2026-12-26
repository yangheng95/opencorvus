import { collectRanges } from "./fixtures/cursor"
import { expect, test } from "bun:test"
import { getSearchQuery, search, SearchQuery, setSearchQuery } from "@codemirror/search"
import { EditorState } from "@codemirror/state"
import { codeEditorSearchQuery, type CodeEditorSearchQuery } from "../src/services/code-editor-search"
import * as ui from "../src/store/conversation-ui"

const original: CodeEditorSearchQuery = {
  search: "value", caseSensitive: true, literal: true, regexp: false, wholeWord: true,
}
const modified: CodeEditorSearchQuery = {
  search: "v[a-z]+", caseSensitive: false, literal: false, regexp: true, wholeWord: true,
}

test("diff query intent retains both native sides, merged reader fields and source authority", () => {
  const source = { kind: "session" as const, id: "diff-query-source" }
  const other = { kind: "session" as const, id: "diff-query-other" }
  const authority = { revision: 9701 }
  ui.loadConversationUiStateForSource(source, authority)
  ui.setConversationArtifactDisplayState("diff-one", { openArtifactID: "published-one", diffSearch: { original } })
  ui.setConversationArtifactDisplayState("diff-one", { diffSearch: {
    ...ui.conversationArtifactDisplayState("diff-one")?.diffSearch, modified,
  } })
  ui.setConversationArtifactDisplayState("diff-two", { diffSearch: { original: modified } })
  ui.loadConversationUiStateForSource(other, authority)
  ui.setConversationArtifactDisplayState("diff-one", { diffSearch: { original: modified } })
  ui.loadConversationUiStateForSource(source, { revision: 9702 })
  ui.setConversationArtifactDisplayState("diff-one", { diffSearch: { original: { ...original, search: "authority-two" } } })
  expect(ui.conversationArtifactDisplayState("diff-one")?.diffSearch?.original?.search).toBe("authority-two")
  ui.loadConversationUiStateForSource(other, authority)
  expect(ui.conversationArtifactDisplayState("diff-one")?.diffSearch).toEqual({ original: modified })
  ui.loadConversationUiStateForSource(source, authority)
  expect(ui.conversationArtifactDisplayState("diff-one")).toEqual({
    openArtifactID: "published-one", diffSearch: { original, modified },
  })
  expect(ui.conversationArtifactDisplayState("diff-two")?.diffSearch).toEqual({ original: modified })
  const cleared = { ...original, search: "" }
  ui.setConversationArtifactDisplayState("diff-one", { diffSearch: {
    ...ui.conversationArtifactDisplayState("diff-one")?.diffSearch, original: cleared,
  } })
  ui.loadConversationUiStateForSource(other, authority)
  ui.loadConversationUiStateForSource(source, authority)
  expect(ui.conversationArtifactDisplayState("diff-one")).toEqual({
    openArtifactID: "published-one", diffSearch: { original: cleared, modified },
  })
})

test("restored native queries apply their complete options to concrete source ranges", () => {
  const source = EditorState.create({ doc: "Value value values\nvalue", extensions: [search()] })
  const restore = (query: CodeEditorSearchQuery) => {
    const state = source.update({ effects: setSearchQuery.of(new SearchQuery(query)) }).state
    const restored = getSearchQuery(state)
    expect(codeEditorSearchQuery(restored)).toEqual(query)
    return collectRanges(restored.getCursor(state)).map(({ from, to }) => ({ from, to }))
  }
  expect(restore(original)).toEqual([{ from: 6, to: 11 }, { from: 19, to: 24 }])
  expect(restore(modified)).toEqual([
    { from: 0, to: 5 }, { from: 6, to: 11 }, { from: 12, to: 18 }, { from: 19, to: 24 },
  ])
  const cleared = { ...original, search: "" }
  const state = source.update({ effects: setSearchQuery.of(new SearchQuery(cleared)) }).state
  const query = getSearchQuery(state)
  expect({ search: query.search, caseSensitive: query.caseSensitive, literal: query.literal,
    regexp: query.regexp, wholeWord: query.wholeWord }).toEqual(cleared)
})
