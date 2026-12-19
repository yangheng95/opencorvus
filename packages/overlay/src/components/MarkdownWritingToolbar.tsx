import { createSignal, For, Show } from "solid-js"
import { Bold, Italic, Code, CodeXml, Link, ImagePlus, List, ListOrdered, ListChecks, Table, Quote } from "lucide-solid"
import { t } from "../utils/i18n"
import { markdownLink, type MarkdownCommand } from "../utils/markdown-edits"
import { Button } from "./ui/Button"

export function MarkdownWritingToolbar(props: {
  apply: (command: MarkdownCommand) => void
  insertImages: (files: File[]) => void
  uploading: boolean
  disabled: boolean
}) {
  let picker!: HTMLInputElement
  const [link, setLink] = createSignal<string>()
  const [invalid, setInvalid] = createSignal(false)
  const insertLink = () => {
    try {
      const href = markdownLink(link() ?? "")
      setLink(undefined)
      props.apply({ kind: "link", href })
    } catch {
      setInvalid(true)
    }
  }
  const actions = [
    ["bold", Bold], ["italic", Italic], ["code", Code], ["fence", CodeXml], ["link", Link],
    ["bullet", List], ["number", ListOrdered], ["task", ListChecks], ["table", Table], ["quote", Quote], ["image", ImagePlus],
  ] as const
  return <>
    <div class="document-tools markdown-writing" role="group" aria-label={t("markdown.writing")} data-ui="markdown-writing-toolbar">
      <select disabled={props.disabled} aria-label={t("markdown.heading")} title={t("markdown.heading")}
        onChange={event => {
          const level = Number(event.currentTarget.value) as 1 | 2 | 3 | 4 | 5 | 6
          event.currentTarget.selectedIndex = 0
          props.apply({ kind: "heading", level })
        }}>
        <option value="" disabled selected>H</option>
        <For each={[1,2,3,4,5,6]}>{n => <option value={n}>H{n}</option>}</For>
      </select>
      <For each={actions}>{([kind, Glyph]) => (
        <Button type="button" size="icon" tone="neutral" variant="ghost" title={t("markdown." + kind)}
          aria-label={t("markdown." + kind)} disabled={props.disabled || kind === "image" && props.uploading}
          onClick={() => {
            if (kind === "link") { setInvalid(false); setLink("") }
            else if (kind === "image") picker.click()
            else props.apply({ kind })
          }}>
          <Glyph size="1em" aria-hidden="true" />
        </Button>
      )}</For>
      <input type="file" hidden multiple accept="image/png,image/jpeg,image/webp" ref={picker}
        aria-label={t("markdown.image")} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ""
          if (files.length) props.insertImages(files)
        }} />
      <Show when={props.uploading}><span role="status">{t("markdown.uploading")}</span></Show>
    </div>
    <Show when={link() !== undefined}>
      <div class="document-tools">
        <input ref={el => queueMicrotask(() => el.focus())} aria-label={t("markdown.link")} placeholder={t("markdown.destination")}
          value={link()} onInput={e => { setLink(e.currentTarget.value); setInvalid(false) }}
          onKeyDown={e => {
            if (e.isComposing) return
            if (e.key === "Enter") { e.preventDefault(); insertLink() }
            if (e.key === "Escape") setLink(undefined)
          }} />
        <Button type="button" variant="outline" size="sm" tone="accent" disabled={props.disabled} onClick={insertLink}>{t("markdown.link")}</Button>
        <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={() => setLink(undefined)}>{t("common.cancel")}</Button>
        <Show when={invalid()}><span role="alert">{t("markdown.destination")}</span></Show>
      </div>
    </Show>
  </>
}
