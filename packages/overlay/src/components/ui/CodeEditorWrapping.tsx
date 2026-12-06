import { Compartment } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { createSignal } from "solid-js"
import { t } from "../../utils/i18n"
import { Button } from "./Button"

export function createCodeEditorWrapping(views: () => readonly EditorView[], initialEnabled = true) {
  const compartment = new Compartment()
  const [enabled, setEnabled] = createSignal(initialEnabled)
  return {
    enabled,
    extension: compartment.of(initialEnabled ? EditorView.lineWrapping : []),
    toggle() {
      const next = !enabled()
      for (const editor of views()) {
        editor.dispatch({
          effects: [
            compartment.reconfigure(next ? EditorView.lineWrapping : []),
            EditorView.scrollIntoView(editor.state.selection.main.head, { x: "nearest", y: "nearest" }),
          ],
        })
      }
      setEnabled(next)
    },
  }
}

export function CodeEditorWrappingButton(props: { wrapping: ReturnType<typeof createCodeEditorWrapping> }) {
  return (
    <Button
      type="button"
      variant="outline"
      tone={props.wrapping.enabled() ? "accent" : "neutral"}
      size="mini"
      aria-pressed={props.wrapping.enabled()}
      title={t("code_editor.line_wrap_hint")}
      onClick={() => props.wrapping.toggle()}
    >
      {t("code_editor.line_wrap")}
    </Button>
  )
}
