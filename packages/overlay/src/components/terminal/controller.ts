import { isImeKeyboardEvent } from "../../utils/keyboard"
import { FitAddon } from "@xterm/addon-fit"
import { SearchAddon } from "@xterm/addon-search"
import { Terminal, type IDisposable, type ILink } from "@xterm/xterm"
import { createEffect, createMemo, on, onCleanup, onMount } from "solid-js"
import { captureApiAuthority } from "../../services/api"
import { captureTerminalCommands } from "../../services/terminal-command-capture"
import { openFileEditor } from "../../services/file-workbench"
import { getHostTransport } from "../../services/host-transport-runtime"
import { terminalReceipt } from "../../services/pty"
import { localizeTerminal } from "../../utils/terminal-locale"
import { observeAppliedTheme } from "../../services/theme"
import { localeTag, t } from "../../utils/i18n"
import {
  collectWrappedTerminalLine,
  findTerminalLinksInLine,
  mapLogicalSpanToBufferRange,
  resolveTerminalFileLink,
} from "../../utils/terminal-links"
import {
  clearTerminalPreservingActivePrompt,
  sharedTerminalFontSize,
  shouldSendHostClearScreen,
  type TerminalPaneProps,
} from "./model"
import { shouldTransferSplitFocus } from "./panel-focus"
import { createPaneSession } from "./pane-session"

export { createTerminalPanelController } from "./panel"

