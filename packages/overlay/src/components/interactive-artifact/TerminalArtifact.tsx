import { FitAddon } from "@xterm/addon-fit"
import { SearchAddon, type ISearchResultChangeEvent } from "@xterm/addon-search"
import { Terminal, type IDisposable } from "@xterm/xterm"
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
  let searchResultsSubscription: IDisposable | undefined
  let resizeObserver: ResizeObserver | undefined
  let stopThemeObserver: (() => void) | undefined
  let stopWheelGuard: (() => void) | undefined
  const query = () => conversationArtifactDisplayState(props.stateKey)?.query ?? ""
  const [results, setResults] = createSignal<ISearchResultChangeEvent>({ resultIndex: -1, resultCount: 0 })
  let activeMatchIndex =
    initialPosition?.searchQuery !== undefined &&
    initialPosition.searchQuery === query() &&
    typeof initialPosition.searchMatchIndex === "number" &&
    initialPosition.searchMatchIndex >= 0
      ? initialPosition.searchMatchIndex
      : -1
  let latestSearchResult: ISearchResultChangeEvent = { resultIndex: -1, resultCount: 0 }
  let restoringSearch = false
  const plain = stripAnsi(props.payload.output)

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

  const searchOptions = (incremental = false) => {
    if (!host) return { incremental }
    return { incremental, decorations: terminalSearchDecorations(host) }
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
    const currentQuery = query()
    if (!transcriptWritten || !currentQuery || !search || !terminal) return
    const targetIndex = activeMatchIndex
    restoringSearch = true
    try {
      search.clearDecorations()
      terminal.clearSelection()
      const options = searchOptions(false)
      const found = search.findNext(currentQuery, options)
      if (found && targetIndex > 0 && latestSearchResult.resultCount > 0) {
        const clampedTarget = Math.min(targetIndex, latestSearchResult.resultCount - 1)
        const startIndex = latestSearchResult.resultIndex >= 0 ? latestSearchResult.resultIndex : 0
        const steps =
          clampedTarget >= startIndex
            ? clampedTarget - startIndex
            : latestSearchResult.resultCount - startIndex + clampedTarget
        for (let step = 0; step < steps; step += 1) {
          search.findNext(currentQuery, options)
        }
      }
      activeMatchIndex = latestSearchResult.resultIndex
      const selection = terminal.getSelectionPosition()
      if (selection) {
        terminal.scrollToLine(Math.max(0, selection.start.y - Math.floor(terminal.rows / 2)))
      }
    } finally {
      restoringSearch = false
    }
  }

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
    searchResultsSubscription = search.onDidChangeResults((result) => {
      latestSearchResult = result
      setResults(result)
      if (!restoringSearch) activeMatchIndex = result.resultIndex
    })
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
    searchResultsSubscription?.dispose()
    searchResultsSubscription = undefined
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
            ...readingPosition(activeTerminal),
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
            if (!value) {
              search?.clearDecorations()
              terminal?.clearSelection()
              latestSearchResult = { resultIndex: -1, resultCount: 0 }
              setResults(latestSearchResult)
              return
            }
            search?.findNext(value, searchOptions(true))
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
        <div class="msg-artifact-terminal__viewport" ref={(element) => { host = element }} />
      </div>
    </ArtifactFrame>
  )
}
