import { batch, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"

type Owner = {
  intersect: (visible: boolean) => void
  height: number
  syncLoadingState: () => void
}
const owners = new WeakMap<Element, Owner>()
let visibility: IntersectionObserver | undefined
let size: ResizeObserver | undefined

/** Preserve the last measured block box while releasing its worker, media and
 * remote readers. Observers are shared by all messages and Markdown blocks. */
export function ViewportContent(props: { estimate: number; ordinal?: number; filePartID?: string; children: JSX.Element }) {
  let host!: HTMLDivElement
  const [visible, setVisible] = createSignal(false)
  const [holdMinHeight, setHoldMinHeight] = createSignal(0)
  let loadingObserver: MutationObserver | undefined

  const stopLoadingObserver = () => {
    loadingObserver?.disconnect()
    loadingObserver = undefined
  }

  const syncLoadingState = () => {
    if (!host?.isConnected) return
    const loading = Boolean(host.querySelector('[data-viewport-loading="true"]'))
    if (!loading && host.firstChild && holdMinHeight() > 0) {
      setHoldMinHeight(0)
      stopLoadingObserver()
    }
  }

  const owner: Owner = {
    height: 0,
    syncLoadingState,
    intersect(inside) {
      if (!inside && (host.contains(document.activeElement) ||
        document.getSelection()?.containsNode(host, true))) return
      if (inside && !visible() && owner.height > 0) {
        // Hold the settled block height while async children (e.g. interactive
        // artifacts) refetch so transient loading rows cannot collapse and yank
        // reading position upward.
        setHoldMinHeight(owner.height)
        stopLoadingObserver()
        loadingObserver = new MutationObserver(() => syncLoadingState())
        loadingObserver.observe(host, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-viewport-loading"],
        })
      } else if (!inside) {
        setHoldMinHeight(0)
        stopLoadingObserver()
      }
      setVisible(inside)
      if (inside) queueMicrotask(syncLoadingState)
    },
  }
  onMount(() => {
    visibility ??= new IntersectionObserver(entries => batch(() => {
      for (const entry of entries) owners.get(entry.target)?.intersect(entry.isIntersecting)
    }))
    size ??= new ResizeObserver(entries => {
      for (const entry of entries) {
        const current = owners.get(entry.target)
        if (!current || !entry.contentRect.height || !entry.target.firstChild) continue
        if (entry.target.querySelector('[data-viewport-loading="true"]')) continue
        current.syncLoadingState()
        current.height = entry.contentRect.height
      }
    })
    owners.set(host, owner)
    visibility.observe(host)
    size.observe(host)
    onCleanup(() => {
      stopLoadingObserver()
      visibility?.unobserve(host)
      size?.unobserve(host)
      owners.delete(host)
    })
  })
  return (
    <div
      ref={host}
      data-file-part-id={props.filePartID}
      data-markdown-placeholder={props.ordinal}
      style={{
        display: "flow-root",
        height: visible() ? undefined : `${owner.height || props.estimate}px`,
        "min-height": visible() && holdMinHeight() > 0 ? `${holdMinHeight()}px` : undefined,
      }}
    >
      <Show when={visible()}>{props.children}</Show>
    </div>
  )
}
