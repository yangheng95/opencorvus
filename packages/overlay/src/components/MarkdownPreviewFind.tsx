import { batch, createEffect, createMemo, createSignal, createUniqueId, onCleanup, Show } from "solid-js"
import { handleDocumentFindKey, DocumentMatchButtons } from "./DocumentFind"
import { formatDocumentFindCount } from "../utils/document-find"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"

function matches(region: HTMLElement, query: string) {
  const root = region.querySelector<HTMLElement>(":scope > [data-markdown-owner]")
  if (!root || !query.trim()) return []
  const ranges: Range[] = []
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu")
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let group: Element | null = null, text = ""
  let parts: { start: number; node: Text }[] = []
  function flush() {
    let i = 0
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length
      while (parts[i + 1]?.start <= match.index) i++
      const range = doc.createRange()
      range.setStart(parts[i].node, match.index - parts[i].start)
      while (parts[i + 1]?.start < end) i++
      range.setEnd(parts[i].node, end - parts[i].start)
      ranges.push(range)
    }
    text = ""
    parts = []
  }
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const node = current as Text
    const element = node.parentElement!
    if (!node.length || element.closest("[data-markdown-owner]") !== root ||
      element.closest('button,textarea,input,style,script,[hidden],[inert],[aria-hidden="true"],[role="status"]') ||
      !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
    const parent = element.closest("p,li,td,th,h1,h2,h3,h4,h5,h6,pre,[data-markdown-index]")
    if (parent !== group) { flush(); group = parent }
    parts.push({ start: text.length, node })
    text += node.data
  }
  flush()
  return ranges
}

function findOuterVerticalScroller(start: HTMLElement | null): HTMLElement | undefined {
  let current = start
  while (current && current !== current.ownerDocument.body && current !== current.ownerDocument.documentElement) {
    const style = current.ownerDocument.defaultView?.getComputedStyle(current)
    const overflowY = style?.overflowY ?? ""
    if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && current.scrollHeight > current.clientHeight + 1) {
      return current
    }
    current = current.parentElement
  }
  return undefined
}

function visibleReadableBounds(region: HTMLElement, outer: HTMLElement | undefined): { top: number; bottom: number } {
  const doc = region.ownerDocument
  const viewHeight = doc.defaultView?.innerHeight ?? 0
  let top = 0
  let bottom = viewHeight > 0 ? viewHeight : region.getBoundingClientRect().bottom
  if (outer) {
    const outerRect = outer.getBoundingClientRect()
    top = Math.max(top, outerRect.top)
    bottom = Math.min(bottom, outerRect.bottom)
  }
  const composer = doc.querySelector<HTMLElement>("#solidChatComposer, .chat-composer")
  if (composer && composer.isConnected && !composer.contains(region)) {
    const composerRect = composer.getBoundingClientRect()
    if (composerRect.height > 0 && composerRect.top < bottom && composerRect.top > top + 32) {
      bottom = Math.min(bottom, composerRect.top - 12)
    }
  }
  return { top, bottom }
}

export interface MarkdownPreviewFindControls {
  open: () => void
  close: (options?: { restoreFocus?: boolean }) => void
}

