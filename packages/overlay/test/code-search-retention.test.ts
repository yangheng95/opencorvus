import { collectRanges } from "./fixtures/cursor"
import { expect, test } from "bun:test"
import { getSearchQuery, search, SearchQuery, setSearchQuery } from "@codemirror/search"
import { EditorState } from "@codemirror/state"
import { codeEditorSearchQuery } from "../src/services/code-editor-search"
import * as ui from "../src/store/conversation-ui"

test("code search intent returns with complete native options, source identity and merged artifact fields", () => {
  const source = { kind: "session" as const, id: "code-search-source" }
  const authority = { revision: 9801 }
  const query = codeEditorSearchQuery(new SearchQuery({
    search: "amount_total", caseSensitive: true, literal: true, regexp: false, wholeWord: true,
  }))
  const regex = codeEditorSearchQuery(new SearchQuery({ search: "amount_[a-z]+", regexp: true }))
  ui.loadConversationUiStateForSource(source, authority)
  ui.setConversationArtifactDisplayState("code-one", { codeSearch: query, openArtifactID: "current" })
  ui.setConversationArtifactDisplayState("code-one", { diffSearch: { original: regex } })
  ui.setConversationArtifactDisplayState("code-two", { codeSearch: regex })
  ui.loadConversationUiStateForSource({ kind: "task", id: source.id }, authority)
  ui.setConversationArtifactDisplayState("code-one", { codeSearch: regex })
  expect(ui.conversationArtifactDisplayState("code-one")?.codeSearch).toEqual(regex)
  ui.loadConversationUiStateForSource(source, { revision: 9802 })
  ui.setConversationArtifactDisplayState("code-one", { codeSearch: { ...query, search: "authority-two" } })
  expect(ui.conversationArtifactDisplayState("code-one")?.codeSearch?.search).toBe("authority-two")
  ui.loadConversationUiStateForSource(source, authority)
  expect(ui.conversationArtifactDisplayState("code-one")).toEqual({
    codeSearch: query, openArtifactID: "current", diffSearch: { original: regex },
  })
  expect(ui.conversationArtifactDisplayState("code-two")?.codeSearch).toEqual(regex)
  const doc = 'amount_total AMOUNT_TOTAL amount_totals\namount_total'
  const native = EditorState.create({ doc, extensions: [search()] })
    .update({ effects: setSearchQuery.of(new SearchQuery(ui.conversationArtifactDisplayState("code-one")!.codeSearch!)) }).state
  expect(codeEditorSearchQuery(getSearchQuery(native))).toEqual(query)
  expect(collectRanges(getSearchQuery(native).getCursor(native)).map(({ from, to }) => ({ from, to }))).toEqual([
    { from: 0, to: 12 }, { from: 40, to: 52 },
  ])
  const cleared = { ...query, search: "" }
  ui.setConversationArtifactDisplayState("code-one", { codeSearch: cleared })
  ui.clearConversationUiState()
  ui.loadConversationUiStateForSource(source, authority)
  expect(ui.conversationArtifactDisplayState("code-one")).toEqual({
    codeSearch: cleared, openArtifactID: "current", diffSearch: { original: regex },
  })
})
