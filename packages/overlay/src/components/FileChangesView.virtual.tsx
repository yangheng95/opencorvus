import { createEffect, onCleanup } from "solid-js"
import type { CustomContainerComponentProps, CustomItemComponentProps } from "virtua/solid"

export const VIRTUAL_CHANGE_ROW_THRESHOLD = 32
export const ESTIMATED_CHANGE_ROW_HEIGHT = 28
export const VIRTUAL_CHANGE_ROW_BUFFER_PIXELS = ESTIMATED_CHANGE_ROW_HEIGHT * 3

export function ChangesVirtualWindow(props: CustomContainerComponentProps) {
  const setRef = (node: HTMLDivElement) => {
    if (typeof props.ref === "function") props.ref(node)
  }
  return (
    <div ref={setRef} class="changes-list-virtual-window" style={props.style}>
      {props.children}
    </div>
  )
}

export function ChangesVirtualItem(props: CustomItemComponentProps & { onLayout: () => void }) {
  const setRef = (node: HTMLDivElement) => {
    if (typeof props.ref === "function") props.ref(node)
  }
  createEffect(() => {
    if (props.style.visibility === "hidden") return
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (!cancelled) props.onLayout()
    })
  })
  return (
    <div ref={setRef} class="changes-list-virtual-item" style={props.style}>
      {props.children}
    </div>
  )
}
