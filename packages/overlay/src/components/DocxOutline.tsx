import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import type { DocxDocument } from "@silurus/ooxml/docx"
import { docxOutline, type DocxHeading } from "../utils/docx-outline"
import { localeTag, t } from "../utils/i18n"
import { isPlainEscapeKey } from "../utils/keyboard"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

export function DocxOutline(props: {
  model: DocxDocument
  layout: number
  pages: number
  current: number
  activeHeadingIndex?: number
  onHeadingsChange?: (headings: readonly DocxHeading[]) => void
  onSelectHeading: (heading: DocxHeading) => void
  onClose: () => void
}) {
  const [items, setItems] = createSignal<DocxHeading[]>()
  const [failed, setFailed] = createSignal(false)
  createEffect(() => {
    const model = props.model
    const layout = props.layout, pages = props.pages
    setItems(undefined)
    props.onHeadingsChange?.([])
    setFailed(false)
    let active = true
    const owns = () => active && model === props.model && layout === props.layout && pages === props.pages
    onCleanup(() => { active = false })
    void model.waitUntilLayoutComplete().then(async () => {
      if (!owns()) return
      const headings = await docxOutline(model.document.body, model.pageCount,
        page => model.collectPageRuns(page), owns, () => new Promise(resolve => setTimeout(resolve, 0)))
      if (owns()) {
        setItems(headings)
        props.onHeadingsChange?.(headings)
      }
    }).catch(() => { if (owns()) setFailed(true) })
  })
  return (
    <nav class="docx-outline" data-ui="docx-outline-panel" aria-label={t("file_editor.contents")}
      onKeyDown={event => {
        if (event.defaultPrevented || !isPlainEscapeKey(event)) return
        event.preventDefault()
        event.stopPropagation()
        props.onClose()
      }}>
      <div class="docx-outline__header">
        <span class="docx-outline__title">{t("file_editor.contents")}</span>
        <Show when={items()}>
          {(list) => <span class="docx-outline__count">{list().length.toLocaleString(localeTag())}</span>}
        </Show>
        <Button type="button" size="icon" variant="ghost" tone="neutral"
          class="docx-outline__close" aria-label={t("common.close")} title={t("common.close")}
          onClick={props.onClose}>
          <Icon name="close" size="compact" />
        </Button>
      </div>
      <div class="docx-outline__list">
        <Show when={items()?.length} fallback={
          <span class="docx-outline__empty" role="status">{t(failed() ? "docx.failed" : items() ? "docx.empty" : "common.loading")}</span>
        }>
          <For each={items()}>{item => {
            const page = item.ambiguous ? undefined : item.page
            const isCurrent = () =>
              page !== undefined && props.activeHeadingIndex !== undefined && item.index === props.activeHeadingIndex
            return <Button type="button" size="sm" variant="ghost" tone="neutral"
              class="docx-outline__item"
              data-ui="docx-outline-item"
              data-heading-index={item.index}
              aria-current={isCurrent() ? "location" : undefined}
              style={{ "padding-inline-start": `calc(var(--ui-gap-sm) + ${Math.max(0, item.level - 1)} * var(--ui-gap-md))` }}
              disabled={page === undefined} onClick={() => page !== undefined && props.onSelectHeading(item)}>
              <span class="docx-outline__label">{item.title || t("artifact.file.outline_untitled")}</span>
              <span class="docx-outline__page">{page !== undefined ? (page + 1).toLocaleString(localeTag()) :
                t(item.ambiguous ? "docx.ambiguous" : "docx.unmapped")}</span>
            </Button>
          }}</For>
        </Show>
      </div>
    </nav>
  )
}
