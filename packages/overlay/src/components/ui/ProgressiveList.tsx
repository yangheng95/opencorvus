import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Accessor, type JSX } from "solid-js"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "./Button"

const INITIAL_VISIBLE_ITEM_COUNT = 10

export interface ProgressiveListProps<T> {
  items: T[]
  initialVisibleCount?: number
  children: (item: T, index: Accessor<number>) => JSX.Element
  class?: string
  dataUi?: string
  disclosureScope?: string
  disclosureLabels?: {
    expand: (count: number, formattedCount: string) => string
    collapse: string
  }
  revealItem?: T
  onRevealReady?: () => void
  /** Optional owner for focus after keyboard or assistive activation of the disclosure. */
  onExpansionFocus?: (firstRevealed: T, list: HTMLElement) => void
}

export function ProgressiveList<T>(props: ProgressiveListProps<T>): JSX.Element {
  const [expansion, setExpansion] = createSignal<{ kind: "prefix" } | { kind: "item"; item: T } | { kind: "all" }>({
    kind: "prefix",
  })
  const visibleCount = () => props.initialVisibleCount ?? INITIAL_VISIBLE_ITEM_COUNT
  const hasOverflow = () => props.items.length > visibleCount()
  const visibleItems = createMemo(() => {
    const current = expansion()
    if (current.kind === "all") return props.items
    const prefix = props.items.slice(0, visibleCount())
    if (current.kind === "item" && props.items.indexOf(current.item) >= visibleCount()) prefix.push(current.item)
    return prefix
  })
  const remainingCount = () => props.items.length - visibleItems().length
  const expanded = () => hasOverflow() && remainingCount() === 0
  const disclosureText = createMemo(() => {
    if (expanded()) return props.disclosureLabels?.collapse ?? t("progressive_list.collapse")
    if (hasOverflow() && (props.disclosureScope || props.disclosureLabels)) {
      const count = remainingCount()
      const formattedCount = new Intl.NumberFormat(localeTag()).format(count)
      return (
        props.disclosureLabels?.expand(count, formattedCount) ??
        t("progressive_list.expand_count", { count: formattedCount })
      )
    }
    return t("progressive_list.expand")
  })
  const className = () => ["oc-progressive-list", props.class].filter(Boolean).join(" ")
  let disposed = false
  onCleanup(() => {
    disposed = true
  })
  createEffect(() => {
    const item = props.revealItem
    if (item === undefined) return
    const index = props.items.indexOf(item)
    if (index < 0) return
    setExpansion((current) =>
      current.kind === "all" ? current : index >= visibleCount() ? { kind: "item", item } : { kind: "prefix" },
    )
    queueMicrotask(() => {
      if (!disposed && props.revealItem === item && props.items.includes(item)) props.onRevealReady?.()
    })
  })

  function toggleExpansion(event: MouseEvent & { currentTarget: HTMLButtonElement }): void {
    if (expanded()) {
      setExpansion({ kind: "prefix" })
      return
    }
    if (!hasOverflow()) return
    const trigger = event.currentTarget
    const list = trigger.parentElement
    const shouldTransferFocus = event.detail === 0 && trigger.ownerDocument.activeElement === trigger
    const visible = new Set(visibleItems())
    const firstRevealedIndex = props.items.findIndex((item) => !visible.has(item))
    const firstRevealed = props.items[firstRevealedIndex]
    setExpansion({ kind: "all" })
    if (!list || !shouldTransferFocus || !props.onExpansionFocus) return
    queueMicrotask(() => {
      if (
        !disposed &&
        expanded() &&
        trigger.isConnected &&
        trigger.parentElement === list &&
        trigger.ownerDocument.activeElement === trigger &&
        props.items[firstRevealedIndex] === firstRevealed
      ) {
        props.onExpansionFocus?.(firstRevealed, list)
      }
    })
  }

  return (
    <div class={className()} data-ui={props.dataUi ?? "progressive-list"} data-expanded={expanded() ? "true" : "false"}>
      <For each={visibleItems()}>{props.children}</For>
      <Show when={hasOverflow()}>
        <Button
          type="button"
          variant="ghost"
          size="mini"
          tone="neutral"
          class="oc-progressive-list__toggle"
          data-ui="progressive-list-toggle"
          data-chrome="text-disclosure"
          aria-expanded={expanded()}
          aria-label={
            props.disclosureScope
              ? t("progressive_list.scoped_label", { action: disclosureText(), scope: props.disclosureScope })
              : undefined
          }
          onClick={toggleExpansion}
        >
          {disclosureText()}
        </Button>
      </Show>
    </div>
  )
}
