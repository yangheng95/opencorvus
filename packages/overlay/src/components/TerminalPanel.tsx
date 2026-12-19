import { FitAddon } from "@xterm/addon-fit"
import { Key } from "@solid-primitives/keyed"
import { SearchAddon, type ISearchResultChangeEvent } from "@xterm/addon-search"
import { Terminal, type IDisposable, type ILink } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Accessor } from "solid-js"
import { Portal } from "solid-js/web"
import { ApiAuthorityChangedError, apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { copyText } from "../services/clipboard"
import { clearDetectedPortsForTerminal, detectedPortsForTerminal, dismissDetectedPort, recordDetectedPorts } from "../services/detected-ports"
import { captureTerminalCommands } from "../services/terminal-command-capture"
import { formatErrorDetails } from "../services/diagnostics"
import { openFileEditor } from "../services/file-workbench"
import { getHostTransport } from "../services/host-transport-runtime"
import {
  clearTerminalTabState,
  createPtySession,
  listPtySessions,
  loadTerminalProfiles,
  openPtyOutputStream,
  quoteDirectoryForShell,
  removePtySession,
  renamePtySession,
  ownsTerminalInput,
  terminalStreamOutcome,
  type TerminalLaunch,
  type TerminalTabRuntimeState,
  resizePtySession,
  setTerminalTabState,
  terminalTabState,
  terminalProfileIconName,
  writePtyInput,
  type PtySessionInfo,
  type TerminalProfileInfo,
} from "../services/pty"
import {
  cleanTerminalOutputForCopy,
  formatTerminalCommandBlockForChat,
  formatTerminalContextForChat,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import type { StreamHandle } from "../services/host-transport"
import { observeAppliedTheme } from "../services/theme"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { localeTag, t } from "../utils/i18n"
import { createTerminalLineScanner, extractLocalServersFromText } from "../utils/terminal-ports"
import type { TerminalCommandBlock } from "../utils/terminal-shell-integration"
import { addTerminalSnippet, readTerminalSnippets, removeTerminalSnippet } from "../utils/terminal-snippets"
import {
  collectWrappedTerminalLine,
  findTerminalLinksInLine,
  mapLogicalSpanToBufferRange,
  resolveTerminalFileLink,
} from "../utils/terminal-links"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { Popover } from "./ui/Popover"
import { SearchField } from "./ui/SearchField"
import { SelectControl } from "./ui/SelectControl"
import { TextField } from "./ui/TextField"

const TERMINAL_FONT_SIZE_STORAGE_KEY = "opencorvus.terminal.fontSize"
const DEFAULT_TERMINAL_FONT_SIZE = 12.5
const MIN_TERMINAL_FONT_SIZE = 10
const MAX_TERMINAL_FONT_SIZE = 20

const TERMINAL_QUICK_COMMANDS: readonly { id: string; labelKey: string; command: string }[] = [
  { id: "git-status", labelKey: "terminal.quick.git_status", command: "git status -sb" },
  { id: "git-diff-stat", labelKey: "terminal.quick.git_diff_stat", command: "git diff --stat" },
  { id: "git-log", labelKey: "terminal.quick.git_log", command: "git log -n 10 --oneline" },
]

function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE
  return Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(size * 2) / 2))
}

function readStoredTerminalFontSize(): number {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY) : null
    if (!raw) return DEFAULT_TERMINAL_FONT_SIZE
    return clampTerminalFontSize(Number(raw))
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE
  }
}

const [sharedTerminalFontSize, setSharedTerminalFontSizeSignal] = createSignal<number>(readStoredTerminalFontSize())

function setSharedTerminalFontSize(size: number): void {
  const clamped = clampTerminalFontSize(size)
  setSharedTerminalFontSizeSignal(clamped)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, String(clamped))
    }
  } catch {
    // Ignore storage errors in private mode.
  }
}

interface ProjectPackageScript {
  name: string
  command: string
}

const PRIORITY_SCRIPT_ORDER = ["dev", "start", "test", "build", "typecheck", "lint", "check", "format"]

function parsePackageScripts(rawJson: string): { runner: "bun" | "pnpm" | "yarn" | "npm"; scripts: ProjectPackageScript[] } {
  try {
    const parsed = JSON.parse(rawJson) as { packageManager?: unknown; scripts?: unknown }
    const pm = typeof parsed.packageManager === "string" ? parsed.packageManager.toLowerCase() : ""
    const runner = pm.startsWith("bun") ? "bun" : pm.startsWith("pnpm") ? "pnpm" : pm.startsWith("yarn") ? "yarn" : "npm"
    if (!parsed.scripts || typeof parsed.scripts !== "object" || Array.isArray(parsed.scripts)) {
      return { runner, scripts: [] }
    }
    const list: ProjectPackageScript[] = Object.entries(parsed.scripts as Record<string, unknown>)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim().length > 0)
      .map(([name, command]) => ({ name, command }))
    list.sort((left, right) => {
      const li = PRIORITY_SCRIPT_ORDER.indexOf(left.name)
      const ri = PRIORITY_SCRIPT_ORDER.indexOf(right.name)
      if (li >= 0 && ri >= 0) return li - ri
      if (li >= 0) return -1
      if (ri >= 0) return 1
      return left.name.localeCompare(right.name)
    })
    return { runner, scripts: list }
  } catch {
    return { runner: "npm", scripts: [] }
  }
}

export interface TerminalPanelProps {
  tabID: string
  active: Accessor<boolean>
  directory: Accessor<string>
  initialProfileID?: string
  existingPtyID?: string
  initialTitle?: string
  initialRelativeDirectory?: string
  renameRequestRevision?: Accessor<number>
  onNewTerminal?: () => void
  onOpenUrl?: (url: string) => void
  onSessionBound?: (info: { ptyID: string; title: string; profileID?: string }) => void
}

