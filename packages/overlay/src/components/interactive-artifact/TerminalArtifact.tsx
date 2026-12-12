import { FitAddon } from "@xterm/addon-fit"
import { SearchAddon, type ISearchResultChangeEvent } from "@xterm/addon-search"
import { Terminal, type IDisposable } from "@xterm/xterm"
import stripAnsi from "strip-ansi"
import "@xterm/xterm/css/xterm.css"
import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { observeAppliedTheme } from "../../services/theme"
import { artifactTerminalPosition, setArtifactTerminalPosition, type TerminalReadingPosition, conversationArtifactDisplayState, setConversationArtifactDisplayState } from "../../store/conversation-ui"
import { captureApiAuthority } from "../../services/api"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { SearchField } from "../ui/SearchField"
import { ArtifactFrame } from "./ArtifactFrame"

type TerminalPayload = Extract<InteractiveArtifactPayload, { renderer: "terminal@1" }>

function readingPosition(terminal: Terminal): TerminalReadingPosition {
  const buffer = terminal.buffer.active
  let line = buffer.viewportY
  // Reflow may remove a continuation; its logical line's first row survives.
  while (line > 0 && buffer.getLine(line)?.isWrapped) line--
  return { columns: terminal.cols, rows: terminal.rows, line, following: buffer.viewportY === buffer.baseY }
}

