import { t } from "../utils/i18n"
export { formatDocumentFindCount } from "../utils/document-find"
import { resolveDocumentFindKeyAction } from "../utils/keyboard"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

interface DocumentFind {
  input?: HTMLInputElement
  opened: boolean
  query: string
  open: () => void
  close: () => void
  step: (previous: boolean) => void
}

/** Handle shortcuts only inside the focused document, before the global menu. */
export function handleDocumentFindKey(event: KeyboardEvent, find: DocumentFind): boolean {
  const action = resolveDocumentFindKeyAction(event, {
    opened: find.opened,
    query: find.query,
    inInput: event.target === find.input,
  })
  if (!action) return false
  event.preventDefault()
  event.stopPropagation()
  if (action === "close") find.close()
  else if (action === "open") find.open()
  else find.step(action === "step-previous")
  return true
}

export function DocumentMatchButtons(props: Pick<DocumentFind, "step"> & { disabled: boolean }) {
  return <>
    <Button type="button" variant="ghost" size="icon" tone="neutral" disabled={props.disabled}
      aria-label={t("artifact.file.find_previous")} title={`${t("artifact.file.find_previous")} (Shift+F3, Ctrl/Cmd+Shift+G)`}
      aria-keyshortcuts="Shift+F3 Control+Shift+g Meta+Shift+g" onClick={() => props.step(true)}>
      <Icon name="chevron-up" />
    </Button>
    <Button type="button" variant="ghost" size="icon" tone="neutral" disabled={props.disabled}
      aria-label={t("artifact.file.find_next")} title={`${t("artifact.file.find_next")} (F3, Ctrl/Cmd+G)`}
      aria-keyshortcuts="F3 Control+g Meta+g" onClick={() => props.step(false)}>
      <Icon name="chevron-down" />
    </Button>
  </>
}
