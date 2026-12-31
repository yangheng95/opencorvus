import { createContext, createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show, untrack, useContext } from "solid-js"
import type { MarkdownBlockSource, TaskMarker } from "../utils/markdown-source-map"
import { Portal } from "solid-js/web"
import { parseAttachmentResourceUrl } from "@opencorvus-ai/transport-protocol"
import { apiJson, captureApiAuthority } from "../services/api"
import type { StoredAttachmentReference } from "../services/attachment-reference"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { PreviewableImage } from "./ImagePreview"
import { FilePart } from "./FilePart"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { OriginalFileDownload } from "./OriginalFileDownload"
import { MarkdownMermaidBlock } from "./MarkdownMermaidBlock"

type AttachmentFilename = (url: string, label: string) => string | undefined
export const MarkdownAttachmentFilename = createContext<AttachmentFilename>()

export interface MarkdownImageReader {
  read: (path: string, signal: AbortSignal) => Promise<string>
  refresh?: () => number
}

type DocumentImageSource =
  | { kind: "document"; path: string; reader: MarkdownImageReader }
  | { kind: "attachment"; url: string; filename?: string }
type DocumentImageContent = (
  | { kind: "document"; src: string; reader: MarkdownImageReader }
  | { kind: "attachment"; reference: StoredAttachmentReference }
) & { focusOrigin?: HTMLButtonElement }

// Keep adjacent punctuation with an inline code box, but outside the code
// itself. Work on parsed text nodes so image and link syntax stays intact.
function groupCodePunctuation(fragment: DocumentFragment) {
  for (const code of fragment.querySelectorAll("code:not(pre code, table code, a code)")) {
    if (code.childElementCount) continue
    const before = code.previousSibling
    const after = code.nextSibling
    // Match from a run boundary so a long non-final run is scanned once.
    const opening = before instanceof Text && before.data.match(/(?:^|[^\p{Ps}\p{Pi}])([\p{Ps}\p{Pi}]+)$/u)?.[1]
    const closing = after instanceof Text && after.data.match(/^[\p{Pe}\p{Pf}\p{Terminal_Punctuation}]+/u)?.[0]
    if (!opening && !closing) continue
    const group = document.createElement("span")
    group.className = "md-code-with-punctuation"
    code.replaceWith(group)
    if (opening) group.append(before.splitText(before.length - opening.length))
    group.append(code)
    if (closing) {
      after.splitText(closing.length)
      group.append(after)
    }
  }
}

function markdownFragment(html: string, documentImages: boolean, filename?: AttachmentFilename): DocumentFragment {
  const template = document.createElement("template")
  template.innerHTML = html
  groupCodePunctuation(template.content)
  for (const trigger of template.content.querySelectorAll("button[data-image-preview-trigger]")) {
    const image = trigger.querySelector("img")
    const src = image?.getAttribute("src")
    if (!src || (!parseAttachmentResourceUrl(src) &&
      (!documentImages || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(src)))) continue
    const slot = document.createElement("span")
    slot.className = "md-document-image-slot"
    slot.dataset.documentImagePath = src
    slot.dataset.documentImageAlt = image?.getAttribute("alt") ?? ""
    trigger.replaceWith(slot)
  }
  for (const anchor of template.content.querySelectorAll<HTMLAnchorElement>("a[data-api-resource-url]")) {
    const resource = parseAttachmentResourceUrl(anchor.getAttribute("data-api-resource-url") ?? "")
    delete anchor.dataset.apiResourceFilename
    if (!resource) continue
    if (resource.downloadFilename === undefined) {
      const name = filename?.(resource.url, anchor.textContent ?? "")
      if (name) anchor.dataset.apiResourceFilename = name
      continue
    }
    const slot = document.createElement("span")
    slot.className = "md-document-download-slot"
    slot.dataset.documentDownloadUrl = resource.url
    slot.dataset.documentDownloadName = resource.downloadFilename
    anchor.removeAttribute("data-api-resource-url")
    anchor.replaceWith(slot)
    slot.append(anchor)
  }
  for (const codeBlock of template.content.querySelectorAll<HTMLElement>('.md-code[data-lang="mermaid"]')) {
    const codeEl = codeBlock.querySelector("pre > code")
    const sourceText = codeEl?.textContent ?? ""
    if (!sourceText.trim()) continue
    const slot = document.createElement("div")
    slot.className = "md-mermaid-slot"
    slot.dataset.markdownMermaidSource = sourceText
    codeBlock.append(slot)
  }
  return template.content
}

