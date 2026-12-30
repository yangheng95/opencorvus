/** @jsxImportSource solid-js */
import type { TaskMarker } from "../utils/markdown-source-map"
import { ViewportContent } from "./ViewportContent"
import { createEffect, createMemo, Index, onCleanup, Show, type JSX } from "solid-js"
import { MARKDOWN_FILE_HREF_ATTRIBUTE } from "../utils/file-reference"
import { Icon } from "./ui/Icon"
import { t } from "../utils/i18n"
import { markdownSectionIndex, markdownSections } from "../utils/markdown-section"
import { createStreamingTextPartModel } from "./text-part-model"
import { MarkdownBlock, type MarkdownImageReader } from "./MarkdownDocumentImages"

function parseStandaloneSourceFilePath(html: string): string | undefined {
  const trimmed = html.trim().replace(/^<p>([\s\S]*)<\/p>$/i, "$1").trim()
  const match = /^&lt;source-file\b[^>]*\bpath=(?:&quot;|"|&#34;|&#x22;)([^"&<]+)(?:&quot;|"|&#34;|&#x22;)[\s\S]*\/&gt;$/i.exec(trimmed)
  return match?.[1]?.trim() || undefined
}

function sourceFileDisplayName(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/").replace(/\/+$/, "")
  const lastSlash = normalized.lastIndexOf("/")
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized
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

export type MarkdownSectionNavigateHandler = (result: "found" | "missing", fragment: string) => void

export interface MarkdownNavigation {
  sections: readonly { label: string; fragment: string; depth: number }[]
  revealSection: (fragment: string) => boolean
}

/** Worker-backed Markdown formats every accepted token, including a growing tail.
 * DOM insertion is spread across frames for both streaming and loaded text. */

export function TextPart(props: { text: string; streaming?: boolean; trailing?: JSX.Element; userInput?: boolean }) {
  const heavy = createMemo(() => props.text.length > 4096 || props.text.includes("```") || props.text.includes("~~~"))
  return (
    <Show when={heavy()} fallback={<StreamingMarkdownPart {...props} />}>
      <ViewportContent estimate={120}>
        <StreamingMarkdownPart {...props} windowed />
      </ViewportContent>
    </Show>
  )
}

function StreamingMarkdownPart(props: {
  document?: boolean
  model?: ReturnType<typeof createStreamingTextPartModel>
  onTask?: (task: TaskMarker, source: string) => boolean
  windowed?: boolean
  ordinal?: number
  text: string
  userInput?: boolean
  streaming?: boolean
  className?: string
  trailing?: JSX.Element
  images?: MarkdownImageReader
  onFileLink?: MarkdownFileLinkHandler
  onRendered?: MarkdownRenderedHandler
  onSectionNavigate?: MarkdownSectionNavigateHandler
  onNavigationReady?: (navigation: MarkdownNavigation | undefined) => void
}) {
  const { frozenHtml, pending, error } = props.model ?? createStreamingTextPartModel(props)
  const long = createMemo(() => props.windowed && frozenHtml().length > 48)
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
    const fragment = href.slice(1)
    const found = revealMarkdownSection(owner, fragment)
    props.onSectionNavigate?.(found ? "found" : "missing", fragment)
  }

  return (
    <div ref={owner} class={props.className || "msg-text"} data-markdown-owner="true" on:click={navigateSection}
      data-markdown-rendering={pending() ? "true" : undefined}>
      <Index each={frozenHtml()}>
        {(block, index) => {
          const html = () => {
            const value = block()
            return typeof value === "string" ? value : "html" in value ? value.html : ""
          }
          const source = () => {
            const value = block()
            return typeof value !== "string" && "html" in value ? value.source : undefined
          }
          const sourceFilePath = () => parseStandaloneSourceFilePath(html())
          const content = () => (
            <Show
              when={sourceFilePath()}
              fallback={
                <MarkdownBlock
                  ordinal={props.ordinal ?? index}
                  source={source()}
                  taskSource={props.text}
                  onTask={!pending() && !error() ? props.onTask : undefined}
                  class="md-frozen-block"
                  html={html()}
                  images={props.images}
                  streaming={props.streaming}
                />
              }
            >
              {(filePath) => (
                <div class="md-frozen-block md-frozen-block--source-file" data-ui="source-file-inline-ref">
                  <Show
                    when={props.onFileLink}
                    fallback={
                      <span class="source-file-inline-chip" title={filePath()}>
                        <Icon name="file-document" size="compact" />
                        <span>{sourceFileDisplayName(filePath())}</span>
                      </span>
                    }
                  >
                    {(onFileLink) => (
                      <a
                        class="source-file-inline-chip"
                        href={`#${encodeURIComponent(filePath())}`}
                        {...{ [MARKDOWN_FILE_HREF_ATTRIBUTE]: filePath() }}
                        title={filePath()}
                        onClick={(event) => {
                          event.preventDefault()
                          onFileLink()(filePath(), event.currentTarget)
                        }}
                      >
                        <Icon name="file-document" size="compact" />
                        <span>{sourceFileDisplayName(filePath())}</span>
                      </a>
                    )}
                  </Show>
                </div>
              )}
            </Show>
          )
          const code = () => {
            const value = block()
            return typeof value === "string" || !("code" in value) ? undefined : value
          }
          return (
            <Show when={code()} fallback={
              <Show when={long() && !/^<h[1-6]\b/.test(html())} fallback={content()}>
                <ViewportContent ordinal={index} estimate={52}>{content()}</ViewportContent>
              </Show>
            }>
              {(source) => (
                <ViewportContent ordinal={index} estimate={Math.min(540, 32 + source().lines * 20)}>
                  <StreamingMarkdownPart ordinal={index} text={source().code} streaming={props.streaming} images={props.images} />
                </ViewportContent>
              )}
            </Show>
          )
        }}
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
export function StaticTextPart(props: {
  model?: ReturnType<typeof createStreamingTextPartModel>
  onTask?: (task: TaskMarker, source: string) => boolean
  text: string
  images?: MarkdownImageReader
  onFileLink?: MarkdownFileLinkHandler
  onRendered?: MarkdownRenderedHandler
  onSectionNavigate?: MarkdownSectionNavigateHandler
  onNavigationReady?: (navigation: MarkdownNavigation | undefined) => void
}) {
  return (
    <StreamingMarkdownPart
      document={!!props.onNavigationReady}
      model={props.model}
      onTask={props.onTask}
      text={props.text}
      images={props.images}
      onFileLink={props.onFileLink}
      onRendered={props.onRendered}
      onSectionNavigate={props.onSectionNavigate}
      onNavigationReady={props.onNavigationReady}
    />
  )
}
