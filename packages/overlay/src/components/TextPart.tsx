/** @jsxImportSource solid-js */
import { createEffect, Index, onCleanup, Show, type JSX } from "solid-js"
import { MARKDOWN_FILE_HREF_ATTRIBUTE } from "../utils/file-reference"
import { t } from "../utils/i18n"
import { markdownSectionIndex, markdownSections } from "../utils/markdown-section"
import { createStreamingTextPartModel } from "./text-part-model"
import { MarkdownBlock, type MarkdownImageReader } from "./MarkdownDocumentImages"

function isStandaloneSourceFileMarkup(html: string): boolean {
  return /^&lt;source-file\b[\s\S]*\/&gt;$/.test(html.trim())
}

function headingLabel(node: Node): string {
  if (node instanceof Element && node.hasAttribute("data-document-image-alt"))
    return node.getAttribute("data-document-image-alt") ?? ""
  if (node instanceof HTMLImageElement) return node.alt
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? ""
  return Array.from(node.childNodes, headingLabel).join("")
}

function markdownHeadings(owner: HTMLElement): HTMLElement[] {
  return Array.from(owner.querySelectorAll<HTMLElement>("[data-markdown-heading]"))
    .filter((heading) => heading.closest("[data-markdown-owner]") === owner)
}

function revealMarkdownSection(owner: HTMLElement, fragment: string, moveFocus = true): boolean {
  const headings = markdownHeadings(owner)
  const index = markdownSectionIndex(headings.map(headingLabel), fragment)
  if (index === undefined) return false
  if (moveFocus) {
    const heading = headings[index]!
    heading.scrollIntoView({ block: "start", inline: "nearest" })
    heading.focus({ preventScroll: true })
  }
  return true
}

export type MarkdownFileLinkHandler = (reference: string, trigger: HTMLAnchorElement) => void

export type MarkdownRenderedHandler = (
  revealSection: (fragment: string, moveFocus: boolean) => "found" | "missing" | "render-failed",
) => void

export interface MarkdownNavigation {
  sections: readonly { label: string; fragment: string; depth: number }[]
  revealSection: (fragment: string) => boolean
}

/** Worker-backed Markdown formats every accepted token, including a growing tail.
 * DOM insertion is spread across frames for both streaming and loaded text. */

export function TextPart(props: { text: string; streaming?: boolean; trailing?: JSX.Element }) {
  return <StreamingMarkdownPart text={props.text} streaming={props.streaming} trailing={props.trailing} />
}

export function StreamingMarkdownPart(props: {
  text: string
  streaming?: boolean
  className?: string
  trailing?: JSX.Element
  images?: MarkdownImageReader
  onFileLink?: MarkdownFileLinkHandler
  onRendered?: MarkdownRenderedHandler
  onNavigationReady?: (navigation: MarkdownNavigation | undefined) => void
}) {
  const { frozenHtml, pending, error } = createStreamingTextPartModel(props)
  let owner!: HTMLDivElement

  createEffect(() => {
    const publish = props.onNavigationReady
    if (!publish) return
    const text = props.text
    frozenHtml()
    publish(undefined)
    let current = true
    onCleanup(() => { current = false; publish(undefined) })
    if (pending() || error()) return
    queueMicrotask(() => {
      if (!current || !owner.isConnected || pending() || error() || props.text !== text || props.onNavigationReady !== publish) return
      const headings = markdownHeadings(owner)
      const sections = markdownSections(headings.map(headingLabel))
      publish({
        sections: sections.map((section, index) => ({ ...section, depth: Number(headings[index]!.tagName.slice(1)) })),
        revealSection: (fragment) => current && owner.isConnected && !pending() && !error() && props.text === text &&
          revealMarkdownSection(owner, fragment),
      })
    })
  })

  createEffect(() => {
    const onRendered = props.onRendered
    if (!onRendered || pending()) return
    const text = props.text
    queueMicrotask(() => {
      if (!owner.isConnected || pending() || props.onRendered !== onRendered || props.text !== text) return
      onRendered((fragment, moveFocus) => {
        if (error()) return "render-failed"
        return revealMarkdownSection(owner, fragment, moveFocus) ? "found" : "missing"
      })
    })
  })

  function navigateSection(event: MouseEvent & { currentTarget: HTMLDivElement }): void {
    if (event.defaultPrevented || event.button !== 0) return
    const target = event.target
    if (!(target instanceof Element) || target.closest("[data-image-preview-trigger]")) return
    const owner = event.currentTarget
    const anchor = target.closest<HTMLAnchorElement>("a[href]")
    if (!anchor || anchor.closest("[data-markdown-owner]") !== owner) return
    const reference = anchor.getAttribute(MARKDOWN_FILE_HREF_ATTRIBUTE)
    if (reference !== null && props.onFileLink) {
      event.preventDefault()
      props.onFileLink(reference, anchor)
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const href = anchor.getAttribute("href") ?? ""
    if (!href.startsWith("#") || href.length < 2) return
    event.preventDefault()
    revealMarkdownSection(owner, href.slice(1))
  }

  return (
    <div ref={owner} class={props.className || "msg-text"} data-markdown-owner="true" on:click={navigateSection}
      data-markdown-rendering={pending() ? "true" : undefined}>
      <Index each={frozenHtml()}>
        {(html) => (
          <MarkdownBlock
            class={
              isStandaloneSourceFileMarkup(html()) ? "md-frozen-block md-frozen-block--source-file" : "md-frozen-block"
            }
            html={html()}
            images={props.images}
          />
        )}
      </Index>
      {props.trailing}
      <Show when={pending() && frozenHtml().length === 0}>
        <div class="msg-markdown-state" role="status">
          {t("markdown.rendering")}
        </div>
      </Show>
      <Show when={error()}>
        <div class="msg-tool-error" role="alert">
          {t("markdown.render_failed", { message: error() })}
        </div>
      </Show>
    </div>
  )
}

/** Static documents share the same asynchronous renderer as streamed prose. */
export function StaticTextPart(props: { text: string; images?: MarkdownImageReader; onFileLink?: MarkdownFileLinkHandler; onRendered?: MarkdownRenderedHandler;
  onNavigationReady?: (navigation: MarkdownNavigation | undefined) => void }) {
  return <StreamingMarkdownPart text={props.text} images={props.images} onFileLink={props.onFileLink} onRendered={props.onRendered}
    onNavigationReady={props.onNavigationReady} />
}