function DocumentImage(props: { path: string; alt: string; reader?: MarkdownImageReader }) {
  let host!: HTMLSpanElement
  let controller: AbortController | undefined
  const [visible, setVisible] = createSignal(false)
  const filename = useContext(MarkdownAttachmentFilename)
  const attachmentName = createMemo(() => {
    if (!visible()) return
    const attachment = parseAttachmentResourceUrl(props.path)
    if (attachment) return attachment.downloadFilename ?? filename?.(attachment.url, props.alt)
  })
  const [image, { refetch }] = createResource<DocumentImageContent, DocumentImageSource, HTMLButtonElement>(
    () => {
      if (!visible()) return false
      const attachment = parseAttachmentResourceUrl(props.path)
      if (attachment) return { kind: "attachment", url: attachment.url, filename: attachmentName() }
      const reader = props.reader
      if (!reader) return false
      reader.refresh?.()
      return { kind: "document", path: props.path, reader }
    },
    async (source, { refetching }) => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      try {
        const focusOrigin = refetching instanceof HTMLButtonElement && refetching === document.activeElement ? refetching : undefined
        if (source.kind === "attachment") {
          const reference = await apiJson<StoredAttachmentReference>(`${source.url}/reference`, {
            authority: captureApiAuthority(), signal: current.signal,
          })
          return { kind: "attachment", reference: { ...reference, filename: source.filename ?? reference.filename }, focusOrigin }
        }
        const src = await source.reader.read(source.path, current.signal)
        return { kind: "document", src, reader: source.reader, focusOrigin }
      } finally {
        if (controller === current) controller = undefined
      }
    },
  )
  onMount(() => {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      setVisible(true)
      observer.disconnect()
    }, { rootMargin: "200px" })
    observer.observe(host)
    onCleanup(() => observer.disconnect())
  })
  onCleanup(() => controller?.abort())
  const name = () => props.alt || props.path
  const displayedImage = () => {
    if (image.state === "ready") return image()
    if (image.state !== "refreshing") return
    const previous = image.latest
    if (previous?.kind === "document" && previous.reader === props.reader) return previous
  }
  return <span ref={host} class="md-document-image">
    <Show when={!image.error} fallback={
      <Feedback tone="error" details={formatErrorDetails(image.error)} actions={
        <Button
          type="button" variant="outline" size="sm" tone="neutral"
          aria-label={`${t("file.retry_preview")}: ${name()}`}
          aria-disabled={image.loading || undefined}
          aria-busy={image.loading || undefined}
          onClick={(event) => {
            if (!image.loading) void refetch(event.currentTarget)
          }}
        >
          {t(image.loading ? "common.retrying" : "file.retry_preview")}
        </Button>
      }>{t("file.load_failed", { name: name() })}</Feedback>
    }>
      <Show when={displayedImage()} fallback={
        <span class="md-document-image-loading" role="status">{name()} · {t("common.loading")}</span>
      }>{(content) => <Show when={content().kind === "attachment" && content()} fallback={
        <PreviewableImage src={(content() as Extract<DocumentImageContent, { kind: "document" }>).src} alt={props.alt} filename={props.path} focusOrigin={content().focusOrigin} />
      }>{(attachment) => <FilePart
        part={{ type: "file", ...(attachment() as Extract<DocumentImageContent, { kind: "attachment" }>).reference, alt: props.alt }}
        focusOrigin={attachment().focusOrigin}
      />}</Show>}</Show>
    </Show>
  </span>
}

