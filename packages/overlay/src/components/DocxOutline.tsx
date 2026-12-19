import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import type { DocxDocument } from "@silurus/ooxml/docx"
import { docxOutline, type DocxHeading } from "../utils/docx-outline"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"

export function DocxOutline(props: {
  model: DocxDocument
  layout: number
  pages: number
  current: number
  onSelect: (index: number) => void
  onClose: () => void
}) {
  const [items, setItems] = createSignal<DocxHeading[]>()
  const [failed, setFailed] = createSignal(false)
  createEffect(() => {
    const model = props.model
    const layout = props.layout, pages = props.pages
    setItems(undefined)
    setFailed(false)
    let active = true
    const owns = () => active && model === props.model && layout === props.layout && pages === props.pages
    onCleanup(() => { active = false })
    void model.waitUntilLayoutComplete().then(async () => {
      if (!owns()) return
      const headings = await docxOutline(model.document.body, model.pageCount,
        page => model.collectPageRuns(page), owns, () => new Promise(resolve => setTimeout(resolve, 0)))
      if (owns()) setItems(headings)
    }).catch(() => { if (owns()) setFailed(true) })
  })
  return <nav class="docx-outline" data-ui="docx-outline-panel" aria-label={t("file_editor.contents")}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        props.onClose()
      }
    }}>
    <Show when={items()?.length} fallback={
      <span role="status">{t(failed() ? "docx.failed" : items() ? "docx.empty" : "common.loading")}</span>
    }>
      <For each={items()}>{item => {
        const page = item.ambiguous ? undefined : item.page
        return <Button type="button" size="sm" variant="ghost" tone="neutral" data-ui="docx-outline-item"
          aria-current={page === props.current ? "page" : undefined}
          style={{ "padding-inline-start": (item.level * 0.75) + "em" }}
          disabled={page === undefined} onClick={() => page !== undefined && props.onSelect(page)}>
          <span>{item.title || t("artifact.file.outline_untitled")}</span>
          <span>{page !== undefined ? (page + 1).toLocaleString(localeTag()) :
            t(item.ambiguous ? "docx.ambiguous" : "docx.unmapped")}</span>
        </Button>
      }}</For>
    </Show>
  </nav>
}
