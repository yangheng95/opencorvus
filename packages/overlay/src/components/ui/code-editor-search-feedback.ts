import { getSearchQuery, search, searchPanelOpen } from "@codemirror/search"
import { EditorView } from "@codemirror/view"
import { createSignal } from "solid-js"

export function createCodeEditorSearchFeedback() {
  const [message, setMessage] = createSignal<
    "code_editor.invalid_regular_expression" | "code_editor.search_no_next_match" | "code_editor.search_no_previous_match"
  >()
  const [replacementAnnouncement, setReplacementAnnouncement] = createSignal<string>()
  const [matchCount, setMatchCount] = createSignal<{ current: number; total: number }>()
  let matches: { from: number; to: number }[] = []

  return {
    message,
    replacementAnnouncement,
    matchCount,
    extensions: [
      search({
        onNoMatch: (editor, direction) => {
          if (!searchPanelOpen(editor.state)) return
          setMessage(direction === "next" ? "code_editor.search_no_next_match" : "code_editor.search_no_previous_match")
        },
      }),
      EditorView.updateListener.of((update) => {
        const wasOpen = searchPanelOpen(update.startState)
        const open = searchPanelOpen(update.state)
        if (!open && !wasOpen) return
        const query = open ? getSearchQuery(update.state) : undefined
        const queryChanged = query !== getSearchQuery(update.startState)
        const reconfigured = update.transactions.some((transaction) => transaction.reconfigured)
        const rebuild = !wasOpen || queryChanged || update.docChanged || reconfigured ||
          (update.selectionSet && query?.wholeWord)
        if (!query?.valid) {
          matches = []
          setMatchCount(undefined)
        } else if (rebuild || update.selectionSet) {
          // Use CodeMirror's configured matching rules and original document offsets.
          // Ordinary next/previous selections only need to locate the selected range.
          if (rebuild) {
            matches = []
            const cursor = query.getCursor(update.state)
            for (let step = cursor.next(); !step.done; step = cursor.next()) {
              const { from, to } = step.value
              matches.push({ from, to })
            }
          }
          const selection = update.state.selection.main
          const current = matches.findIndex(({ from, to }) => from === selection.from && to === selection.to) + 1
          setMatchCount({ current, total: matches.length })
        }
        const announcements = update.transactions
          .filter((transaction) => transaction.docChanged && transaction.isUserEvent("input.replace"))
          .flatMap((transaction) => transaction.effects.flatMap((effect) => effect.is(EditorView.announce) ? [effect.value] : []))
        if (query?.valid && announcements.length) {
          setReplacementAnnouncement(announcements.join(" "))
        } else if (!query || update.docChanged || update.selectionSet || queryChanged || reconfigured) {
          setReplacementAnnouncement(undefined)
        }
        if (query?.regexp && query.search && !query.valid) {
          setMessage("code_editor.invalid_regular_expression")
        } else if (!query || update.docChanged || update.selectionSet || queryChanged) {
          setMessage(undefined)
        }
      }),
    ],
  }
}
