import { batch, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"

type Owner = { intersect: (visible: boolean) => void; height: number }
const owners = new WeakMap<Element, Owner>()
let visibility: IntersectionObserver | undefined
let size: ResizeObserver | undefined

/** Preserve the last measured block box while releasing its worker, media and
 * remote readers. Observers are shared by all messages and Markdown blocks. */
export function ViewportContent(props: { estimate: number; ordinal?: number; children: JSX.Element }) {
  let host!: HTMLDivElement
  const [visible, setVisible] = createSignal(false)
  const owner: Owner = {
    height: 0,
    intersect(inside) {
      if (!inside && (host.contains(document.activeElement) ||
        document.getSelection()?.containsNode(host, true))) return
      setVisible(inside)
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
        current.height = entry.contentRect.height
      }
    })
    owners.set(host, owner)
    visibility.observe(host)
    size.observe(host)
    onCleanup(() => {
      visibility?.unobserve(host)
      size?.unobserve(host)
      owners.delete(host)
    })
  })
  return (
    <div ref={host} data-markdown-placeholder={props.ordinal} style={{ display: "flow-root", height: visible() ? undefined : `${owner.height || props.estimate}px` }}>
      <Show when={visible()}>{props.children}</Show>
    </div>
  )
}
