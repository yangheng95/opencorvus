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
  let toolbar!: HTMLDivElement
  let panes: HTMLDivElement

  let splitOccurrence = 0
  function toggleSplit() {
    const occurrence = ++splitOccurrence
    if (!split()) {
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
      setFocused(0)
      setSplit(false)
      return
    }
  }

  function resize(percent: number) {
    setRatio(Math.max(25, Math.min(75, percent)))
  }

  function observePanes(element: HTMLDivElement) {
    panes = element
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWide(entry.contentRect.width >= 640)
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
