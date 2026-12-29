import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import { showAppDialog } from "../../services/app-dialog"
import { copyText } from "../../services/clipboard"
import { detectedPortsForTerminal } from "../../services/detected-ports"
import { loadFileEntries } from "../../services/file-workbench"
import { ownsTerminalCommands, terminalCommandSnapshot, terminalTabState } from "../../services/pty"
import { t } from "../../utils/i18n"
import { parsePackageScripts, type TerminalPanelProps } from "./model"

export async function loadProjectPackageScripts(
  directory: string,
  authority: ApiAuthority,
  signal: AbortSignal,
): Promise<ReturnType<typeof parsePackageScripts> | undefined> {
  const entries = await loadFileEntries(["package.json"], { directory, authority }, signal)
  if (signal.aborted || !isApiAuthorityCurrent(authority)) return undefined
  if (!entries.some((entry) => entry.path === "package.json" && entry.type === "file")) return undefined
  const query = new URLSearchParams({ path: "package.json", directory, includeDiff: "false" })
  const data = await apiJson<{ type?: string; content?: string }>(`file/content?${query.toString()}`, {
    authority,
    signal,
  })
  if (signal.aborted || !isApiAuthorityCurrent(authority)) return undefined
  return data.type === "text" && typeof data.content === "string" ? parsePackageScripts(data.content) : undefined
}

export function createTerminalPanelController(props: TerminalPanelProps) {
  const [split, setSplit] = createSignal(false)
  const [focused, setFocused] = createSignal<0 | 1>(0)
  const [ratio, setRatio] = createSignal(50)
  const [wide, setWide] = createSignal(false)
  const directory = createMemo(() => props.directory().trim())
  const ports = createMemo(() => detectedPortsForTerminal(props.tabID))
  const [copyStatus, setCopyStatus] = createSignal<{ url: string; failed: boolean }>()
  let disposed = false
  let copyGeneration = 0
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    disposed = true
    copyGeneration += 1
    clearTimeout(copyTimer)
  })

  async function copyPort(url: string) {
    if (disposed) return
    const generation = ++copyGeneration
    try {
      await copyText(url)
      if (disposed || generation !== copyGeneration) return
      setCopyStatus({ url, failed: false })
    } catch {
      if (disposed || generation !== copyGeneration) return
      setCopyStatus({ url, failed: true })
    }
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      if (!disposed && generation === copyGeneration) setCopyStatus(undefined)
    }, 1800)
  }
  let panelRoot: HTMLElement | undefined
  let toolbar!: HTMLDivElement
  let panes: HTMLDivElement
  let pendingSplitFocusTarget: 0 | 1 | undefined

  function panelContainsFocus(): boolean {
    const doc = panelRoot?.ownerDocument ?? document
    const active = doc.activeElement
    return Boolean(active && panelRoot?.contains(active))
  }

  function focusPane(index: 0 | 1) {
    if (pendingSplitFocusTarget !== undefined && pendingSplitFocusTarget !== index) {
      pendingSplitFocusTarget = undefined
    }
    setFocused(index)
  }

  function claimSplitFocus(index: 0 | 1): boolean {
    if (pendingSplitFocusTarget !== index) return false
    pendingSplitFocusTarget = undefined
    return true
  }

  let splitOccurrence = 0
  function toggleSplit() {
    const occurrence = ++splitOccurrence
    if (!split()) {
      pendingSplitFocusTarget = panelContainsFocus() ? 1 : undefined
      setFocused(1)
      setSplit(true)
      return
    }
    void closeSecondaryPane(occurrence)
  }

  async function closeSecondaryPane(occurrence: number) {
    const current = () => !disposed && split() && occurrence === splitOccurrence
    while (current()) {
      const snapshot = terminalCommandSnapshot(props.tabID, 1)
      if (snapshot.length) {
        const title = `${terminalTabState(props.tabID)?.title || t("right_dock.tool.terminal")} 2`
        const result = await showAppDialog({
          kind: "warning",
          title: t("terminal.close_running_title"),
          message: snapshot.map(({ command }) => t("terminal.close_running_message", { title, command })).join("\n\n"),
          cancel: true,
          okLabel: t("terminal.close_running_confirm"),
          okTone: "danger",
          openingGuard: current,
        })
        if (!result.confirmed || !current()) return
        if (!ownsTerminalCommands(props.tabID, snapshot, 1)) continue
      }
      pendingSplitFocusTarget = panelContainsFocus() ? 0 : undefined
      setFocused(0)
      setSplit(false)
      return
    }
  }

  const [panesSize, setPanesSize] = createSignal({ width: 0, height: 0 })

  function resize(percent: number, minPct = 25, maxPct = 75) {
    const low = Math.max(25, Math.min(50, minPct))
    const high = Math.min(75, Math.max(50, maxPct))
    const clampedLow = Math.min(low, high)
    const clampedHigh = Math.max(low, high)
    setRatio(Math.max(clampedLow, Math.min(clampedHigh, percent)))
  }

  function observePanes(element: HTMLDivElement) {
    panes = element
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setWide(entry.contentRect.width >= 640)
      setPanesSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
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
        void loadProjectPackageScripts(dir, authority, controller.signal)
          .then((parsed) => {
            if (disposed || controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
            if (parsed) setProject(parsed)
          })
          .catch(() => {
            // Transient I/O or aborted project switches omit the scripts section.
          })
      },
    ),
  )

  const bindings = {
    get panelRoot() {
      return panelRoot
    },
    set panelRoot(value: HTMLElement | undefined) {
      panelRoot = value
    },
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
    setFocused: focusPane,
    claimSplitFocus,
    panelContainsFocus,
    ratio,
    wide,
    panesSize,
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
