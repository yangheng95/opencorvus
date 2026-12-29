import { Show, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import type { Quotation } from "../services/quotation"
import { t } from "../utils/i18n"
import { isPlainEscapeKey } from "../utils/keyboard"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

function serializeQuotationRange(range: Range, fallbackText: string): string {
  const element = (node: Node) => (node instanceof Element ? node : node.parentElement)
  const ancestorMath = element(range.commonAncestorContainer)?.closest<HTMLElement>("[data-math-source]")
  if (ancestorMath?.dataset.mathSource) return ancestorMath.dataset.mathSource
  const fragment = range.cloneContents()
  const hasMath = Boolean(fragment.querySelector("[data-math-source], .katex, .katex-mathml"))
  if (!hasMath) return fallbackText
  for (const mathNode of Array.from(fragment.querySelectorAll<HTMLElement>("[data-math-source]"))) {
    const source = mathNode.dataset.mathSource
    if (source !== undefined) {
      mathNode.replaceWith(document.createTextNode(source))
    }
  }
  for (const mathml of Array.from(fragment.querySelectorAll(".katex-mathml"))) {
    mathml.remove()
  }
  const blocks = new Set(["P", "DIV", "LI", "TR", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE"])
  const chunks: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      chunks.push(node.nodeValue ?? "")
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return
    const tag = node.nodeType === Node.ELEMENT_NODE ? (node as Element).tagName : ""
    if (tag === "BR") {
      chunks.push("\n")
      return
    }
    const isBlock = blocks.has(tag)
    if (isBlock && chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) {
      chunks.push("\n")
    }
    for (const child of Array.from(node.childNodes)) walk(child)
    if (isBlock && chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) {
      chunks.push("\n")
    }
  }
  walk(fragment)
  const serialized = chunks.join("").replace(/\n+$/, "")
  return serialized.trim() ? serialized : fallbackText
}

export function QuotationSelection(props: {
  children: JSX.Element
  onQuote: (quotation: Quotation) => void
  onSideChat?: (quotation: Quotation) => void
}) {
  let root!: HTMLDivElement
  const [selection, setSelection] = createSignal<{ quote: Quotation; x: number; y: number }>()
  function readSelection() {
    const current = window.getSelection()
    if (!current || current.isCollapsed || !current.rangeCount || !current.toString().trim())
      return setSelection(undefined)
    const range = current.getRangeAt(0)
    const element = (node: Node) => (node instanceof Element ? node : node.parentElement)
    if ([range.startContainer, range.endContainer].some(node => element(node)?.closest("[data-document-selection-root]")))
      return setSelection(undefined)
    const start = element(range.startContainer)?.closest<HTMLElement>("[data-quotation-message]")
    const end = element(range.endContainer)?.closest<HTMLElement>("[data-quotation-message]")
    if (!start || start !== end || !root.contains(start)) return setSelection(undefined)
    const rect = range.getBoundingClientRect()
    const quote = {
      text: serializeQuotationRange(range, current.toString()),
      sessionID: start.dataset.quotationSession!,
      messageID: start.dataset.quotationMessage!,
    }
    if (!quote.sessionID || !quote.messageID) return setSelection(undefined)
    setSelection({
      quote,
      x: Math.max(12, Math.min(rect.left, window.innerWidth - 300)),
      y: Math.max(12, rect.top - 44),
    })
  }
  const clear = () => setSelection(undefined)
  function choose(side: boolean) {
    const value = selection()
    if (!value) return
    if (side) props.onSideChat?.(value.quote)
    else props.onQuote(value.quote)
    window.getSelection()?.removeAllRanges()
    clear()
  }
  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (!selection() || event.defaultPrevented || !isPlainEscapeKey(event)) return
    if (hasBlockingModalLayer()) return
    event.preventDefault()
    clear()
  }
  onMount(() => {
    document.addEventListener("selectionchange", readSelection)
    document.addEventListener("keydown", onDocumentKeyDown)
    window.addEventListener("scroll", clear, true)
    window.addEventListener("resize", clear)
  })
  onCleanup(() => {
    document.removeEventListener("selectionchange", readSelection)
    document.removeEventListener("keydown", onDocumentKeyDown)
    window.removeEventListener("scroll", clear, true)
    window.removeEventListener("resize", clear)
  })
  return (
    <div
      ref={root}
      class="quotation-scope"
      onKeyDown={(event) => {
        if (!event.defaultPrevented && isPlainEscapeKey(event)) clear()
      }}
    >
      {props.children}
      <Show when={selection()}>
        {(value) => (
          <Portal>
            <div
              class="quotation-toolbar"
              role="toolbar"
              aria-label={t("quotation.actions")}
              style={{ left: `${value().x}px`, top: `${value().y}px` }}
              onPointerDown={(event) => event.preventDefault()}
            >
              <Button variant="ghost" size="sm" tone="neutral" onClick={() => choose(false)}>
                <Icon name="quotation" />
                {t("quotation.quote")}
              </Button>
              <Show when={props.onSideChat}>
                <Button variant="ghost" size="sm" tone="neutral" onClick={() => choose(true)}>
                  <Icon name="side-chat" />
                  {t("side_chat.ask")}
                </Button>
              </Show>
            </div>
          </Portal>
        )}
      </Show>
    </div>
  )
}
