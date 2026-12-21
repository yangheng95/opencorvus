import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { copyText } from "../../services/clipboard"
import { detectedPortsForTerminal } from "../../services/detected-ports"
import { parsePackageScripts, type TerminalPanelProps } from "./model"

export function createTerminalPanelController(props: TerminalPanelProps) {
  const [split, setSplit] = createSignal(false)
  const [focused, setFocused] = createSignal<0 | 1>(0)
  const [ratio, setRatio] = createSignal(50)
  const [wide, setWide] = createSignal(false)
  const directory = createMemo(() => props.directory().trim())
  const ports = createMemo(() => detectedPortsForTerminal(props.tabID))
  const [copyStatus, setCopyStatus] = createSignal<{ url: string; failed: boolean }>()
  let copyTimer: ReturnType<typeof setTimeout>
  onCleanup(() => clearTimeout(copyTimer))

  async function copyPort(url: string) {
    try {
      await copyText(url)
      setCopyStatus({ url, failed: false })
    } catch {
      setCopyStatus({ url, failed: true })
    }
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => setCopyStatus(undefined), 1800)
  }
  let toolbar!: HTMLDivElement
  let panes: HTMLDivElement

  function toggleSplit() {
    setFocused(split() ? 0 : 1)
    setSplit((value) => !value)
  }

  function resize(percent: number) {
    setRatio(Math.max(25, Math.min(75, percent)))
  }

  function observePanes(element: HTMLDivElement) {
    panes = element
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 640))
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  }

  const [project, setProject] = createSignal<ReturnType<typeof parsePackageScripts>>()
  createEffect(
    on(
      () => [directory(), captureApiAuthority().revision] as const,
      ([dir]) => {
        setProject(undefined)
        if (!dir) return
        const authority = captureApiAuthority()
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        const query = new URLSearchParams({ path: "package.json", directory: dir, includeDiff: "false" })
        void apiJson(`file/content?${query.toString()}`, { authority, signal: controller.signal })
          .then((loaded) => {
            if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
            const data = loaded as { type?: string; content?: string }
            if (data.type === "text" && typeof data.content === "string") setProject(parsePackageScripts(data.content))
          })
          .catch(() => {
            // Projects without a root package.json simply omit the scripts section.
          })
      },
    ),
  )

  const bindings = {
    get toolbar() {
      return toolbar
    },
    set toolbar(value: typeof toolbar) {
      toolbar = value
    },
    get panes() {
      return panes
    },
  }
  return {
    split,
    focused,
    setFocused,
    ratio,
    wide,
    directory,
    ports,
    copyStatus,
    copyPort,
    toggleSplit,
    resize,
    observePanes,
    project,
    bindings,
  }
}
