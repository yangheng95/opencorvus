import { getSearchQuery, search, searchPanelOpen } from "@codemirror/search"
import { EditorView } from "@codemirror/view"
import { createSignal } from "solid-js"

export function createCodeEditorSearchFeedback() {
  const [message, setMessage] = createSignal<
    "code_editor.invalid_regular_expression" | "code_editor.search_no_next_match" | "code_editor.search_no_previous_match"
  >()
  const [replacementAnnouncement, setReplacementAnnouncement] = createSignal<string>()

  return {
    message,
    replacementAnnouncement,
    extensions: [
      search({
        onNoMatch: (editor, direction) => {
          if (!searchPanelOpen(editor.state)) return
          setMessage(direction === "next" ? "code_editor.search_no_next_match" : "code_editor.search_no_previous_match")
        },
      }),
      EditorView.updateListener.of((update) => {
        const query = searchPanelOpen(update.state) ? getSearchQuery(update.state) : undefined
        const announcements = update.transactions
          .filter((transaction) => transaction.docChanged && transaction.isUserEvent("input.replace"))
          .flatMap((transaction) => transaction.effects.flatMap((effect) => effect.is(EditorView.announce) ? [effect.value] : []))
        if (query?.valid && announcements.length) {
          setReplacementAnnouncement(announcements.join(" "))
        } else if (!query || update.docChanged || update.selectionSet ||
          query !== getSearchQuery(update.startState) || update.transactions.some((transaction) => transaction.reconfigured)) {
          setReplacementAnnouncement(undefined)
        }
        if (query?.regexp && query.search && !query.valid) {
          setMessage("code_editor.invalid_regular_expression")
        } else if (!query || update.docChanged || update.selectionSet || query !== getSearchQuery(update.startState)) {
          setMessage(undefined)
        }
      }),
    ],
  }
}