export function createTerminalPaneController(props: TerminalPaneProps) {
  const {
    pane, updateSession, disposeSession, captureFocusOwner, restoreTerminalFocus, currentSession, ownsInput, primary, blocks, setBlocks,
    historyOpen, setHistoryOpen, operationFailure, publishReceipt, profiles, selectedProfileID, customTitle,
    setCustomTitle, renaming, renameDraft, setRenameDraft, status, truncationNotice, exitCode, errorDetails,
    errorSummary, enqueueInput, setSearchResults, search, hasSelection, handleSelectionChange, scrolledUp, setScrolledUp,
    adjustTerminalFontSize, resetTerminalFontSize, runCommandInTerminal, copiedSelection, currentDirectory,
    shortDirectory, activeProfile, resolvedTitle, paneDisplayTitle, updateScrollState, applyTerminalTheme, fitScheduler, openRename,
    finishRename, outputOwner, sendTerminalToChat, copyTerminalSelection, retrySession, startSession, replaceSession,
  } = createPaneSession(props)
  let searchResultsSub: IDisposable | undefined
  let dataInputSub: IDisposable | undefined
  let selectionSub: IDisposable | undefined
  let scrollSub: IDisposable | undefined
  let linkProviderSub: IDisposable | undefined
  let resizeObserver: ResizeObserver | undefined
  let stopThemeObserver: (() => void) | undefined

  onMount(() => {
    if (!pane.viewportHost) return
    pane.terminal = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      convertEol: false,
      scrollback: 10_000,
      fontSize: sharedTerminalFontSize(),
      lineHeight: 1.35,
    })
    pane.fitAddon = new FitAddon()
    pane.searchAddon = new SearchAddon()
    pane.terminal.loadAddon(pane.fitAddon)
    pane.terminal.loadAddon(pane.searchAddon)
    searchResultsSub = pane.searchAddon.onDidChangeResults((event) => setSearchResults(event))
    pane.capture = captureTerminalCommands(pane.terminal, setBlocks)
    dataInputSub = pane.terminal.onData((data) => {
      const current = status()
      if (current === "running" || current === "starting") pane.capture?.onInput(data)
      enqueueInput(data)
    })
    selectionSub = pane.terminal.onSelectionChange(() => handleSelectionChange())
    scrollSub = pane.terminal.onScroll(() => updateScrollState())
    linkProviderSub = pane.terminal.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const buffer = pane.terminal?.buffer.active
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

    pane.terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || isImeKeyboardEvent(event)) return true
      // Once the terminal process is no longer live (e.g., exited), release plain
      // Tab/Shift+Tab so keyboard users traverse straight to the exit-banner controls.
      if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey && status() !== "running") {
        return false
      }
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === "Digit5") return false

      // Copy selection with Ctrl/Cmd+Shift+C, or Ctrl/Cmd+C when text is highlighted.
      if (mod && !event.altKey && key === "c" && (event.shiftKey || pane.terminal?.hasSelection())) {
        const selection = pane.terminal?.getSelection()
        if (selection) {
          event.preventDefault()
          copyTerminalSelection()
        }
        return false
      }

      // Paste clipboard text with Ctrl/Cmd+Shift+V (or Cmd+V on macOS) without leaking \x16.
      if (mod && !event.altKey && key === "v" && event.shiftKey) {
        event.preventDefault()
        const target = currentSession()
        if (!target || status() !== "running") return false
        const transport = getHostTransport()
        void terminalReceipt("paste", () =>
          transport.capabilities.nativeCommands["clipboard.readText"]
            ? (transport.native({ kind: "clipboard.readText" }) as Promise<string>)
            : navigator.clipboard.readText(),
        ).then((receipt) => {
          if (!ownsInput(target)) return
          publishReceipt(receipt)
          if (receipt.status === "accepted" && receipt.value && status() === "running") pane.terminal?.paste(receipt.value)
        })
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
        if (!search.searchOpen()) search.toggleSearch()
        else if (pane.searchInputRef?.isConnected) pane.searchInputRef.focus({ preventScroll: true })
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
        (mod &&
          event.altKey &&
          (key === "b" || key === "w" || key === "m" || key === "t" || key === "s" || event.code === "Backslash")) ||
        (mod && event.shiftKey && !event.altKey && (key === "f" || key === "e")) ||
        (event.altKey &&
          !mod &&
          !event.shiftKey &&
          (event.key === "[" || event.key === "]" || /^[1-9]$/.test(event.key))) ||
        (event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.key === "`")
      ) {
        return false
      }

      return true
    })
    pane.terminal.open(pane.viewportHost)
    createEffect(() => {
      const interactive = status() === "running" || status() === "starting"
      const textarea = pane.terminal?.textarea
      if (!textarea) return
      textarea.tabIndex = interactive ? 0 : -1
    })
    createEffect(() => localizeTerminal(pane.terminal, undefined, props.split ? paneDisplayTitle() : undefined))
    applyTerminalTheme()
    stopThemeObserver = observeAppliedTheme(() => {
      applyTerminalTheme()
      search.refreshSearchHighlights()
    })
    resizeObserver = new ResizeObserver(() => fitScheduler.schedule())
    resizeObserver.observe(pane.viewportHost)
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
      () => [props.active(), currentDirectory(), captureApiAuthority().revision] as const,
      updateSession,
    ),
  )

  createEffect(() => {
    if (props.active() && props.focused) fitScheduler.schedule()
    else setHistoryOpen(false)
  })

  // Dock visibility can recompute while this pane stays active. Only an internal
  // split can transfer focus without a change to the active/focused state.
  const isActiveFocused = createMemo(() => props.active() && props.focused)
  createEffect(
    on([isActiveFocused, () => props.split], ([activeFocused, split], previous) => {
      const splitTransfer = split !== previous?.[1] && shouldTransferSplitFocus({
        activeInsidePanel: Boolean(props.claimSplitFocus?.()),
        targetFocused: props.focused,
        panelActive: props.active(),
      })
      if (!activeFocused || (previous?.[0] !== false && !splitTransfer)) return
      const owns = captureFocusOwner()
      let cancelled = false
      onCleanup(() => {
        cancelled = true
      })
      queueMicrotask(() => {
        if (cancelled) return
        restoreTerminalFocus(owns, splitTransfer ? { explicit: true } : undefined)
        if (!splitTransfer) return
        requestAnimationFrame(() => {
          if (cancelled) return
          const active = document.activeElement
          if (!active || active === document.body || active === document.documentElement || !active.isConnected) {
            restoreTerminalFocus(owns, { explicit: true })
          }
        })
      })
    }),
  )

  onCleanup(() => {
    disposeSession()
    stopThemeObserver?.()
    resizeObserver?.disconnect()
    searchResultsSub?.dispose()
    dataInputSub?.dispose()
    selectionSub?.dispose()
    scrollSub?.dispose()
    linkProviderSub?.dispose()
    pane.terminal?.dispose()
    pane.terminal = undefined
    pane.fitAddon = undefined
    pane.searchAddon = undefined
  })

  const statusLabel = createMemo(() => {
    const current = status()
    if (current === "running") return t("terminal.status.running")
    if (current === "starting") return t("terminal.status.starting")
    if (current === "exited") {
      const code = exitCode()
      return code === null ? t("terminal.status.exited") : t("terminal.status.exited_code", { code: code.toLocaleString(localeTag()) })
    }
    if (current === "missing") return t("terminal.status.missing")
    if (current === "disconnected") return t("terminal.status.disconnected")
    if (current === "error") return t("terminal.status.error")
    return t("terminal.status.idle")
  })

  const bindings = {
    restoreTerminalFocus,
    set root(value: HTMLElement) {
      pane.root = value
    },
    get capture() {
      return pane.capture
    },
    get viewportHost() {
      return pane.viewportHost
    },
    set viewportHost(value: typeof pane.viewportHost) {
      pane.viewportHost = value
    },
    get searchInputRef() {
      return pane.searchInputRef
    },
    set searchInputRef(value: typeof pane.searchInputRef) {
      pane.searchInputRef = value
    },
    get renameInputRef() {
      return pane.renameInputRef
    },
    set renameInputRef(value: typeof pane.renameInputRef) {
      pane.renameInputRef = value
    },
    get terminal() {
      return pane.terminal
    },
    get searchAddon() {
      return pane.searchAddon
    },
    get activeSessionRef() {
      return currentSession()
    },
  }
  function clearTerminal() {
    const terminal = pane.terminal
    if (!terminal) return
    const sendHostClear = shouldSendHostClearScreen({
      status: status(),
      bufferType: terminal.buffer.active.type,
      profileIcon: activeProfile()?.icon,
    })
    clearTerminalPreservingActivePrompt(terminal)
    setScrolledUp(false)
    if (sendHostClear) {
      // Clear the host PTY/ConPTY screen buffer as well so subsequent
      // resizes or splits do not replay cleared lines from the host screen.
      enqueueInput("\x0c")
    }
  }

  return {
    primary,
    blocks,
    historyOpen,
    setHistoryOpen,
    operationFailure,
    profiles,
    selectedProfileID,
    customTitle,
    setCustomTitle,
    renaming,
    renameDraft,
    setRenameDraft,
    status,
    exitCode,
    errorDetails,
    errorSummary,
    ...search,
    hasSelection,
    scrolledUp,
    setScrolledUp,
    clearTerminal,
    adjustTerminalFontSize,
    resetTerminalFontSize,
    runCommandInTerminal,
    copiedSelection,
    currentDirectory,
    shortDirectory,
    activeProfile,
    resolvedTitle,
    paneDisplayTitle,
    openRename,
    finishRename,
    sendTerminalToChat,
    outputOwner,
    copyTerminalSelection,
    startSession, replaceSession, retrySession, truncationNotice,
    statusLabel,
    bindings,
  }
}