function opaqueHexColor(host: HTMLElement, value: string, fallback: string): string {
  const canvas = document.createElement("canvas")
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return fallback
  context.fillStyle = getComputedStyle(host).getPropertyValue("--surface")
  context.fillRect(0, 0, 1, 1)
  context.fillStyle = value
  context.fillRect(0, 0, 1, 1)
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
  return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`
}

export function TerminalArtifact(props: { payload: TerminalPayload; stateKey: string }) {
  const owner = { id: props.stateKey, authority: captureApiAuthority() }
  const initialPosition = artifactTerminalPosition(owner.id, owner.authority)
  let transcriptWritten = false
  let host: HTMLDivElement | undefined
  let terminal: Terminal | undefined
  let fit: FitAddon | undefined
  let search: SearchAddon | undefined
  let searchResultsSubscription: IDisposable | undefined
  let resizeObserver: ResizeObserver | undefined
  let stopThemeObserver: (() => void) | undefined
  const query = () => conversationArtifactDisplayState(props.stateKey)?.query ?? ""
  const [results, setResults] = createSignal<ISearchResultChangeEvent>({ resultIndex: -1, resultCount: 0 })
  const plain = stripAnsi(props.payload.output)

  const applyLocale = () => {
    const label = t("artifact.terminal.transcript", { title: props.payload.title })
    Terminal.strings.tooMuchOutput = t("artifact.terminal.too_much_output")
    terminal?.textarea?.setAttribute("aria-label", label)
  }
  createEffect(applyLocale)

  const resultStatus = () => {
    const { resultIndex, resultCount } = results()
    if (!resultCount) return t("artifact.terminal.no_matches")
    const numbers = new Intl.NumberFormat(localeTag())
    const count = numbers.format(resultCount)
    return resultIndex >= 0
      ? t("artifact.terminal.active_match", { current: numbers.format(resultIndex + 1), count })
      : t("artifact.terminal.highlighted_matches", { count })
  }

  const searchOptions = (incremental = false) => {
    if (!host) return { incremental }
    const style = getComputedStyle(host)
    const accent = opaqueHexColor(host, style.getPropertyValue("--accent").trim(), "#18181b")
    const textMuted = opaqueHexColor(host, style.getPropertyValue("--text-muted").trim(), "#71717a")
    const matchBackground = opaqueHexColor(host, style.getPropertyValue("--subtle-3").trim(), "#e9e9ec")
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

  const findNext = () => {
    if (!query()) return
    search?.findNext(query(), searchOptions())
  }

  const findPrevious = () => {
    if (!query()) return
    search?.findPrevious(query(), searchOptions())
  }

  const refreshSearch = () => {
    if (!query()) return
    search?.clearDecorations()
    search?.findNext(query(), searchOptions(true))
  }

  const fitTerminal = () => {
    if (!terminal || !fit || !transcriptWritten) return false
    const { cols, rows } = terminal
    const position = readingPosition(terminal)
    const buffer = terminal.buffer.active
    const marker = !query() && !position.following
      ? terminal.registerMarker(position.line - buffer.baseY - buffer.cursorY)
      : undefined
    try {
      fit.fit()
      const resized = terminal.cols !== cols || terminal.rows !== rows
      if (resized) {
        if (marker && !marker.isDisposed) terminal.scrollToLine(marker.line)
        refreshSearch()
      }
      return resized
    } finally {
      marker?.dispose()
    }
  }

  const applyTheme = () => {
    if (!terminal || !host) return
    const style = getComputedStyle(host)
    terminal.options.fontFamily = style.getPropertyValue("--mono").trim()
    terminal.options.theme = {
      background: style.getPropertyValue("--surface").trim() || "#ffffff",
      foreground: style.getPropertyValue("--text").trim() || "#27272a",
      selectionBackground: style.getPropertyValue("--accent").trim() || "#18181b",
      selectionForeground: style.getPropertyValue("--text-on-accent").trim() || "#ffffff",
    }
    refreshSearch()
  }

  onMount(() => {
    if (!host) return
    terminal = new Terminal({
      allowProposedApi: true,
      cols: initialPosition?.columns ?? props.payload.columns,
      rows: initialPosition?.rows ?? props.payload.rows,
      disableStdin: true,
      convertEol: true,
      cursorBlink: false,
      screenReaderMode: true,
      scrollback: 20_000,
      fontSize: 12,
    })
    fit = new FitAddon()
    search = new SearchAddon()
    terminal.loadAddon(fit)
    terminal.loadAddon(search)
    searchResultsSubscription = search.onDidChangeResults((result) => setResults(result))
    terminal.open(host)
    applyLocale()
    applyTheme()
    stopThemeObserver = observeAppliedTheme(applyTheme)
    terminal.write(props.payload.output, () => {
      if (!terminal || !host) return
      transcriptWritten = true
      if (initialPosition && !query()) {
        if (initialPosition.following) terminal.scrollToBottom()
        else terminal.scrollToLine(initialPosition.line)
      }
      if (!fitTerminal()) refreshSearch()
      host.dataset.ready = "true"
    })
    resizeObserver = new ResizeObserver(fitTerminal)
    resizeObserver.observe(host)
  })

  onCleanup(() => {
    stopThemeObserver?.()
    resizeObserver?.disconnect()
    searchResultsSubscription?.dispose()
    if (terminal && transcriptWritten) setArtifactTerminalPosition(owner.id, readingPosition(terminal), owner.authority)
    terminal?.dispose()
    terminal = undefined
    search = undefined
  })

  return (
    <ArtifactFrame
      payload={props.payload}
      copyText={() => terminal?.getSelection() || plain}
      title={props.payload.title}
      kind="Terminal"
    >
      <div class="msg-artifact-terminal__meta">
        <span>{props.payload.workingDirectory}</span>
        <code title={props.payload.command}>{props.payload.command}</code>
        <span data-exit-code={props.payload.exitCode}>
          {props.payload.exitCode === undefined
            ? t("artifact.terminal.exit_unknown")
            : t("artifact.terminal.exit_code", { code: props.payload.exitCode })}
        </span>
      </div>
      <div class="msg-artifact-terminal__toolbar">
        <SearchField
          clearable
          value={query()}
          placeholder={t("artifact.terminal.search")}
          size="sm"
          ariaKeyShortcuts="Enter Shift+Enter"
          onSubmit={findNext}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !event.shiftKey || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
            event.preventDefault()
            findPrevious()
          }}
          onValueChange={(value) => {
            setConversationArtifactDisplayState(props.stateKey, { query: value })
            search?.findNext(value, searchOptions(true))
          }}
        />
        <Button variant="ghost" size="sm" tone="neutral" disabled={!query()} onClick={findPrevious} title={`${t("artifact.terminal.previous_match")} (Shift+Enter)`}>
          {t("artifact.terminal.previous_match")}
        </Button>
        <Button variant="ghost" size="sm" tone="neutral" disabled={!query()} onClick={findNext}>
          {t("artifact.terminal.next_match")}
        </Button>
        <Show when={query()}>
          <span class="msg-artifact-terminal__results" role="status" aria-live="polite" aria-atomic="true">{resultStatus()}</span>
        </Show>
      </div>
      <div
        class="msg-artifact-terminal"
        role="log"
        aria-label={props.payload.title}
      >
        <div class="msg-artifact-terminal__viewport" ref={(element) => { host = element }} />
      </div>
    </ArtifactFrame>
  )
}