export function MarkdownBlock(props: {
  source?: MarkdownBlockSource
  taskSource?: string
  onTask?: (task: TaskMarker, source: string) => boolean
  ordinal?: number; html: string; class: string; images?: MarkdownImageReader; streaming?: boolean }) {
  let host!: HTMLDivElement
  const filename = useContext(MarkdownAttachmentFilename)
  const [slots, setSlots] = createSignal<HTMLElement[]>([])
  const [checkboxes, setCheckboxes] = createSignal<HTMLInputElement[]>([])
  let focusedTask: TaskMarker | undefined
  createEffect(() => {
    const boxes = checkboxes()
    if (!boxes.length) return
    const tasks = props.source?.tasks
    const apply = props.onTask
    const source = apply && props.taskSource
    const aligned = tasks?.length === boxes.length && boxes.every((box, i) => box.defaultChecked === (tasks[i].mark !== " "))
    boxes.forEach((box, i) => {
      box.disabled = !apply || !aligned
      box.checked = box.defaultChecked
      box.title = apply && !aligned ? t("markdown.unmapped") : ""
      box.setAttribute("aria-label", box.closest("li")?.textContent?.trim() || t("markdown.task"))
      box.onchange = () => {
        box.checked = box.defaultChecked
        if (!apply || !aligned || !source) return
        const task = tasks[i]!
        // Rendering can disable the old checkbox before replacing it. Keep
        // keyboard shortcuts inside this file while the worker catches up.
        if (document.activeElement === box) {
          focusedTask = task
          host.tabIndex = -1
          host.addEventListener("blur", () => {
            focusedTask = undefined
            host.removeAttribute("tabindex")
          }, { once: true })
          host.focus({ preventScroll: true })
        }
        if (!apply(task, source) && document.activeElement === host) box.focus({ preventScroll: true })
      }
      if (focusedTask && document.activeElement === host && !box.disabled &&
        tasks?.[i]?.offset === focusedTask.offset && tasks[i]!.mark !== focusedTask.mark)
        box.focus({ preventScroll: true })
    })
  })
  const [downloads, setDownloads] = createSignal<HTMLElement[]>([])
  const [mermaids, setMermaids] = createSignal<HTMLElement[]>([])
  createEffect(() => {
    const fragment = markdownFragment(props.html, !!props.images, filename)
    const previous = untrack(slots)
    const previousMermaids = untrack(mermaids)
    const active = document.activeElement
    const prevScrolls = Array.from(host.querySelectorAll<HTMLElement>(".md-table-wrap, .md-code pre")).map((el) => ({
      left: el.scrollLeft,
      top: el.scrollTop,
    }))
    const prevCopyButtons = Array.from(host.querySelectorAll<HTMLButtonElement>(".md-code-copy"))
    const focusedCopyIndex =
      active instanceof HTMLButtonElement ? prevCopyButtons.indexOf(active) : -1
    const images = Array.from(fragment.querySelectorAll<HTMLElement>("[data-document-image-path]"))
    const links = Array.from(fragment.querySelectorAll<HTMLElement>(".md-document-download-slot"))
    const mermaidSlots = Array.from(fragment.querySelectorAll<HTMLElement>(".md-mermaid-slot"))
    // A paragraph can grow on every stream tick. Keep each unchanged image's
    // portal, loaded resource, and preview trigger alive as its siblings change.
    for (const [index, slot] of images.entries()) {
      const old = previous[index]
      if (!old || old.dataset.documentImagePath !== slot.dataset.documentImagePath ||
          old.dataset.documentImageAlt !== slot.dataset.documentImageAlt) continue
      slot.replaceWith(old)
      images[index] = old
    }
    for (const [index, slot] of mermaidSlots.entries()) {
      const old = previousMermaids[index]
      if (!old || old.dataset.markdownMermaidSource !== slot.dataset.markdownMermaidSource) continue
      slot.replaceWith(old)
      mermaidSlots[index] = old
    }
    const boxes = Array.from(fragment.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]'))
    host.replaceChildren(fragment)
    const nextScrolls = Array.from(host.querySelectorAll<HTMLElement>(".md-table-wrap, .md-code pre"))
    for (let i = 0; i < Math.min(prevScrolls.length, nextScrolls.length); i++) {
      const saved = prevScrolls[i]!
      if (saved.left > 0) nextScrolls[i]!.scrollLeft = saved.left
      if (saved.top > 0) nextScrolls[i]!.scrollTop = saved.top
    }
    setCheckboxes(boxes)
    setSlots(images)
    setDownloads(links)
    setMermaids(mermaidSlots)
    if (active instanceof HTMLElement && document.activeElement === document.body) {
      if (host.contains(active)) {
        active.focus({ preventScroll: true })
      } else if (focusedCopyIndex >= 0) {
        const nextCopyButtons = host.querySelectorAll<HTMLButtonElement>(".md-code-copy")
        nextCopyButtons[focusedCopyIndex]?.focus({ preventScroll: true })
      }
    }
  })
  return <>
    <div ref={host} class={props.class} data-markdown-index={props.ordinal}
      data-source-line={props.source?.startLine} data-source-end={props.source?.endLine} />
    <For each={slots()}>{(slot) => <Portal mount={slot} ref={(element) => { element.style.display = "contents" }}>
      <DocumentImage path={slot.dataset.documentImagePath!} alt={slot.dataset.documentImageAlt ?? ""} reader={props.images} />
    </Portal>}</For>
    <For each={downloads()}>{(slot) => <Portal mount={slot} ref={(element) => { element.style.display = "contents" }}>
      <OriginalFileDownload url={slot.dataset.documentDownloadUrl!} name={slot.dataset.documentDownloadName!}
        trigger={slot.querySelector("a")!} />
    </Portal>}</For>
    <For each={mermaids()}>{(slot) => <Portal mount={slot} ref={(element) => { element.style.display = "contents" }}>
      <MarkdownMermaidBlock
        source={slot.dataset.markdownMermaidSource ?? ""}
        streaming={props.streaming}
        preElement={slot.parentElement?.querySelector<HTMLElement>(":scope > pre") ?? null}
      />
    </Portal>}</For>
  </>
}
