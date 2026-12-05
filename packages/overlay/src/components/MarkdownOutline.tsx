import { For } from "solid-js"
import { t } from "../utils/i18n"
import type { MarkdownNavigation } from "./TextPart"
import { Button } from "./ui/Button"

export function MarkdownOutline(props: {
  id: string
  name: string
  navigation: MarkdownNavigation
  onSelect: (fragment: string) => void
  onClose: () => void
}) {
  return (
    <nav id={props.id} class="markdown-outline"
      aria-label={t("file_editor.contents_named", { name: props.name })}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        props.onClose()
      }}>
      <ol><For each={props.navigation.sections}>{(section) => <li data-depth={section.depth}>
        <Button type="button" variant="ghost" size="sm" tone="neutral" class="markdown-outline-link"
          onClick={() => props.onSelect(encodeURIComponent(section.fragment))}>
          {section.label.trim() ? section.label : t("artifact.file.outline_untitled")}
        </Button>
      </li>}</For></ol>
    </nav>
  )
}
