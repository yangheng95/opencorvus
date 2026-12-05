import type { EditorSelection } from "@codemirror/state"
import type { EditorViewConfig } from "@codemirror/view"

/** A retired view's native presentation for the same retained document. */
export type CodeEditorReadingPosition = {
  selection: EditorSelection
  scroll: NonNullable<EditorViewConfig["scrollTo"]>
  lineWrapping: boolean
}
