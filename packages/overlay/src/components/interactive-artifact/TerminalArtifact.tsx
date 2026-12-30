import { FitAddon } from "@xterm/addon-fit"
import { SearchAddon } from "@xterm/addon-search"
import { Terminal } from "@xterm/xterm"
import stripAnsi from "strip-ansi"
import "@xterm/xterm/css/xterm.css"
import { Show, createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { localizeTerminal } from "../../utils/terminal-locale"
import { observeAppliedTheme, resolveTerminalTheme, terminalSearchDecorations } from "../../services/theme"
import { artifactTerminalPosition, setArtifactTerminalPosition, type TerminalReadingPosition, conversationArtifactDisplayState, setConversationArtifactDisplayState } from "../../store/conversation-ui"
import { captureApiAuthority } from "../../services/api"
import { localeTag, t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { Button } from "../ui/Button"
import { SearchField } from "../ui/SearchField"
import { ArtifactFrame } from "./ArtifactFrame"
import { attachEmbeddedSurfaceWheelGuard } from "./wheel-zoom-guard"

type TerminalPayload = Extract<InteractiveArtifactPayload, { renderer: "terminal@1" }>

function readingPosition(terminal: Terminal): TerminalReadingPosition {
  const buffer = terminal.buffer.active
  let line = buffer.viewportY
  // Reflow may remove a continuation; its logical line's first row survives.
  while (line > 0 && buffer.getLine(line)?.isWrapped) line--
  return { columns: terminal.cols, rows: terminal.rows, line, following: buffer.viewportY === buffer.baseY }
}

export function TerminalArtifact(props: { payload: TerminalPayload; stateKey: string }) {
  const owner = { id: props.stateKey, authority: captureApiAuthority() }
  const initialPosition = artifactTerminalPosition(owner.id, owner.authority)
  let transcriptWritten = false
  let host: HTMLDivElement | undefined
  let terminal: Terminal | undefined
  let fit: FitAddon | undefined
  let search: SearchAddon | undefined
  let resizeObserver: ResizeObserver | undefined
  let stopThemeObserver: (() => void) | undefined
  let stopWheelGuard: (() => void) | undefined
  const query = () => conversationArtifactDisplayState(props.stateKey)?.query ?? ""
  const [results, setResults] = createSignal({ resultIndex: -1, resultCount: 0 })
  let activeMatchIndex =
    initialPosition?.searchQuery !== undefined &&
    initialPosition.searchQuery === query() &&
    typeof initialPosition.searchMatchIndex === "number" &&
    initialPosition.searchMatchIndex >= 0
      ? initialPosition.searchMatchIndex
      : -1
  const plain = stripAnsi(props.payload.output)
  let offsets: number[] = []
  let renderGeneration = 0
  let showingMatch = false
  let transcriptPosition = initialPosition

  const applyLocale = () => localizeTerminal(terminal, props.payload.title)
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

  // Index source offsets, not terminal rows. Wrapped lines and scrollback
  // eviction cannot change the identity or ordinal of a match.
  function indexMatches(value: string) {
    offsets = []
    if (!value) return
    const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    for (const match of plain.matchAll(new RegExp(literal, "giu"))) offsets.push(match.index)
  }

  function restoreTranscript() {
    if (!terminal || !showingMatch) return
    showingMatch = false
    const generation = ++renderGeneration
    terminal.write("\x1bc" + props.payload.output, () => {
      if (!terminal || generation !== renderGeneration) return
      if (transcriptPosition && !transcriptPosition.following) terminal.scrollToLine(transcriptPosition.line)
      else terminal.scrollToBottom()
    })
  }

  function refreshSearch() {
    if (!terminal || !host || !search || !transcriptWritten) return
    const value = query()
    search.clearDecorations()
    terminal.clearSelection()
    if (!offsets.length) {
      activeMatchIndex = -1
      setResults({ resultIndex: -1, resultCount: 0 })
      restoreTranscript()
      return
    }
    if (!showingMatch) transcriptPosition = readingPosition(terminal)
    showingMatch = true
    activeMatchIndex = Math.min(Math.max(0, activeMatchIndex), offsets.length - 1)
    setResults({ resultIndex: activeMatchIndex, resultCount: offsets.length })
    const offset = offsets[activeMatchIndex]
    const end = offset + value.length
    // Keep complete neighbouring lines where possible, bounding even a
    // single extremely long line. Let xterm measure tabs and wide glyphs.
    const context = 4096
    const before = plain.slice(Math.max(0, offset - context), offset)
    const after = plain.slice(end, end + context)
    const prefix = offset > context ? before.slice(before.indexOf("\n") + 1) : before
    const suffix = end + context < plain.length && after.includes("\n") ? after.slice(0, after.lastIndexOf("\n")) : after
    const generation = ++renderGeneration
    let row = 0
    let column = 0
    // Queue the terminal reset with the write, so rapid navigation cannot
    // append a retired window to the next one.
    terminal.write("\x1bc" + prefix, () => {
      if (!terminal || generation !== renderGeneration) return
      const buffer = terminal.buffer.active
      row = buffer.baseY + buffer.cursorY
      column = buffer.cursorX
    })
    terminal.write(plain.slice(offset, end) + suffix, () => {
      if (!terminal || !host || !search || generation !== renderGeneration) return
      terminal.select(column, row, 1)
      search.findNext(value, { decorations: terminalSearchDecorations(host) })
      const position = terminal.getSelectionPosition()
      terminal.scrollToLine(Math.max(0, (position?.start.y ?? row) - Math.floor(terminal.rows / 2)))
    })
  }

  function moveMatch(direction: number) {
    if (!offsets.length) return
    activeMatchIndex = (activeMatchIndex + direction + offsets.length) % offsets.length
    refreshSearch()
  }

  const findNext = () => moveMatch(1)
  const findPrevious = () => moveMatch(-1)

  const hasUsableViewport = () => {
    if (!host) return false
    const rect = host.getBoundingClientRect()
    return rect.width >= 24 && rect.height >= 24
  }

  const fitTerminal = () => {
    if (!terminal || !fit || !transcriptWritten || !hasUsableViewport()) return false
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
        if (position.following) terminal.scrollToBottom()
        else if (marker && !marker.isDisposed) terminal.scrollToLine(marker.line)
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
    terminal.options.theme = resolveTerminalTheme(host)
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
      reflowCursorLine: true,
      screenReaderMode: true,
      scrollback: 20_000,
      fontSize: 12,
    })
    fit = new FitAddon()
    search = new SearchAddon()
    terminal.loadAddon(fit)
    terminal.loadAddon(search)
    stopWheelGuard = attachEmbeddedSurfaceWheelGuard(host)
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
      indexMatches(query())
      if (!fitTerminal()) refreshSearch()
      host.dataset.ready = "true"
    })
    resizeObserver = new ResizeObserver(fitTerminal)
    resizeObserver.observe(host)
  })

  onCleanup(() => {
    stopWheelGuard?.()
    stopWheelGuard = undefined
    stopThemeObserver?.()
    stopThemeObserver = undefined
    resizeObserver?.disconnect()
    resizeObserver = undefined
    renderGeneration++
    const activeTerminal = terminal
    terminal = undefined
    search = undefined
    fit = undefined
    if (!activeTerminal) return
    try {
      if (transcriptWritten && hasUsableViewport()) {
        const currentQuery = untrack(() => conversationArtifactDisplayState(owner.id)?.query ?? "")
        setArtifactTerminalPosition(
          owner.id,
          {
            ...(showingMatch && transcriptPosition ? transcriptPosition : readingPosition(activeTerminal)),
            ...(currentQuery && activeMatchIndex >= 0
              ? { searchQuery: currentQuery, searchMatchIndex: activeMatchIndex }
              : {}),
          },
          owner.authority,
        )
      }
    } finally {
      activeTerminal.dispose()
    }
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
        <code>{props.payload.command}</code>
        <span data-exit-code={props.payload.exitCode}>
          {props.payload.exitCode === undefined
            ? t("artifact.terminal.exit_unknown")
            : t("artifact.terminal.exit_code", { code: props.payload.exitCode })}
        </span>
      </div>
      <div class="msg-artifact-terminal__toolbar">
        <SearchField
          clearable
          spellcheck={false}
          autocomplete="off"
          autocapitalize="off"
          value={query()}
          placeholder={t("artifact.terminal.search")}
          size="sm"
          ariaKeyShortcuts="Enter Shift+Enter"
          onSubmit={findNext}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !event.shiftKey || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey) return
            event.preventDefault()
            findPrevious()
          }}
          onValueChange={(value) => {
            activeMatchIndex = -1
            setConversationArtifactDisplayState(props.stateKey, { query: value })
            indexMatches(value)
            refreshSearch()
          }}
        />
        <Button type="button" variant="ghost" size="sm" tone="neutral" disabled={!query()} onClick={findPrevious} aria-label={`${t("artifact.terminal.previous_match")} (Shift+Enter)`}>
          {t("artifact.terminal.previous_match")}
        </Button>
        <Button type="button" variant="ghost" size="sm" tone="neutral" disabled={!query()} onClick={findNext} aria-label={`${t("artifact.terminal.next_match")} (Enter)`}>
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
        <div class="msg-artifact-terminal__frame">
          <div class="msg-artifact-terminal__viewport" ref={(element) => { host = element }} />
        </div>
      </div>
    </ArtifactFrame>
  )
}
