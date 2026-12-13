import { t } from "../utils/i18n"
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
  if (event.defaultPrevented || event.isComposing || event.altKey) return false
  const mod = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  const open = mod && !event.shiftKey && key === "f"
  const close = event.key === "Escape" && find.opened
  const repeat = mod ? key === "g" : event.key === "F3" || (event.key === "Enter" && event.target === find.input)
  if (!open && !close && !repeat) return false
  event.preventDefault()
  event.stopPropagation()
  if (close) find.close()
  else if (open || !find.query) find.open()
  else find.step(event.shiftKey)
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