export function MarkdownPreviewFind(props: {
  region?: HTMLElement
  revision?: unknown
  onReady?: (controls?: MarkdownPreviewFindControls) => void
  onOpen?: () => void
  onActiveMatchChange?: (range: Range | null) => void
}) {
  const [opened, setOpened] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [index, setIndex] = createSignal(0)
  const [visibilityVersion, setVisibilityVersion] = createSignal(0)
  let input: HTMLInputElement | undefined
  let origin: HTMLElement | undefined
  const key = "md-find-" + createUniqueId().replace(/[^\w-]/g, "")
  const active = key + "-current"
  createEffect(() => {
    const region = props.region
    if (!region || !opened()) return
    let wasVisible = region.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    const syncVisibility = () => {
      if (!region.isConnected) return
      const nowVisible = region.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      if (nowVisible && !wasVisible) setVisibilityVersion((v) => v + 1)
      wasVisible = nowVisible
    }
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncVisibility) : undefined
    resizeObserver?.observe(region)
    const intersectionObserver =
      typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(syncVisibility) : undefined
    intersectionObserver?.observe(region)
    onCleanup(() => {
      resizeObserver?.disconnect()
      intersectionObserver?.disconnect()
    })
  })
  const results = createMemo(() => {
    const root = props.region
    visibilityVersion()
    return opened() && props.revision && root ? matches(root, query()) : []
  })
  const number = createMemo(() => new Intl.NumberFormat(localeTag(), { useGrouping: false }))
  const current = () => Math.min(index(), results().length - 1)
  const open = () => {
    if (!opened()) {
      const focus = document.activeElement
      origin = focus instanceof HTMLElement && props.region?.contains(focus) ? focus : props.region
    }
    props.onOpen?.()
    setOpened(true)
    queueMicrotask(() => {
      if (!input?.isConnected) return
      input.focus()
      input.select()
    })
  }
  const close = (options?: { restoreFocus?: boolean }) => {
    batch(() => {
      setOpened(false)
      setQuery("")
      setIndex(0)
    })
    if (options?.restoreFocus !== false && origin?.isConnected) origin.focus({ preventScroll: true })
  }
  const step = (previous: boolean) => {
    const count = results().length
    if (count) setIndex((current() + (previous ? -1 : 1) + count) % count)
  }
  const keydown = (event: KeyboardEvent) => handleDocumentFindKey(event, {
    input, opened: opened(), query: query(), open, close, step,
  })
  createEffect(() => {
    const region = props.region
    if (!region) return
    region.addEventListener("keydown", keydown)
    props.onReady?.({ open, close })
    onCleanup(() => {
      region.removeEventListener("keydown", keydown)
      props.onReady?.()
    })
  })
  createEffect(() => {
    const all = results()
    if (!all.length) return
    const highlight = new Highlight()
    for (const range of all) highlight.add(range)
    CSS.highlights.set(key, highlight)
    onCleanup(() => CSS.highlights.delete(key))
  })
  createEffect(() => {
    const range = results()[current()], region = props.region
    if (!range || !region) {
      props.onActiveMatchChange?.(null)
      return
    }
    props.onActiveMatchChange?.(range)
    const selected = new Highlight(range)
    selected.priority = 1
    CSS.highlights.set(active, selected)
    // Reveal horizontally across any inner scroll containers (e.g. wide tables) between the match and preview.
    let horizNode: HTMLElement | null =
      range.commonAncestorContainer instanceof HTMLElement
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement
    while (horizNode && (region.contains(horizNode) || horizNode === region)) {
      if (horizNode.scrollWidth > horizNode.clientWidth + 1) {
        const style = horizNode.ownerDocument.defaultView?.getComputedStyle(horizNode)
        const overflowX = style?.overflowX ?? ""
        if (overflowX === "auto" || overflowX === "scroll" || overflowX === "overlay") {
          const hRect = horizNode.getBoundingClientRect()
          const rRect = range.getBoundingClientRect()
          const pad = Math.min(24, Math.max(8, (horizNode.clientWidth - rRect.width) / 4))
          if (rRect.right > hRect.right - pad) {
            horizNode.scrollLeft += rRect.right - (hRect.right - pad)
          } else if (rRect.left < hRect.left + pad) {
            horizNode.scrollLeft -= (hRect.left + pad) - rRect.left
          }
        }
      }
      if (horizNode === region) break
      horizNode = horizNode.parentElement
    }
    const outer = findOuterVerticalScroller(region.parentElement)
    const bounds = visibleReadableBounds(region, outer)
    const regionRect = region.getBoundingClientRect()
    const visibleTop = Math.max(regionRect.top, bounds.top)
    const visibleBottom = Math.min(regionRect.bottom, bounds.bottom)
    const rect = range.getBoundingClientRect()
    if (visibleBottom > visibleTop + rect.height) {
      const targetTop = visibleTop + (visibleBottom - visibleTop - rect.height) / 2
      region.scrollTop += rect.top - targetTop
    } else {
      region.scrollTop += rect.top - regionRect.top - (region.clientHeight - rect.height) / 2
    }
    if (outer) {
      const afterRect = range.getBoundingClientRect()
      const nextBounds = visibleReadableBounds(region, outer)
      const margin = Math.min(24, Math.max(8, (nextBounds.bottom - nextBounds.top - afterRect.height) / 3))
      if (afterRect.bottom > nextBounds.bottom - margin || afterRect.top < nextBounds.top + margin) {
        const targetTop = nextBounds.top + Math.max(margin, (nextBounds.bottom - nextBounds.top - afterRect.height) / 2)
        outer.scrollTop += afterRect.top - targetTop
      }
    }
    onCleanup(() => {
      CSS.highlights.delete(active)
      props.onActiveMatchChange?.(null)
    })
  })
  return <Show when={opened()}>
    <div class="document-tools document-tools--find" role="search" onKeyDown={keydown}>
      <style>{'::highlight(' + key + '){background-color:var(--accent-dim)}::highlight(' + active + '){background-color:var(--accent);color:var(--surface)}'}</style>
      <SearchField
        size="sm"
        clearable
        spellcheck={false}
        autocomplete="off"
        autocapitalize="off"
        class="document-tools__search"
        inputRef={el => { input = el }}
        inputDataUI="document-find-input"
        clearDataUI="document-find-clear"
        value={query()}
        ariaLabel={t("artifact.file.find")}
        placeholder={t("artifact.file.find")}
        onValueChange={value => batch(() => { setIndex(0); setQuery(value) })}
        onClear={() => batch(() => { setIndex(0); setQuery("") })}
        onKeyDown={keydown}
      />
      <span class="document-tools__count" role="status">{!query().trim() ? "" : results().length
        ? formatDocumentFindCount(current() + 1, results().length, (value) => number().format(value))
        : t("artifact.file.find_empty")}</span>
      <div class="document-tools__actions">
        <DocumentMatchButtons step={step} disabled={!results().length} />
        <Button type="button" variant="ghost" size="icon" tone="neutral" data-ui="document-find-close" aria-label={t("artifact.file.find_close")} title={t("artifact.file.find_close")} onClick={() => close()}>
          <Icon name="close" size="compact" />
        </Button>
      </div>
    </div>
  </Show>
}
