import { FitAddon } from "@xterm/addon-fit"
import { SearchAddon, type ISearchResultChangeEvent } from "@xterm/addon-search"
import { Terminal, type IDisposable } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type Accessor } from "solid-js"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { copyText } from "../services/clipboard"
import { formatErrorDetails } from "../services/diagnostics"
import { getHostTransport } from "../services/host-transport-runtime"
import {
  clearTerminalTabState,
  createPtySession,
  loadTerminalProfiles,
  openPtyOutputStream,
  removePtySession,
  resizePtySession,
  setTerminalTabState,
  terminalProfileIconName,
  writePtyInput,
  type PtySessionInfo,
  type TerminalProfileInfo,
} from "../services/pty"
import type { StreamHandle } from "../services/host-transport"
import { observeAppliedTheme } from "../services/theme"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { SelectControl } from "./ui/SelectControl"

export interface TerminalPanelProps {
  tabID: string
  active: Accessor<boolean>
  directory: Accessor<string>
  initialProfileID?: string
  onNewTerminal?: () => void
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

export function TerminalPanel(props: TerminalPanelProps) {
  let viewportHost: HTMLDivElement | undefined
  let searchInputRef: HTMLInputElement | undefined
  let terminal: Terminal | undefined
  let fitAddon: FitAddon | undefined
  let searchAddon: SearchAddon | undefined
  let searchResultsSub: IDisposable | undefined
  let dataInputSub: IDisposable | undefined
  let resizeObserver: ResizeObserver | undefined
  let stopThemeObserver: (() => void) | undefined
  let outputStream: StreamHandle | undefined
  let resizeTimer: ReturnType<typeof setTimeout> | undefined
  let sessionGeneration = 0
  let disposed = false
  let activeSessionRef: { ptyID: string; directory: string; authority: ApiAuthority } | undefined
  let pendingInputBuffer = ""
  let pendingInputScheduled = false
  let inputWriteTail = Promise.resolve()

  const [profiles, setProfiles] = createSignal<TerminalProfileInfo[]>([])
  const [selectedProfileID, setSelectedProfileID] = createSignal(props.initialProfileID ?? "")
  const [session, setSession] = createSignal<PtySessionInfo | null>(null)
  const [status, setStatus] = createSignal<"idle" | "starting" | "running" | "exited" | "error">("idle")
  const [exitCode, setExitCode] = createSignal<number | null>(null)
  const [errorDetails, setErrorDetails] = createSignal<string>("")
  const [errorSummary, setErrorSummary] = createSignal<string>("")
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [searchQuery, setSearchQuery] = createSignal("")
  const [searchResults, setSearchResults] = createSignal<ISearchResultChangeEvent>({
    resultIndex: -1,
    resultCount: 0,
  })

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

  function publishTabState(nextStatus: "starting" | "running" | "exited" | "error", nextExitCode?: number | null) {
    const profile = activeProfile()
    const current = session()
    setTerminalTabState(props.tabID, {
      status: nextStatus,
      title: profile?.label || current?.title || t("right_dock.tool.terminal"),
      profileID: profile?.id || selectedProfileID() || undefined,
      profileIcon: terminalProfileIconName(profile?.icon),
      ptyID: current?.id,
      exitCode: nextExitCode ?? null,
    })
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
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
    outputStream?.close("consumer-dispose")
    outputStream = undefined
    pendingInputBuffer = ""
    const previous = activeSessionRef
    activeSessionRef = undefined
    if (terminateRemote && previous && isApiAuthorityCurrent(previous.authority)) {
      void removePtySession({
        directory: previous.directory,
        ptyID: previous.ptyID,
        authority: previous.authority,
      }).catch(() => undefined)
    }
  }

  async function startSession(requestedProfileID?: string): Promise<void> {
    const directory = currentDirectory()
    if (!directory) {
      teardownActiveSession(true)
      setSession(null)
      setStatus("idle")
      setExitCode(null)
      setErrorSummary("")
      setErrorDetails("")
      clearTerminalTabState(props.tabID)
      return
    }

    const generation = ++sessionGeneration
    const authority = captureApiAuthority()
    const owns = () => !disposed && generation === sessionGeneration && isApiAuthorityCurrent(authority)

    teardownActiveSession(true)
    setStatus("starting")
    setExitCode(null)
    setErrorSummary("")
    setErrorDetails("")
    setSession(null)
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

      const profileLabel = availableProfiles.find((p) => p.id === defaultProfileID)?.label
      const created = await createPtySession({
        directory,
        profileID: defaultProfileID,
        title: profileLabel,
        authority,
      })
      if (!owns()) {
        void removePtySession({ directory, ptyID: created.id, authority }).catch(() => undefined)
        return
      }

      const sessionRef = { ptyID: created.id, directory, authority }
      activeSessionRef = sessionRef
      setSession(created)
      setStatus("running")
      publishTabState("running")
      terminal?.reset()
      fitScheduler.schedule()

      outputStream = openPtyOutputStream({
        directory,
        ptyID: created.id,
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
        },
        onEvent: (event) => {
          if (!owns()) return
          if (event.type === "data") {
            terminal?.write(event.data)
            return
          }
          if (event.type === "exit") {
            setExitCode(event.code)
            setStatus("exited")
            publishTabState("exited", event.code)
            if (event.reason) {
              terminal?.writeln(`\r\n\x1b[90m[${event.reason}]\x1b[0m`)
            }
          }
        },
        onError: (error) => {
          if (!owns() || status() === "exited") return
          setErrorSummary(t("terminal.stream_error"))
          setErrorDetails(formatErrorDetails(error))
        },
        onClose: () => {
          if (!owns()) return
          if (status() === "running") {
            setStatus("exited")
            publishTabState("exited", exitCode())
          }
        },
      })
    } catch (error) {
      if (!owns() || error instanceof ApiAuthorityChangedError) return
      setStatus("error")
      setErrorSummary(t("terminal.start_failed"))
      setErrorDetails(formatErrorDetails(error))
      publishTabState("error")
    }
  }

  function searchOptions(incremental = false) {
    if (!viewportHost) return { incremental }
    const style = getComputedStyle(viewportHost)
    const accent = opaqueHexColor(viewportHost, style.getPropertyValue("--accent").trim(), "#18181b")
    const textMuted = opaqueHexColor(viewportHost, style.getPropertyValue("--text-muted").trim(), "#71717a")
    const matchBackground = opaqueHexColor(viewportHost, style.getPropertyValue("--warn-dim").trim(), "#fef3c7")
    return {
      incremental,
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
    if (direction === "next") searchAddon.findNext(query, opts)
    else searchAddon.findPrevious(query, opts)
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
      fontSize: 12.5,
      lineHeight: 1.35,
    })
    fitAddon = new FitAddon()
    searchAddon = new SearchAddon()
    terminal.loadAddon(fitAddon)
    terminal.loadAddon(searchAddon)
    searchResultsSub = searchAddon.onDidChangeResults((event) => setSearchResults(event))
    dataInputSub = terminal.onData((data) => enqueueInput(data))
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()

      // Copy selection with Ctrl/Cmd+Shift+C, or Ctrl/Cmd+C when text is highlighted.
      if (mod && !event.altKey && key === "c" && (event.shiftKey || terminal?.hasSelection())) {
        const selection = terminal?.getSelection()
        if (selection) {
          event.preventDefault()
          void copyText(selection).catch(() => undefined)
          terminal?.clearSelection()
        }
        return false
      }

      // Paste clipboard text with Ctrl/Cmd+Shift+V (or Cmd+V on macOS) without leaking \x16.
      if (mod && !event.altKey && key === "v" && event.shiftKey) {
        event.preventDefault()
        const transport = getHostTransport()
        const readPromise = transport.capabilities.nativeCommands["clipboard.readText"]
          ? (transport.native({ kind: "clipboard.readText" }) as Promise<string>)
          : navigator.clipboard?.readText?.()
        void readPromise?.then((text) => {
          if (!disposed && text) terminal?.paste(text)
        }).catch(() => undefined)
        return false
      }
      if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === "v") {
        return false
      }

      // Open/focus terminal search without leaking \x06 into the running shell.
      if (mod && !event.altKey && !event.shiftKey && key === "f") {
        event.preventDefault()
        if (!searchOpen()) toggleSearch()
        else searchInputRef?.focus({ preventScroll: true })
        return false
      }

      // Let workspace & Right Dock shortcuts bubble to window without writing control bytes to PTY.
      if (
        (mod && !event.altKey && !event.shiftKey && key === "k") ||
        (mod && event.altKey && !event.shiftKey && (key === "b" || key === "w" || key === "m" || key === "t" || key === "s")) ||
        (mod && event.shiftKey && !event.altKey && (key === "f" || key === "e")) ||
        (event.altKey && !mod && !event.shiftKey && (event.key === "[" || event.key === "]")) ||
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
      () => [currentDirectory(), captureApiAuthority().revision] as const,
      ([directory]) => {
        setProfiles([])
        if (!directory) {
          teardownActiveSession(true)
          setSession(null)
          setStatus("idle")
          clearTerminalTabState(props.tabID)
          return
        }
        void startSession(selectedProfileID() || props.initialProfileID)
      },
    ),
  )

  createEffect(() => {
    if (props.active()) {
      fitScheduler.schedule()
      queueMicrotask(() => {
        if (!searchOpen()) terminal?.focus()
      })
    }
  })

  onCleanup(() => {
    disposed = true
    fitScheduler.cancel()
    teardownActiveSession(true)
    clearTerminalTabState(props.tabID)
    stopThemeObserver?.()
    resizeObserver?.disconnect()
    searchResultsSub?.dispose()
    dataInputSub?.dispose()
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
    if (current === "error") return t("terminal.status.error")
    return t("terminal.status.idle")
  })

  return (
    <section
      class="terminal-panel"
      data-ui="terminal-panel"
      data-status={status()}
      aria-label={t("right_dock.tool.terminal")}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
          event.preventDefault()
          event.stopPropagation()
          if (!searchOpen()) toggleSearch()
          else searchInputRef?.focus({ preventScroll: true })
        }
      }}
    >
      <Show
        when={currentDirectory()}
        fallback={
          <div class="right-dock-panel-empty">
            <span class="right-dock-panel-empty__icon" aria-hidden="true">
              <Icon name="terminal" size="medium" />
            </span>
            <strong>{t("right_dock.tool.terminal")}</strong>
            <p>{t("terminal.select_project")}</p>
          </div>
        }
      >
        <header class="terminal-panel__toolbar">
          <div class="terminal-panel__identity">
            <span
              class="terminal-panel__status-dot"
              data-status={status()}
              title={statusLabel()}
              aria-hidden="true"
            />
            <Show
              when={profiles().length > 1}
              fallback={
                <span class="terminal-panel__profile-label">
                  <Icon name={terminalProfileIconName(activeProfile()?.icon)} size="compact" />
                  <span>{activeProfile()?.label || t("right_dock.tool.terminal")}</span>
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
                    <span>{selected?.label || t("right_dock.tool.terminal")}</span>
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
                  void startSession(next.id)
                }}
              />
            </Show>
            <Show when={shortDirectory()}>
              {(dirName) => (
                <span class="terminal-panel__cwd" title={currentDirectory()}>
                  {dirName()}
                </span>
              )}
            </Show>
            <span class="terminal-panel__status-text">{statusLabel()}</span>
          </div>
          <div class="terminal-panel__actions">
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
                else searchAddon?.findNext(value, searchOptions(true))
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
                  onClick={() => void startSession(selectedProfileID() || undefined)}
                >
                  {t("common.retry")}
                </Button>
              }
            >
              {errorSummary()}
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
        </div>
      </Show>
    </section>
  )
}
