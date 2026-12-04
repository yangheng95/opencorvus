import { getSearchQuery, type SearchQuery } from "@codemirror/search"
import { EditorView } from "@codemirror/view"

export type CodeEditorSearchQuery = Pick<SearchQuery, "search" | "caseSensitive" | "literal" | "regexp" | "wholeWord">

export function codeEditorSearchQuery(query: SearchQuery): CodeEditorSearchQuery {
  const { search, caseSensitive, literal, regexp, wholeWord } = query
  return { search, caseSensitive, literal, regexp, wholeWord }
}

/** Retain search intent between mounts while the live view owns its query. */
export function codeEditorSearchMemory(onChange: (query: CodeEditorSearchQuery) => void) {
  return EditorView.updateListener.of((update) => {
    const query = getSearchQuery(update.state)
    if (query.eq(getSearchQuery(update.startState))) return
    onChange(codeEditorSearchQuery(query))
  })
}
