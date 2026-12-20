import { onCleanup } from "solid-js"

export function createTargetPulse() {
  let cancel: (() => void) | undefined
  onCleanup(() => cancel?.())
  return (element: Element) => {
    cancel?.()
    const name = "conversation-agent-target--pulse"
    element.classList.add(name)
    const timer = setTimeout(() => cancel?.(), 1400)
    cancel = () => {
      clearTimeout(timer)
      element.classList.remove(name)
      cancel = undefined
    }
  }
}