function opaqueHexColor(host: HTMLElement, value: string, fallback: string): string {
  const canvas = document.createElement("canvas")
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return fallback
  const surface = getComputedStyle(host).getPropertyValue("--surface-inset").trim() || "#ffffff"
  context.fillStyle = surface
  context.fillRect(0, 0, 1, 1)
  context.fillStyle = value || fallback
  context.fillRect(0, 0, 1, 1)
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
  return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`
}

function resolveTerminalTheme(host: HTMLElement) {
  const style = getComputedStyle(host)
  const isDark = document.documentElement.dataset.theme === "dark"
  const background = opaqueHexColor(host, style.getPropertyValue("--surface-inset").trim(), isDark ? "#131315" : "#ffffff")
  const foreground = opaqueHexColor(host, style.getPropertyValue("--text").trim(), isDark ? "#ececef" : "#18181b")
  const cursor = opaqueHexColor(host, style.getPropertyValue("--accent").trim(), isDark ? "#ffffff" : "#18181b")
  const selectionBackground = isDark ? "rgba(255, 255, 255, 0.22)" : "rgba(24, 24, 27, 0.16)"
  return isDark
    ? {
        background,
        foreground,
        cursor,
        cursorAccent: background,
        selectionBackground,
        black: "#1e1e22",
        red: "#f87171",
        green: "#4ade80",
        yellow: "#facc15",
        blue: "#60a5fa",
        magenta: "#c084fc",
        cyan: "#22d3ee",
        white: "#e4e4e7",
        brightBlack: "#71717a",
        brightRed: "#fca5a5",
        brightGreen: "#86efac",
        brightYellow: "#fde047",
        brightBlue: "#93c5fd",
        brightMagenta: "#d8b4fe",
        brightCyan: "#67e8f9",
        brightWhite: "#fafafa",
      }
    : {
        background,
        foreground,
        cursor,
        cursorAccent: background,
        selectionBackground,
        black: "#18181b",
        red: "#dc2626",
        green: "#15803d",
        yellow: "#b45309",
        blue: "#2563eb",
        magenta: "#9333ea",
        cyan: "#0e7490",
        white: "#52525b",
        brightBlack: "#71717a",
        brightRed: "#ef4444",
        brightGreen: "#16a34a",
        brightYellow: "#b45309",
        brightBlue: "#2563eb",
        brightMagenta: "#9333ea",
        brightCyan: "#0891b2",
        brightWhite: "#27272a",
      }
}

function readRecentTerminalBufferText(term: Terminal | undefined, maxLines = 60): string {
  if (!term) return ""
  const buffer = term.buffer.active
  const end = buffer.length
  const start = Math.max(0, end - maxLines)
  const lines: string[] = []
  for (let i = start; i < end; i += 1) {
    const line = buffer.getLine(i)
    if (!line) continue
    lines.push(line.translateToString(true))
  }
  return lines.join("\n")
}

export function TerminalPanel(props: TerminalPanelProps) {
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
    setSplit(value => !value)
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
  createEffect(on(() => [directory(), captureApiAuthority().revision] as const, ([dir]) => {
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
  }))

  const pane = (index: 0 | 1) => (
    <TerminalPane {...props} paneIndex={index} toolbar={toolbar} project={project()}
      split={split()} focused={focused() === index} onFocusPane={() => setFocused(index)} toggleSplit={toggleSplit} />
  )

  return (
    <section class="terminal-panel" data-ui="terminal-panel" data-split={String(split())}
      data-status={terminalTabState(props.tabID)?.status ?? "idle"}
      aria-label={t("right_dock.tool.terminal")}
      onKeyDown={event => {
        if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === "Digit5" && directory()) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) toggleSplit()
        }
      }}>
      <Show when={directory()} fallback={
        <div class="right-dock-panel-empty">
          <span class="right-dock-panel-empty__icon" aria-hidden="true"><Icon name="terminal" size="medium" /></span>
          <strong>{t("right_dock.tool.terminal")}</strong>
          <p>{t("terminal.select_project")}</p>
        </div>
      }>
        <div ref={toolbar} />
        <Show when={ports().length}>
          <div class="terminal-panel__ports" data-ui="terminal-detected-ports">
            <For each={ports()}>
              {entry => (
                <div class="terminal-panel__port">
                  <button type="button" data-ui="terminal-port-open" title={t("terminal.port_open", { url: entry.url })}
                    aria-label={t("terminal.port_open", { url: entry.url })} onClick={() => props.onOpenUrl?.(entry.url)}>
                    <span class="local-server-dot" aria-hidden="true" />{entry.host}:{entry.port}
                  </button>
                  <button type="button" data-ui="terminal-port-copy" title={t("browser_preview.web.copy_url")}
                    aria-label={t("browser_preview.web.copy_url")} onClick={() => void copyPort(entry.url)}>
                    <Show when={copyStatus()?.url === entry.url} fallback={<Icon name="copy" size="compact" />}>
                      <span role="status">{t(copyStatus()?.failed ? "terminal.port_copy_failed" : "common.copied")}</span>
                    </Show>
                  </button>
                  <button type="button" data-ui="terminal-port-dismiss" title={t("common.dismiss")} aria-label={t("common.dismiss")}
                    onClick={() => dismissDetectedPort(entry.directory, entry.key)}>
                    <Icon name="close" size="compact" />
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>
        <div ref={observePanes} class="terminal-panel__panes" data-wide={String(wide())}
          style={split() ? { [wide() ? "grid-template-columns" : "grid-template-rows"]:
            `minmax(0, ${ratio()}fr) auto minmax(0, ${100 - ratio()}fr)` } : {}}>
          {pane(0)}
          <Show when={split()}>
            <div class="terminal-panel__divider" data-ui="terminal-split-resizer" role="separator" tabIndex={0}
              aria-label={t("terminal.resize_split")} aria-orientation={wide() ? "vertical" : "horizontal"}
              aria-valuemin={25} aria-valuemax={75} aria-valuenow={Math.round(ratio())}
              onPointerDown={event => {
                if (event.button !== 0) return
                event.preventDefault()
                event.currentTarget.setPointerCapture(event.pointerId)
              }}
              onPointerMove={event => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
                const rect = panes.getBoundingClientRect()
                resize(100 * (wide() ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height))
              }}
              onDblClick={() => resize(50)}
              onKeyDown={event => {
                const step = wide() ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
                if (!step.includes(event.key)) return
                event.preventDefault()
                resize(ratio() + (event.key === step[0] ? -5 : 5))
              }} />
            {pane(1)}
          </Show>
        </div>
      </Show>
    </section>
  )
}

function TerminalSnippets(props: { onRun: (command: string) => void }) {
  const [snippets, setSnippets] = createSignal(readTerminalSnippets())
  const [label, setLabel] = createSignal("")
  const [command, setCommand] = createSignal("")
  const [failed, setFailed] = createSignal(false)

  function update(id?: string) {
    try {
      setSnippets(id ? removeTerminalSnippet(id) : addTerminalSnippet({ label: label(), command: command() }))
      if (!id) {
        setLabel("")
        setCommand("")
      }
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }

  return (
    <section data-ui="terminal-snippets-section">
      <div class="right-dock-menu-heading">{t("terminal.saved_snippets")}</div>
      <form class="terminal-panel__snippet-form" data-ui="terminal-snippet-form"
        onKeyDown={event => event.stopPropagation()}
        onSubmit={event => {
          event.preventDefault()
          if (command().trim()) update()
        }}>
        <TextField.Root size="sm">
          <TextField.Input data-ui="terminal-snippet-label-input" aria-label={t("terminal.snippet_label")}
            placeholder={t("terminal.snippet_label")} value={label()} onInput={event => setLabel(event.currentTarget.value)} />
        </TextField.Root>
        <TextField.Root size="sm">
          <TextField.Input data-ui="terminal-snippet-command-input" aria-label={t("terminal.snippet_command")}
            placeholder={t("terminal.snippet_command")} value={command()} onInput={event => setCommand(event.currentTarget.value)} />
        </TextField.Root>
        <Button type="submit" variant="outline" size="sm" tone="neutral" data-ui="terminal-snippet-save"
          disabled={!command().trim()}>{t("common.save")}</Button>
      </form>
      <Show when={failed()}><Feedback tone="error">{t("terminal.snippet_failed")}</Feedback></Show>
      <For each={snippets()}>
        {snippet => (
          <div class="terminal-panel__snippet">
            <DropdownMenu.Item as="button" type="button" class="right-dock-menu-item terminal-panel__script-item"
              data-ui="terminal-snippet-item" title={snippet.command} onSelect={() => props.onRun(snippet.command)}>
              <Icon name="run" size="compact" />
              <span class="terminal-panel__script-name">{snippet.label}</span>
              <Show when={snippet.command !== snippet.label}>
                <span class="terminal-panel__script-cmd">{snippet.command}</span>
              </Show>
            </DropdownMenu.Item>
            <Button type="button" variant="ghost" size="icon" tone="neutral" data-ui="terminal-snippet-delete"
              title={t("common.delete")} aria-label={t("terminal.delete_snippet", { label: snippet.label })}
              onClick={() => update(snippet.id)}>
              <Icon name="delete" size="compact" />
            </Button>
          </div>
        )}
      </For>
    </section>
  )
}

interface TerminalPaneProps extends TerminalPanelProps {
  paneIndex: 0 | 1
  toolbar: HTMLDivElement
  split: boolean
  focused: boolean
  onFocusPane: () => void
  toggleSplit: () => void
  project?: ReturnType<typeof parsePackageScripts>
}

function TerminalPane(props: TerminalPaneProps) {
  const primary = props.paneIndex === 0
  let capture: ReturnType<typeof captureTerminalCommands> | undefined
  const [blocks, setBlocks] = createSignal<readonly TerminalCommandBlock[]>([])
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const clearPorts = () => clearDetectedPortsForTerminal(props.tabID, props.paneIndex)
  const clearTab = () => { if (primary) clearTerminalTabState(props.tabID) }
  let viewportHost: HTMLDivElement | undefined
  let searchInputRef: HTMLInputElement | undefined
  let renameInputRef: HTMLInputElement | undefined
  let terminal: Terminal | undefined
  let fitAddon: FitAddon | undefined
  let searchAddon: SearchAddon | undefined
  let searchResultsSub: IDisposable | undefined
  let dataInputSub: IDisposable | undefined
  let selectionSub: IDisposable | undefined
  let scrollSub: IDisposable | undefined
  let linkProviderSub: IDisposable | undefined
  let resizeObserver: ResizeObserver | undefined
  let stopThemeObserver: (() => void) | undefined
  let outputStream: StreamHandle | undefined
  let resizeTimer: ReturnType<typeof setTimeout> | undefined
  let copyFeedbackTimer: ReturnType<typeof setTimeout> | undefined
  let sessionGeneration = 0
  let disposed = false
  let consumedExistingPtyID = false
  let sentInitialDirectory = false
  let activeSessionRef: TerminalLaunch | undefined
  let pendingInputBuffer = ""
  let pendingInputScheduled = false
  let inputWriteTail = Promise.resolve()

  const [profiles, setProfiles] = createSignal<TerminalProfileInfo[]>([])
  const [selectedProfileID, setSelectedProfileID] = createSignal(props.initialProfileID ?? "")
  const [customTitle, setCustomTitle] = createSignal(primary ? props.initialTitle?.trim() ?? "" : "")
  const [renaming, setRenaming] = createSignal(false)
  const [renameDraft, setRenameDraft] = createSignal("")
  const [session, setSession] = createSignal<PtySessionInfo | null>(null)
  const [status, setStatus] = createSignal<"idle" | TerminalTabRuntimeState["status"]>("idle")
  const [exitCode, setExitCode] = createSignal<number | null>(null)
  const [errorDetails, setErrorDetails] = createSignal<string>("")
  const [errorSummary, setErrorSummary] = createSignal<string>("")
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [searchQuery, setSearchQuery] = createSignal("")
  const [searchCaseSensitive, setSearchCaseSensitive] = createSignal(false)
  const [searchRegex, setSearchRegex] = createSignal(false)
  const [searchResults, setSearchResults] = createSignal<ISearchResultChangeEvent>({
    resultIndex: -1,
    resultCount: 0,
  })
  const [hasSelection, setHasSelection] = createSignal(false)
  const [scrolledUp, setScrolledUp] = createSignal(false)

  function adjustTerminalFontSize(delta: number) {
    setSharedTerminalFontSize(sharedTerminalFontSize() + delta)
  }

  function resetTerminalFontSize() {
    setSharedTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE)
  }

  function runCommandInTerminal(command: string) {
    const submit = (target?: TerminalLaunch) => {
      if (disposed || status() !== "running" || !ownsTerminalInput(target, activeSessionRef, sessionGeneration)) return
      capture?.onCommand(command)
      enqueueInput(`${command}\r`)
      terminal?.focus()
    }
    if (status() === "running") submit(activeSessionRef)
    else if (status() !== "starting" && status() !== "disconnected") {
      void startSession(selectedProfileID() || undefined).then(submit)
    }
  }

  createEffect(() => {
    const size = sharedTerminalFontSize()
    if (!terminal) return
    if (terminal.options.fontSize !== size) {
      terminal.options.fontSize = size
      fitScheduler.schedule()
    }
  })

  const [copiedSelection, setCopiedSelection] = createSignal(false)

  const currentDirectory = createMemo(() => props.directory().trim())
  const shortDirectory = createMemo(() => {
    const dir = currentDirectory()
    if (!dir) return ""
    const parts = dir.replace(/\\/g, "/").split("/").filter(Boolean)
    return parts.at(-1) || dir
  })

  const activeProfile = createMemo(() => {
    const id = selectedProfileID()
    return profiles().find((item) => item.id === id) ?? profiles()[0] ?? null
  })

  const resolvedTitle = createMemo(
    () => customTitle() || session()?.title || activeProfile()?.label || t("right_dock.tool.terminal"),
  )

  const searchStatusText = createMemo(() => {
    if (!searchQuery()) return ""
    const { resultIndex, resultCount } = searchResults()
    if (!resultCount) return t("artifact.terminal.no_matches")
    const formatter = new Intl.NumberFormat(localeTag())
    const count = formatter.format(resultCount)
    return resultIndex >= 0
      ? t("artifact.terminal.active_match", { current: formatter.format(resultIndex + 1), count })
      : t("artifact.terminal.highlighted_matches", { count })
  })

  function publishTabState(nextStatus: TerminalTabRuntimeState["status"], nextExitCode?: number | null) {
    if (!primary) return
    const profile = activeProfile()
    const current = session()
    const title = customTitle() || current?.title || profile?.label || t("right_dock.tool.terminal")
    setTerminalTabState(props.tabID, {
      status: nextStatus,
      title,
      profileID: profile?.id || selectedProfileID() || undefined,
      profileIcon: terminalProfileIconName(profile?.icon),
      ptyID: current?.id,
      directory: activeSessionRef?.directory,
      authority: activeSessionRef?.authority,
      exitCode: nextExitCode ?? null,
    })
  }

  function updateScrollState() {
    if (!terminal) {
      setScrolledUp(false)
      return
    }
    const buffer = terminal.buffer.active
    setScrolledUp(buffer.baseY - buffer.viewportY > 2)
  }

  function applyTerminalTheme() {
    if (!terminal || !viewportHost) return
    const style = getComputedStyle(viewportHost)
    terminal.options.fontFamily = style.getPropertyValue("--mono").trim() || "monospace"
    terminal.options.theme = resolveTerminalTheme(viewportHost)
  }

  function sendRemoteResize(target: { ptyID: string; directory: string; authority: ApiAuthority }, cols: number, rows: number) {
    if (disposed || activeSessionRef !== target || !isApiAuthorityCurrent(target.authority)) return
    void resizePtySession({
      directory: target.directory,
      ptyID: target.ptyID,
      cols,
      rows,
      authority: target.authority,
    }).catch(() => undefined)
  }

  function scheduleRemoteResize(immediate = false) {
    const target = activeSessionRef
    if (!target || !terminal || status() !== "running") return
    const cols = terminal.cols
    const rows = terminal.rows
    if (cols < 2 || rows < 1) return
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
    if (immediate) {
      sendRemoteResize(target, cols, rows)
      return
    }
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined
      sendRemoteResize(target, cols, rows)
    }, 100)
  }

  const fitScheduler = createAnimationFrameScheduler(() => {
    if (disposed || !terminal || !fitAddon || !viewportHost) return
    if (!props.active()) return
    const rect = viewportHost.getBoundingClientRect()
    if (rect.width < 24 || rect.height < 24) return
    const prevCols = terminal.cols
    const prevRows = terminal.rows
    try {
      fitAddon.fit()
    } catch {
      return
    }
    if (terminal.cols !== prevCols || terminal.rows !== prevRows) {
      scheduleRemoteResize()
    }
  })

  function flushInputQueue() {
    pendingInputScheduled = false
    const chunk = pendingInputBuffer
    pendingInputBuffer = ""
    const target = activeSessionRef
    if (!chunk || !target || disposed || !isApiAuthorityCurrent(target.authority)) return
    inputWriteTail = inputWriteTail
      .then(async () => {
        if (disposed || activeSessionRef !== target || !isApiAuthorityCurrent(target.authority)) return
        await writePtyInput({
          directory: target.directory,
          ptyID: target.ptyID,
          data: chunk,
          authority: target.authority,
        })
      })
      .catch((error) => {
        if (
          disposed ||
          activeSessionRef !== target ||
          !isApiAuthorityCurrent(target.authority) ||
          status() !== "running" ||
          error instanceof ApiAuthorityChangedError
        ) {
          return
        }
        setErrorSummary(t("terminal.stream_error"))
        setErrorDetails(formatErrorDetails(error))
      })
  }

  function enqueueInput(data: string) {
    if (!data || !activeSessionRef || status() !== "running") return
    pendingInputBuffer += data
    if (!pendingInputScheduled) {
      pendingInputScheduled = true
      queueMicrotask(flushInputQueue)
    }
  }

  function teardownActiveSession(terminateRemote: boolean) {
    clearPorts()
    capture?.clear()
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
    outputStream?.close("consumer-dispose")
    outputStream = undefined
    pendingInputBuffer = ""
    const previous = activeSessionRef
    activeSessionRef = undefined
    if (terminateRemote && previous && !previous.exited && isApiAuthorityCurrent(previous.authority)) {
      void removePtySession({
        directory: previous.directory,
        ptyID: previous.ptyID,
        authority: previous.authority,
      }).catch(() => undefined)
    }
  }

  function openRename() {
    setRenameDraft(resolvedTitle())
    setRenaming(true)
    queueMicrotask(() => {
      renameInputRef?.focus({ preventScroll: true })
      renameInputRef?.select()
    })
  }

  async function commitRename() {
    const nextTitle = renameDraft().trim()
    setRenaming(false)
    if (!nextTitle || nextTitle === resolvedTitle()) {
      terminal?.focus()
      return
    }
    setCustomTitle(nextTitle)
    const target = activeSessionRef
    if (target && isApiAuthorityCurrent(target.authority)) {
      try {
        const updated = await renamePtySession({
          directory: target.directory,
          ptyID: target.ptyID,
          title: nextTitle,
          authority: target.authority,
        })
        if (!disposed && activeSessionRef === target) {
          setSession(updated)
          if (primary) props.onSessionBound?.({
            ptyID: updated.id,
            title: nextTitle,
            profileID: selectedProfileID() || undefined,
          })
        }
      } catch {
        // Keep local tab title even if remote PTY already exited.
      }
    }
    const currentStatus = status()
    if (currentStatus !== "idle") publishTabState(currentStatus, exitCode())
    terminal?.focus()
  }

  function sendTerminalToChat() {
    const selection = terminal?.hasSelection() ? terminal.getSelection() : ""
    const fromSelection = Boolean(selection.trim())
    const text = fromSelection ? selection : readRecentTerminalBufferText(terminal)
    const formatted = formatTerminalContextForChat({
      title: resolvedTitle(),
      directory: currentDirectory(),
      exitCode: status() === "exited" ? exitCode() : undefined,
      text,
      fromSelection,
    })
    if (formatted) {
      sendContextToChat(formatted)
      if (fromSelection) terminal?.clearSelection()
    }
  }

  function copyTerminalSelection() {
    const selection = terminal?.hasSelection() ? terminal.getSelection() : ""
    const fromSelection = Boolean(selection)
    const text = fromSelection ? selection : cleanTerminalOutputForCopy(readRecentTerminalBufferText(terminal), 80)
    if (!text) return
    void copyText(text)
      .then(() => {
        if (disposed) return
        setCopiedSelection(true)
        if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
        copyFeedbackTimer = setTimeout(() => setCopiedSelection(false), 1600)
        if (fromSelection) terminal?.clearSelection()
        terminal?.focus()
      })
      .catch(() => undefined)
  }

  async function startSession(requestedProfileID?: string, options?: { tryReattachPtyID?: string; reconnect?: TerminalLaunch }): Promise<TerminalLaunch | undefined> {
    const directory = currentDirectory()
    if (!directory) {
      teardownActiveSession(true)
      setSession(null)
      setStatus("idle")
      setExitCode(null)
      setErrorSummary("")
      setErrorDetails("")
      clearTab()
      return
    }

    const reconnect = options?.reconnect
    if (reconnect && (reconnect !== activeSessionRef || reconnect.exited || reconnect.directory !== directory ||
      !isApiAuthorityCurrent(reconnect.authority))) return
    const generation = ++sessionGeneration
    const authority = captureApiAuthority()
    const owns = () => !disposed && generation === sessionGeneration && isApiAuthorityCurrent(authority) &&
      currentDirectory() === directory
    if (reconnect) {
      outputStream?.close("consumer-dispose")
      outputStream = undefined
      pendingInputBuffer = ""
    } else teardownActiveSession(true)
    setStatus("starting")
    setExitCode(null)
    setErrorSummary("")
    setErrorDetails("")
    if (!reconnect) setSession(null)
    publishTabState("starting")

    try {
      let availableProfiles = profiles()
      let defaultProfileID = selectedProfileID()
      if (availableProfiles.length === 0 || !defaultProfileID) {
        const listed = await loadTerminalProfiles(directory, { authority })
        if (!owns()) return
        availableProfiles = listed.profiles
        setProfiles(listed.profiles)
        defaultProfileID =
          requestedProfileID && listed.profiles.some((p) => p.id === requestedProfileID)
            ? requestedProfileID
            : listed.defaultProfileID
        setSelectedProfileID(defaultProfileID)
      } else if (requestedProfileID && availableProfiles.some((p) => p.id === requestedProfileID)) {
        defaultProfileID = requestedProfileID
        setSelectedProfileID(defaultProfileID)
      }

      if (!defaultProfileID) {
        throw new Error(t("terminal.no_profiles"))
      }

      let boundSession: PtySessionInfo | undefined
      if (reconnect) {
        const existing = await listPtySessions(directory, { authority })
        if (!owns()) return
        boundSession = existing.find(item => item.id === reconnect.ptyID)
        if (!boundSession) throw new Error(t("terminal.stream_error"))
        if (boundSession.status === "exited") {
          reconnect.exited = true
          setStatus("exited")
          publishTabState("exited")
          return
        }
      } else if (options?.tryReattachPtyID) {
        const existingList = await listPtySessions(directory, { authority }).catch(() => [])
        if (!owns()) return
        boundSession = existingList.find(
          (item) => item.id === options.tryReattachPtyID && item.status === "running",
        )
      }

      if (!boundSession) {
        const profileLabel = customTitle() || availableProfiles.find((p) => p.id === defaultProfileID)?.label
        boundSession = await createPtySession({
          directory,
          profileID: defaultProfileID,
          title: profileLabel,
          authority,
        })
        if (!owns()) {
          void removePtySession({ directory, ptyID: boundSession.id, authority }).catch(() => undefined)
          return
        }
      }

      const sessionRef: TerminalLaunch = {
        launchEpoch: generation,
        ptyID: boundSession.id,
        directory,
        authority,
        exited: false,
      }
      activeSessionRef = sessionRef
      setSession(boundSession)
      if (!customTitle() && boundSession.title) setCustomTitle(boundSession.title)
      setStatus("running")
      publishTabState("running")
      if (primary) props.onSessionBound?.({
        ptyID: boundSession.id,
        title: customTitle() || boundSession.title,
        profileID: defaultProfileID,
      })
      terminal?.reset()
      setScrolledUp(false)
      fitScheduler.schedule()

      const scanner = createTerminalLineScanner(line => {
        const servers = extractLocalServersFromText(line)
        if (servers.length) recordDetectedPorts({
          directory, terminalTabID: props.tabID, terminalTitle: resolvedTitle(), paneIndex: props.paneIndex, servers,
        })
      })
      const endCapture = () => {
        clearPorts()
        terminal?.write("", () => { if (owns()) capture?.finish() })
      }
      const settleStream = (event?: { code: number; reason: string }, remoteStatus?: PtySessionInfo["status"]) => {
        if (!owns() || sessionRef.exited || sessionRef !== activeSessionRef) return
        const outcome = terminalStreamOutcome(event, remoteStatus)
        if (outcome.status === "exited") {
          sessionRef.exited = true
          endCapture()
          setErrorSummary("")
          setErrorDetails("")
          setExitCode(outcome.exitCode)
          if (event?.reason) terminal?.writeln(`\r\n\x1b[90m[${event.reason}]\x1b[0m`)
        } else {
          if (status() === "disconnected") return
          setErrorSummary(t("terminal.stream_error"))
          void listPtySessions(directory, { authority }).then(rows => {
            const remote = rows.find(row => row.id === sessionRef.ptyID)
            if (remote?.status === "exited") settleStream(undefined, remote.status)
          }).catch(() => undefined)
        }
        setStatus(outcome.status)
        publishTabState(outcome.status, outcome.exitCode)
      }
      outputStream = openPtyOutputStream({
        directory,
        ptyID: boundSession.id,
        cursor: 0,
        authority,
        onOpen: () => {
          if (!owns()) return
          if (fitAddon && viewportHost) {
            const rect = viewportHost.getBoundingClientRect()
            if (rect.width >= 24 && rect.height >= 24) {
              try {
                fitAddon.fit()
              } catch {
                // ignore transient layout errors
              }
            }
          }
          scheduleRemoteResize(true)
          fitScheduler.schedule()
          const relDir = props.initialRelativeDirectory?.trim()
          if (relDir && !sentInitialDirectory) {
            sentInitialDirectory = true
            const icon = availableProfiles.find((item) => item.id === defaultProfileID)?.icon
            enqueueInput(`${quoteDirectoryForShell(relDir, icon)}\r`)
          }
        },
        onEvent: (event) => {
          if (!owns()) return
          if (event.type === "data") {
            scanner.push(event.data)
            terminal?.write(event.data, () => {
              if (!owns()) return
              capture?.afterWrite()
              updateScrollState()
            })
            return
          }
          if (event.type === "exit") settleStream(event)
        },
        onError: (error) => {
          if (!owns() || sessionRef.exited) return
          setErrorDetails(formatErrorDetails(error))
          settleStream()
        },
        onClose: () => settleStream(),
      })
      return sessionRef
    } catch (error) {
      if (!owns() || error instanceof ApiAuthorityChangedError) return
      const next = activeSessionRef ? "disconnected" : "error"
      setStatus(next)
      setErrorSummary(t(next === "disconnected" ? "terminal.stream_error" : "terminal.start_failed"))
      setErrorDetails(formatErrorDetails(error))
      publishTabState(next)
    }
  }

  function searchOptions(incremental = false) {
    const base = {
      incremental,
      caseSensitive: searchCaseSensitive(),
      regex: searchRegex(),
    }
    if (!viewportHost) return base
    const style = getComputedStyle(viewportHost)
    const accent = opaqueHexColor(viewportHost, style.getPropertyValue("--accent").trim(), "#18181b")
    const textMuted = opaqueHexColor(viewportHost, style.getPropertyValue("--text-muted").trim(), "#71717a")
    const matchBackground = opaqueHexColor(viewportHost, style.getPropertyValue("--warn-dim").trim(), "#fef3c7")
    return {
      ...base,
      decorations: {
        matchOverviewRuler: textMuted,
        activeMatchColorOverviewRuler: accent,
        matchBackground,
        activeMatchBackground: accent,
      },
    }
  }

  function runSearch(direction: "next" | "previous", incremental = false) {
    const query = searchQuery()
    if (!query || !searchAddon) return
    const opts = searchOptions(incremental)
    try {
      if (direction === "next") searchAddon.findNext(query, opts)
      else searchAddon.findPrevious(query, opts)
    } catch {
      searchAddon.clearDecorations()
      setSearchResults({ resultIndex: -1, resultCount: 0 })
    }
  }

  function toggleSearch() {
    const next = !searchOpen()
    setSearchOpen(next)
    if (next) {
      queueMicrotask(() => searchInputRef?.focus({ preventScroll: true }))
    } else {
      searchAddon?.clearDecorations()
      terminal?.focus()
    }
  }

  onMount(() => {
    if (!viewportHost) return
    terminal = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      convertEol: false,
      scrollback: 10_000,
      fontSize: sharedTerminalFontSize(),
      lineHeight: 1.35,
    })
    fitAddon = new FitAddon()
    searchAddon = new SearchAddon()
    terminal.loadAddon(fitAddon)
    terminal.loadAddon(searchAddon)
    searchResultsSub = searchAddon.onDidChangeResults((event) => setSearchResults(event))
    capture = captureTerminalCommands(terminal, setBlocks)
    dataInputSub = terminal.onData(data => {
      if (status() === "running") capture?.onInput(data)
      enqueueInput(data)
    })
    selectionSub = terminal.onSelectionChange(() => setHasSelection(Boolean(terminal?.hasSelection())))
    scrollSub = terminal.onScroll(() => updateScrollState())
    linkProviderSub = terminal.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const buffer = terminal?.buffer.active
        if (!buffer) {
          callback(undefined)
          return
        }
        const wrapped = collectWrappedTerminalLine(
          (rowIndex) => buffer.getLine(rowIndex),
          buffer.length,
          bufferLineNumber - 1,
        )
        if (!wrapped || !wrapped.text) {
          callback(undefined)
          return
        }
        const detected = findTerminalLinksInLine(wrapped.text)
        if (detected.length === 0) {
          callback(undefined)
          return
        }
        const dir = currentDirectory()
        const links: ILink[] = []
        for (const item of detected) {
          const range = mapLogicalSpanToBufferRange(wrapped, item.startIndex, item.endIndex)
          if (!range || range.start.y > bufferLineNumber || range.end.y < bufferLineNumber) continue
          if (item.kind === "url") {
            links.push({
              range,
              text: item.text,
              decorations: { pointerCursor: true, underline: true },
              activate: () => {
                props.onOpenUrl?.(item.url)
              },
            })
            continue
          }
          const resolvedPath = resolveTerminalFileLink(item.rawPath, dir)
          if (!resolvedPath) continue
          links.push({
            range,
            text: item.text,
            decorations: { pointerCursor: true, underline: true },
            activate: () => {
              void openFileEditor(
                resolvedPath,
                { directory: dir },
                item.line
                  ? {
                      startLine: item.line,
                      endLine: item.line,
                      ...(item.column ? { startColumn: item.column } : {}),
                    }
                  : undefined,
              )
            },
          })
        }
        callback(links.length > 0 ? links : undefined)
      },
    })

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === "Digit5") return false

      // Copy selection with Ctrl/Cmd+Shift+C, or Ctrl/Cmd+C when text is highlighted.
      if (mod && !event.altKey && key === "c" && (event.shiftKey || terminal?.hasSelection())) {
        const selection = terminal?.getSelection()
        if (selection) {
          event.preventDefault()
          copyTerminalSelection()
        }
        return false
      }

      // Paste clipboard text with Ctrl/Cmd+Shift+V (or Cmd+V on macOS) without leaking \x16.
      if (mod && !event.altKey && key === "v" && event.shiftKey) {
        event.preventDefault()
        const target = activeSessionRef
        if (!target || status() !== "running") return false
        const transport = getHostTransport()
        const readPromise = transport.capabilities.nativeCommands["clipboard.readText"]
          ? (transport.native({ kind: "clipboard.readText" }) as Promise<string>)
          : navigator.clipboard?.readText?.()
        void readPromise
          ?.then((text) => {
            if (!disposed && text && status() === "running" && ownsTerminalInput(target, activeSessionRef, sessionGeneration)) {
              terminal?.paste(text)
            }
          })
          .catch(() => undefined)
        return false
      }
      if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === "v") {
        return false
      }

      // Send selection / recent terminal output to Chat with Ctrl/Cmd+Shift+L.
      if (mod && event.shiftKey && !event.altKey && key === "l") {
        event.preventDefault()
        sendTerminalToChat()
        return false
      }

      // Open/focus terminal search without leaking \x06 into the running shell.
      if (mod && !event.altKey && !event.shiftKey && key === "f") {
        event.preventDefault()
        if (!searchOpen()) toggleSearch()
        else searchInputRef?.focus({ preventScroll: true })
        return false
      }

      // Terminal font size zoom: Ctrl/Cmd + =/+/-/0.
      if (mod && !event.altKey && !event.shiftKey && (event.key === "=" || event.key === "+")) {
        event.preventDefault()
        adjustTerminalFontSize(1)
        return false
      }
      if (mod && !event.altKey && !event.shiftKey && event.key === "-") {
        event.preventDefault()
        adjustTerminalFontSize(-1)
        return false
      }
      if (mod && !event.altKey && !event.shiftKey && event.key === "0") {
        event.preventDefault()
        resetTerminalFontSize()
        return false
      }

      // Let workspace, Quick Open, Command Palette & Right Dock shortcuts bubble cleanly.
      if (
        (mod && !event.altKey && !event.shiftKey && (key === "k" || key === "p")) ||
        (mod && event.altKey && (key === "b" || key === "w" || key === "m" || key === "t" || key === "s" || event.code === "Backslash")) ||
        (mod && event.shiftKey && !event.altKey && (key === "f" || key === "e")) ||
        (event.altKey && !mod && !event.shiftKey && (event.key === "[" || event.key === "]" || /^[1-9]$/.test(event.key))) ||
        (event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.key === "`")
      ) {
        return false
      }

      return true
    })
    terminal.open(viewportHost)
    applyTerminalTheme()
    stopThemeObserver = observeAppliedTheme(applyTerminalTheme)
    resizeObserver = new ResizeObserver(() => fitScheduler.schedule())
    resizeObserver.observe(viewportHost)
  })

  createEffect(
    on(
      () => props.renameRequestRevision?.() ?? 0,
      (rev) => {
        if (rev > 0 && primary) {
          props.onFocusPane()
          openRename()
        }
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => [currentDirectory(), captureApiAuthority().revision] as const,
      ([directory]) => {
        setProfiles([])
        if (!directory) {
          ++sessionGeneration
          teardownActiveSession(true)
          setSession(null)
          setStatus("idle")
          clearTab()
          return
        }
        const reattachID = primary && !consumedExistingPtyID ? props.existingPtyID : undefined
        consumedExistingPtyID = true
        void startSession(selectedProfileID() || props.initialProfileID, { tryReattachPtyID: reattachID })
      },
    ),
  )

  createEffect(() => {
    if (props.active() && props.focused) {
      fitScheduler.schedule()
      queueMicrotask(() => {
        if (!disposed && props.focused && !searchOpen() && !renaming()) terminal?.focus()
      })
    } else {
      setHistoryOpen(false)
    }
  })

  onCleanup(() => {
    disposed = true
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
    fitScheduler.cancel()
    // The dock owns primary reattachment/close. The split belongs only to this mount.
    teardownActiveSession(!primary)
    capture?.dispose()
    clearTab()
    stopThemeObserver?.()
    resizeObserver?.disconnect()
    searchResultsSub?.dispose()
    dataInputSub?.dispose()
    selectionSub?.dispose()
    scrollSub?.dispose()
    linkProviderSub?.dispose()
    terminal?.dispose()
    terminal = undefined
    fitAddon = undefined
    searchAddon = undefined
  })

  const statusLabel = createMemo(() => {
    const current = status()
    if (current === "running") return t("terminal.status.running")
    if (current === "starting") return t("terminal.status.starting")
    if (current === "exited") {
      const code = exitCode()
      return code === null ? t("terminal.status.exited") : t("terminal.status.exited_code", { code })
    }
    if (current === "disconnected") return t("terminal.status.disconnected")
    if (current === "error") return t("terminal.status.error")
    return t("terminal.status.idle")
  })

  return (
    <section
      class="terminal-panel__pane"
      data-ui="terminal-pane"
      data-pane-index={props.paneIndex}
      data-focused={String(props.focused)}
      onFocusIn={props.onFocusPane}
      onPointerDown={props.onFocusPane}
      data-status={status()}
      aria-label={resolvedTitle()}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
          event.preventDefault()
          event.stopPropagation()
          if (!searchOpen()) toggleSearch()
          else searchInputRef?.focus({ preventScroll: true })
        }
      }}
    >
      <Show when={props.focused}>
        <Portal mount={props.toolbar}>
        <header class="terminal-panel__toolbar">
          <div class="terminal-panel__identity">
            <span
              class="terminal-panel__status-dot"
              data-status={status()}
              title={statusLabel()}
              aria-hidden="true"
            />
            <Show
              when={!renaming()}
              fallback={
                <TextField.Root size="sm" class="terminal-panel__rename-field">
                  <TextField.Input
                    ref={(el) => {
                      renameInputRef = el
                    }}
                    data-ui="terminal-rename-input"
                    value={renameDraft()}
                    aria-label={t("terminal.rename")}
                    onInput={(event) => setRenameDraft(event.currentTarget.value)}
                    onBlur={() => void commitRename()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        void commitRename()
                      } else if (event.key === "Escape") {
                        event.preventDefault()
                        setRenaming(false)
                        terminal?.focus()
                      }
                    }}
                  />
                </TextField.Root>
              }
            >
              <Show
                when={profiles().length > 1}
                fallback={
                  <span class="terminal-panel__profile-label" onDblClick={openRename} title={t("terminal.rename")}>
                    <Icon name={terminalProfileIconName(activeProfile()?.icon)} size="compact" />
                    <span>{resolvedTitle()}</span>
                  </span>
                }
              >
                <SelectControl<TerminalProfileInfo>
                  class="terminal-panel__profile-select"
                  options={profiles()}
                  value={activeProfile()}
                  optionValue="id"
                  optionTextValue="label"
                  disallowEmptySelection
                  ariaLabel={t("terminal.profile_select")}
                  renderValue={(selected) => (
                    <span class="terminal-panel__profile-value">
                      <Icon name={terminalProfileIconName(selected?.icon)} size="compact" />
                      <span>{customTitle() || selected?.label || t("right_dock.tool.terminal")}</span>
                    </span>
                  )}
                  renderOptionLabel={(option) => (
                    <span class="terminal-panel__profile-option">
                      <Icon name={terminalProfileIconName(option.icon)} size="compact" />
                      <span>{option.label}</span>
                    </span>
                  )}
                  onChange={(next) => {
                    if (!next || next.id === selectedProfileID()) return
                    setCustomTitle("")
                    void startSession(next.id)
                  }}
                />
              </Show>
            </Show>
            <Show when={shortDirectory()}>
              {(dirName) => (
                <span class="terminal-panel__cwd" title={currentDirectory()}>
                  {dirName()}
                </span>
              )}
            </Show>
            <Show when={status() !== "running"}>
              <span class="terminal-panel__status-text">{statusLabel()}</span>
            </Show>
          </div>
          <div class="terminal-panel__actions">
            <Button type="button" variant="ghost" size="icon" tone="neutral" data-ui="terminal-split-toggle"
              aria-pressed={props.split} aria-label={t(props.split ? "terminal.close_split" : "terminal.split")}
              title={t(props.split ? "terminal.close_split" : "terminal.split") + " (Ctrl+Shift+5)"}
              onClick={props.toggleSplit}>
              <Icon name="panel-right" size="compact" />
            </Button>
            <Popover.Root open={historyOpen()} onOpenChange={setHistoryOpen} placement="bottom-end" gutter={4} fitViewport>
              <Popover.Trigger as={Button} type="button" variant="ghost" size="icon" tone="neutral"
                class="terminal-panel__history-toggle" data-ui="terminal-commands-toggle"
                title={t("terminal.recent_commands")} aria-label={t("terminal.recent_commands")}>
                <Icon name="scheduled" size="compact" />
                <Show when={blocks().length}>
                  <span>{blocks().length.toLocaleString(localeTag())}</span>
                </Show>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content class="terminal-panel__history" data-ui="terminal-commands-popover"
                  aria-label={t("terminal.recent_commands")}>
                  <header>
                    <strong>{t("terminal.recent_commands")}</strong>
                    <Button type="button" variant="ghost" size="mini" tone="neutral" disabled={!blocks().length}
                      onClick={() => capture?.clear()}>{t("terminal.clear_history")}</Button>
                  </header>
                  <Key each={blocks()} by="id" fallback={<p>{t("terminal.no_commands")}</p>}>
                    {block => (
                      <article class="terminal-panel__command">
                        <div class="terminal-panel__command-row">
                          <span class="terminal-panel__command-code" data-status={block().exitCode === null ? "unknown" : block().status}>
                            {block().status === "running" ? t("terminal.status.running") : block().exitCode == null
                              ? t("terminal.no_exit_code") : block().exitCode.toLocaleString(localeTag())}
                          </span>
                          <code>{block().command}</code>
                          <Button type="button" variant="ghost" size="icon" tone="neutral" data-ui="terminal-command-rerun"
                            disabled={status() === "starting" || /[\x00-\x1f\x7f]/.test(block().command)}
                            title={t("terminal.rerun")} aria-label={t("terminal.rerun")}
                            onClick={() => {
                              const command = block().command
                              setHistoryOpen(false)
                              runCommandInTerminal(command)
                            }}>
                            <Icon name="run" size="compact" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" tone="neutral" data-ui="terminal-command-send-chat"
                            title={t("terminal.send_command")} aria-label={t("terminal.send_command")}
                            onClick={() => {
                              const context = formatTerminalCommandBlockForChat({ ...block(), title: resolvedTitle() })
                              setHistoryOpen(false)
                              sendContextToChat(context)
                            }}>
                            <Icon name="quotation" size="compact" />
                          </Button>
                        </div>
                        <Show when={block().output.trim()}><pre>{block().output.trimEnd().slice(-600)}</pre></Show>
                      </article>
                    )}
                  </Key>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone={copiedSelection() ? "accent" : "neutral"}
              data-ui="terminal-copy"
              data-mode={hasSelection() ? "selection" : "output"}
              title={t(
                copiedSelection()
                  ? "common.copied"
                  : hasSelection()
                    ? "common.copy"
                    : "terminal.copy_recent_output",
              )}
              aria-label={t(
                copiedSelection()
                  ? "common.copied"
                  : hasSelection()
                    ? "common.copy"
                    : "terminal.copy_recent_output",
              )}
              onClick={copyTerminalSelection}
            >
              <Icon name={copiedSelection() ? "check" : "copy"} size="compact" />
            </Button>
            <DropdownMenu.Root placement="bottom-end" gutter={4} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-scripts-menu"
                disabled={status() === "starting"}
                title={t("terminal.run_menu")}
                aria-label={t("terminal.run_menu")}
              >
                <Icon name="run" size="compact" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="right-dock-menu terminal-panel__scripts-menu" data-ui="terminal-scripts-list">
                  <TerminalSnippets onRun={runCommandInTerminal} />
                  <DropdownMenu.Separator />
                  <Show when={props.project?.scripts.length}>
                    <div class="right-dock-menu-heading">{t("terminal.package_scripts")}</div>
                    <For each={props.project?.scripts}>
                      {(item) => (
                        <DropdownMenu.Item
                          as="button"
                          type="button"
                          class="right-dock-menu-item terminal-panel__script-item"
                          data-ui="terminal-script-item"
                          aria-label={t("terminal.run_script") + " · " + item.name}
                          title={item.command}
                          onSelect={() => runCommandInTerminal(`${props.project.runner} run ${item.name}`)}
                        >
                          <Icon name="run" size="compact" />
                          <span class="terminal-panel__script-name">{item.name}</span>
                          <span class="terminal-panel__script-cmd">{item.command}</span>
                        </DropdownMenu.Item>
                      )}
                    </For>
                    <DropdownMenu.Separator />
                  </Show>
                  <div class="right-dock-menu-heading">{t("terminal.quick_commands")}</div>
                  <For each={TERMINAL_QUICK_COMMANDS}>
                    {(item) => (
                      <DropdownMenu.Item
                        as="button"
                        type="button"
                        class="right-dock-menu-item terminal-panel__script-item"
                        data-ui="terminal-quick-command"
                        data-command-id={item.id}
                        title={item.command}
                        onSelect={() => runCommandInTerminal(item.command)}
                      >
                        <Icon name="terminal" size="compact" />
                        <span class="terminal-panel__script-name">{t(item.labelKey)}</span>
                        <span class="terminal-panel__script-cmd">{item.command}</span>
                      </DropdownMenu.Item>
                    )}
                  </For>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <DropdownMenu.Root placement="bottom-end" gutter={4} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-font-menu"
                title={t("terminal.font_size", { size: sharedTerminalFontSize() })}
                aria-label={t("terminal.font_size", { size: sharedTerminalFontSize() })}
              >
                <Icon name="zoom-in" size="compact" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="right-dock-menu" data-ui="terminal-font-controls">
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-font-increase"
                    disabled={sharedTerminalFontSize() >= MAX_TERMINAL_FONT_SIZE}
                    onSelect={() => adjustTerminalFontSize(1)}
                  >
                    <Icon name="zoom-in" size="compact" />
                    <span>{t("terminal.font_increase")}</span>
                    <kbd class="right-dock-menu-shortcut">Ctrl+=</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-font-decrease"
                    disabled={sharedTerminalFontSize() <= MIN_TERMINAL_FONT_SIZE}
                    onSelect={() => adjustTerminalFontSize(-1)}
                  >
                    <Icon name="zoom-out" size="compact" />
                    <span>{t("terminal.font_decrease")}</span>
                    <kbd class="right-dock-menu-shortcut">Ctrl+-</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-font-reset"
                    disabled={sharedTerminalFontSize() === DEFAULT_TERMINAL_FONT_SIZE}
                    onSelect={resetTerminalFontSize}
                  >
                    <Icon name="refresh" size="compact" />
                    <span>{t("terminal.font_reset", { size: DEFAULT_TERMINAL_FONT_SIZE })}</span>
                    <kbd class="right-dock-menu-shortcut">Ctrl+0</kbd>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="terminal-send-to-chat"
              title={`${t(hasSelection() ? "terminal.send_selection_to_chat" : "terminal.send_output_to_chat")} (Ctrl+Shift+L)`}
              aria-label={t(hasSelection() ? "terminal.send_selection_to_chat" : "terminal.send_output_to_chat")}
              onClick={sendTerminalToChat}
            >
              <Icon name="quotation" size="compact" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="terminal-rename"
              title={t("terminal.rename")}
              aria-label={t("terminal.rename")}
              onClick={openRename}
            >
              <Icon name="edit" size="compact" />
            </Button>
            <Show when={props.onNewTerminal}>
              {(onNew) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="terminal-new"
                  title={t("terminal.new")}
                  aria-label={t("terminal.new")}
                  onClick={() => onNew()()}
                >
                  <Icon name="plus" size="compact" />
                </Button>
              )}
            </Show>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="terminal-search-toggle"
              aria-pressed={searchOpen()}
              title={`${t("terminal.search")} (Ctrl/Cmd+F)`}
              aria-label={t("terminal.search")}
              onClick={toggleSearch}
            >
              <Icon name="search" size="compact" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="terminal-clear"
              title={t("terminal.clear")}
              aria-label={t("terminal.clear")}
              onClick={() => {
                terminal?.clear()
                setScrolledUp(false)
                terminal?.focus()
              }}
            >
              <Icon name="delete" size="compact" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="terminal-restart"
              title={t("terminal.restart")}
              aria-label={t("terminal.restart")}
              onClick={() => void startSession(selectedProfileID() || undefined)}
            >
              <Icon name="refresh" size="compact" />
            </Button>
          </div>
        </header>
        </Portal>
      </Show>

        <Show when={props.split}>
          <div class="terminal-panel__pane-header">
            <span class="terminal-panel__status-dot" data-status={status()} aria-hidden="true" />
            <span>{resolvedTitle()}</span>
            <Show when={!primary}>
              <button type="button" data-ui="terminal-split-close" aria-label={t("terminal.close_split")}
                title={t("terminal.close_split")} onClick={props.toggleSplit}>
                <Icon name="close" size="compact" />
              </button>
            </Show>
          </div>
        </Show>

        <Show when={searchOpen()}>
          <div class="terminal-panel__search-bar" data-ui="terminal-search-bar">
            <SearchField
              clearable
              size="sm"
              inputRef={(el) => {
                searchInputRef = el
              }}
              value={searchQuery()}
              placeholder={t("artifact.terminal.search")}
              onValueChange={(value) => {
                setSearchQuery(value)
                if (!value) searchAddon?.clearDecorations()
                else runSearch("next", true)
              }}
              onSubmit={() => runSearch("next")}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault()
                  toggleSearch()
                  return
                }
                if (event.key === "Enter" && event.shiftKey) {
                  event.preventDefault()
                  runSearch("previous")
                }
              }}
            />
            <Button
              type="button"
              variant={searchCaseSensitive() ? "outline" : "ghost"}
              size="sm"
              tone={searchCaseSensitive() ? "accent" : "neutral"}
              class="terminal-panel__search-flag"
              data-ui="terminal-search-case"
              aria-pressed={searchCaseSensitive()}
              title={t("workspace_search.case_sensitive")}
              aria-label={t("workspace_search.case_sensitive")}
              onClick={() => {
                setSearchCaseSensitive((value) => !value)
                if (searchQuery()) runSearch("next", false)
              }}
            >
              Aa
            </Button>
            <Button
              type="button"
              variant={searchRegex() ? "outline" : "ghost"}
              size="sm"
              tone={searchRegex() ? "accent" : "neutral"}
              class="terminal-panel__search-flag"
              data-ui="terminal-search-regex"
              aria-pressed={searchRegex()}
              title={t("workspace_search.use_regex")}
              aria-label={t("workspace_search.use_regex")}
              onClick={() => {
                setSearchRegex((value) => !value)
                if (searchQuery()) runSearch("next", false)
              }}
            >
              .*
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              disabled={!searchQuery()}
              title={t("artifact.terminal.previous_match")}
              aria-label={t("artifact.terminal.previous_match")}
              onClick={() => runSearch("previous")}
            >
              <Icon name="chevron-up" size="compact" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              disabled={!searchQuery()}
              title={t("artifact.terminal.next_match")}
              aria-label={t("artifact.terminal.next_match")}
              onClick={() => runSearch("next")}
            >
              <Icon name="chevron-down" size="compact" />
            </Button>
            <Show when={searchStatusText()}>
              {(text) => (
                <span class="terminal-panel__search-status" role="status" aria-live="polite">
                  {text()}
                </span>
              )}
            </Show>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              title={t("common.close")}
              aria-label={t("common.close")}
              onClick={toggleSearch}
            >
              <Icon name="close" size="compact" />
            </Button>
          </div>
        </Show>

        <Show when={errorSummary()}>
          <div class="terminal-panel__feedback">
            <Feedback
              tone="error"
              details={errorDetails() || undefined}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  disabled={status() === "starting"}
                  onClick={() => void startSession(selectedProfileID() || undefined, {
                    reconnect: status() === "disconnected" ? activeSessionRef : undefined,
                  })}
                >
                  {t(status() === "disconnected" ? "terminal.reconnect" : "common.retry")}
                </Button>
              }
            >
              {status() === "disconnected" ? t("terminal.stream_error") : errorSummary()}
            </Feedback>
          </div>
        </Show>

        <div class="terminal-panel__stage" onClick={() => terminal?.focus()}>
          <div
            class="terminal-panel__viewport"
            ref={(el) => {
              viewportHost = el
            }}
          />
          <Show when={scrolledUp()}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              class="terminal-panel__scroll-bottom"
              data-ui="terminal-scroll-bottom"
              onClick={(event) => {
                event.stopPropagation()
                terminal?.scrollToBottom()
                setScrolledUp(false)
                terminal?.focus()
              }}
            >
              <Icon name="chevron-down" size="compact" />
              <span>{t("terminal.scroll_to_bottom")}</span>
            </Button>
          </Show>
        </div>

        <Show when={status() === "exited"}>
          <div
            class="terminal-panel__exit-banner"
            data-ui="terminal-exit-banner"
            data-tone={exitCode() === 0 || exitCode() === null ? "neutral" : "error"}
            role="status"
          >
            <span class="terminal-panel__exit-banner-text">{statusLabel()}</span>
            <div class="terminal-panel__exit-banner-actions">
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="terminal-exit-send-chat"
                onClick={sendTerminalToChat}
              >
                <Icon name="quotation" size="compact" />
                <span>{t("terminal.send_output_to_chat")}</span>
              </Button>
              <Button
                type="button"
                variant="solid"
                size="sm"
                tone="accent"
                data-ui="terminal-exit-restart"
                onClick={() => void startSession(selectedProfileID() || undefined)}
              >
                <Icon name="refresh" size="compact" />
                <span>{t("terminal.restart")}</span>
              </Button>
            </div>
          </div>
        </Show>
    </section>
  )
}
