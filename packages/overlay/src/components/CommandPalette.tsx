// ── CommandPalette ──
//
// Cmd+K / Ctrl+K modal that exposes the operator's most-used actions
// (task switching, settings navigation, theme/locale, logs) in a single
// searchable surface. Mounted once at app boot; visibility driven
// by an internal signal flipped by the global keyboard hotkey.
//
// Command sources:
//   * Recent items or paginated search (work ledger → project/session/task selection)
//   * Settings sections (CONFIG_SECTIONS -> openConfigDialog)
//   * Theme switcher (settingsStore.theme + applyTheme)
//   * Locale switcher
//   * New chat and the current page's continuous goal
//   * The selected Project's existing file workspace
//
// Search uses the existing Work Ledger query and cursor. Local commands use
// case-insensitive terms across their metadata. The shared Combobox owns active descendant,
// listbox option semantics, and keyboard navigation.

import { batch, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { unicodeCaseInsensitiveIncludes } from "@opencorvus-ai/util/unicode-search"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { isPlainEscapeKey, resolveClearableSearchEscape } from "../utils/keyboard"
import {
  WORK_LEDGER_SEARCH_DELAY_MS, loadWorkLedger, normalizeWorkLedgerSearch, workLedgerProject,
  type WorkLedgerCursor, type WorkLedgerMissionRow, type WorkLedgerRow, type WorkLedgerTaskRow,
} from "../services/work-ledger"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { t } from "../utils/i18n"
import { setAppStore } from "../store/app"
import { formatErrorDetails, reportError } from "../services/diagnostics"

import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { useDisclosure } from "../solid/disclosure"
import { COMMAND_PALETTE_SHORTCUT, useHotkey } from "../solid/hotkey"
import {
  captureModalOpener,
  clearPendingModalOpener,
  Dialog,
  handoffClosingModalOpener,
  hasActiveModalDialog,
} from "./ui/Dialog"
import { ComboboxControl } from "./ui/ComboboxControl"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { missionCardMatchExcerpt } from "./mission-card-summary"
import { Feedback } from "./ui/Feedback"
import {
  type Command, type CommandPaletteProps, createPaletteCommands, type PaletteLedgerRow,
  RECENT_COMMAND_LIMIT,
} from "./CommandPalette.commands"

const COMMAND_PALETTE_INPUT_ID = "commandPaletteInput"
const COMMAND_PALETTE_LISTBOX_ID = "commandPaletteListbox"
const LEDGER_PAGE_SIZE = 12

type LedgerReadMode = "initial" | "append" | "refresh"
type LedgerSearch = {
  query: string
  authority: ApiAuthority
  controller: AbortController
  refreshPending: boolean
  failedMode?: LedgerReadMode
}

function paletteLedgerRows(rows: readonly WorkLedgerRow[], query: string): PaletteLedgerRow[] {
  const entries: PaletteLedgerRow[] = []
  for (const row of rows) {
    if (row.kind === "project" && !query.trim()) continue
    // Mission results include descendants whose individual relevance is selected here.
    // The server already matched the Mission (including persisted message text) or one
    // of its tasks; preserve the Mission row whenever it matches directly OR when no
    // child task matched locally (indicating a server-side message-body match on the Mission).
    if (row.kind === "mission") {
      const matchingTasks = row.tasks.filter((task) => rowMatches(task, query))
      if (rowMatches(row, query) || matchingTasks.length === 0) entries.push(row)
      entries.push(...matchingTasks)
    } else {
      entries.push(row)
    }
  }
  return entries
}

function rowMatches(row: WorkLedgerMissionRow | WorkLedgerTaskRow, query: string): boolean {
  const term = query.trim()
  const displayWithDisambiguator = row.disambiguator
    ? `${row.title} ${row.disambiguator}`
    : undefined
  return [
    row.title,
    row.disambiguator,
    displayWithDisambiguator,
    row.id,
    row.directory,
    row.kind,
    workLedgerProject(row.directory)?.title,
    row.kind === "mission" ? row.pendingPromptText : undefined,
  ].some((part) => unicodeCaseInsensitiveIncludes(part ?? "", term))
}

function isFocusableVisibleElement(element: HTMLElement | null): element is HTMLElement {
  return Boolean(
    element &&
      element.isConnected &&
      element.getClientRects().length > 0 &&
      !element.matches(':disabled, [aria-disabled="true"]') &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]'),
  )
}

function findPersistentPopoverTrigger(active: HTMLElement | null): HTMLElement | null {
  if (!active || active === document.body) return null
  let current: HTMLElement | null = active
  while (current && current !== document.body) {
    const explicitTriggerID = current.getAttribute("data-focus-return-id")
    if (explicitTriggerID) {
      const explicitTrigger = document.getElementById(explicitTriggerID)
      if (explicitTrigger && explicitTrigger !== active && !current.contains(explicitTrigger)) return explicitTrigger
    }
    if (current.id) {
      const controller = document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(current.id)}"]`)
      if (controller && controller !== active && !current.contains(controller)) return controller
    }
    current = current.parentElement
  }
  return null
}

function focusPaletteReturnTarget(primary: HTMLElement | null, fallback: HTMLElement | null): void {
  if (isFocusableVisibleElement(primary)) {
    primary.focus({ preventScroll: true })
    return
  }
  if (isFocusableVisibleElement(fallback)) {
    fallback.focus({ preventScroll: true })
  }
}

export function CommandPalette(props: CommandPaletteProps) {
  const palette = useDisclosure()
  const [ledgerRows, setLedgerRows] = createSignal<PaletteLedgerRow[]>([])
  const [rawInput, setRawInput] = createSignal("")
  const query = createMemo(() => normalizeWorkLedgerSearch(rawInput()))
  const [ledgerCursor, setLedgerCursor] = createSignal<WorkLedgerCursor | null>(null)
  const [ledgerLoading, setLedgerLoading] = createSignal(false)
  const [initialLedgerPending, setInitialLedgerPending] = createSignal(false)
  const [ledgerError, setLedgerError] = createSignal<string>()
  let disposed = false
  let inputRef: HTMLInputElement | undefined
  let ledgerActionButton: HTMLButtonElement | undefined
  let ledgerSearch: LedgerSearch | undefined
  // Element that had focus right before the palette opened — restored on
  // close so keyboard users land back where they triggered Cmd+K from
  // (textarea, button, etc.) instead of leaking to <body>.
  let priorFocus: HTMLElement | null = null
  let priorFallbackFocus: HTMLElement | null = null
  let runAfterClose: (() => void) | undefined
  const visibleCommands = createPaletteCommands(props, ledgerRows, query)

  function capturePriorFocus(): void {
    const active = captureModalOpener()
    priorFocus = active
    priorFallbackFocus = findPersistentPopoverTrigger(active)
  }

  function ownsSearch(search: LedgerSearch): boolean {
    return !disposed && ledgerSearch === search && palette.open() && query() === search.query &&
      isApiAuthorityCurrent(search.authority)
  }

  async function loadLedger(search: LedgerSearch, mode: LedgerReadMode = "initial"): Promise<void> {
    if (!ownsSearch(search)) return
    search.refreshPending = false
    const action = ledgerActionButton === document.activeElement ? ledgerActionButton : undefined
    setLedgerLoading(true)
    const append = mode === "append"
    const rows = new Map((append ? ledgerRows() : []).map((row) => [`${row.kind}:${row.id}`, row]))
    let cursor = append ? ledgerCursor() : null
    const rowTarget = search.query
      ? mode === "refresh" ? Math.max(1, ledgerRows().length) : rows.size + 1
      : RECENT_COMMAND_LIMIT
    try {
      do {
        const result = await loadWorkLedger({
          search: search.query,
          limit: LEDGER_PAGE_SIZE,
          cursor,
          signal: search.controller.signal,
          authority: search.authority,
        })
        if (!ownsSearch(search)) return
        for (const row of paletteLedgerRows(result.rows, search.query)) {
          rows.set(`${row.kind}:${row.id}`, row)
        }
        cursor = result.nextCursor
      } while (cursor && rows.size < rowTarget)
      search.failedMode = undefined
      batch(() => {
        setLedgerRows(search.query ? [...rows.values()] : [...rows.values()].slice(0, RECENT_COMMAND_LIMIT))
        setLedgerCursor(search.query ? cursor : null)
        setLedgerError(undefined)
        if (mode === "initial") setInitialLedgerPending(false)
      })
    } catch (error) {
      if (!ownsSearch(search) || error instanceof ApiAuthorityChangedError) return
      if (error instanceof DOMException && error.name === "AbortError") return
      search.failedMode = mode
      setLedgerError(formatErrorDetails(error))
    } finally {
      if (ownsSearch(search)) {
        if (mode === "initial") setInitialLedgerPending(false)
        if (search.refreshPending) void loadLedger(search, "refresh")
        else setLedgerLoading(false)
        if (action && !action.isConnected && document.activeElement === document.body && inputRef?.isConnected) {
          inputRef.focus({ preventScroll: true })
        }
      }
    }
  }

  function loadMore() {
    const search = ledgerSearch
    if (!search || ledgerLoading()) return
    void loadLedger(search, search.failedMode ?? (ledgerCursor() ? "append" : "initial"))
  }

  createEffect(
    on(
      [palette.open, query, captureApiAuthority],
      ([open, term, authority]) => {
        ledgerSearch?.controller.abort()
        ledgerSearch = undefined
        setLedgerRows([])
        setLedgerCursor(null)
        setLedgerError(undefined)
        setLedgerLoading(open)
        setInitialLedgerPending(open)
        if (!open) {
          setRawInput("")
          return
        }
        const search = { query: term, authority, controller: new AbortController(), refreshPending: false }
        ledgerSearch = search
        const timer = setTimeout(() => void loadLedger(search), term ? WORK_LEDGER_SEARCH_DELAY_MS : 0)
        onCleanup(() => {
          clearTimeout(timer)
          search.controller.abort()
          if (ledgerSearch === search) ledgerSearch = undefined
        })
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    disposed = true
    ledgerSearch?.controller.abort()
    runAfterClose = undefined
    priorFocus = null
    priorFallbackFocus = null
  })
  const SEARCH_MEMBERSHIP_SOURCE_TYPES = new Set([
    "project.created",
    "project.updated",
    "project.deleted",
    "session.created",
    "session.deleted",
    "task.created",
    "task.deleted",
    "task.archived",
    "task.restored",
    "mission.created",
    "mission.deleted",
    "mission.archived",
    "mission.restored",
  ])
  onCleanup(subscribeWorkLedgerChanges((event) => {
    if (disposed) return
    const searchChanged =
      event.type === "work-ledger.changed" &&
      (event.titleChanged ||
        event.archiveUpdated ||
        (typeof event.sourceType === "string" && SEARCH_MEMBERSHIP_SOURCE_TYPES.has(event.sourceType)))
    if (!searchChanged && event.type !== "work-ledger.connected") return
    const search = ledgerSearch
    if (!search || !ownsSearch(search)) return
    if (ledgerLoading()) search.refreshPending = true
    else void loadLedger(search, "refresh")
  }))

  onMount(() => {
    const openFromChrome = () => {
      if (palette.open() || hasBlockingModalLayer()) return
      capturePriorFocus()
      palette.openIt()
    }
    window.addEventListener("oc:open-command-palette", openFromChrome)
    onCleanup(() => window.removeEventListener("oc:open-command-palette", openFromChrome))
  })

  function close() {
    if (!runAfterClose) handoffClosingModalOpener(priorFocus ?? priorFallbackFocus)
    palette.close()
  }

  function surfaceCommandFailure(
    cmd: Command,
    authority: ApiAuthority,
    err: unknown,
    returnFocusTarget?: HTMLElement | null,
  ) {
    if (disposed || !isApiAuthorityCurrent(authority) || err instanceof ApiAuthorityChangedError) return
    if (err instanceof DOMException && err.name === "AbortError") return
    reportError({
      title: t("common.error"),
      message: `${t("command_palette.label")}: ${cmd.label}`,
      details: formatErrorDetails(err),
    })
    if (cmd.id.startsWith("ledger:")) {
      const retry = async () => {
        const retryAuthority = captureApiAuthority()
        setAppStore("workspaceLocationError", (prev) =>
          prev?.kind === "restore" ? { ...prev, retrying: true } : prev,
        )
        try {
          await Promise.resolve(cmd.run({ returnFocusTarget }))
          if (!disposed && isApiAuthorityCurrent(retryAuthority)) {
            setAppStore("workspaceLocationError", null)
          }
        } catch (retryError) {
          surfaceCommandFailure(cmd, retryAuthority, retryError, returnFocusTarget)
        }
      }
      setAppStore("workspaceLocationError", {
        kind: "restore",
        error: new Error(`${cmd.label}: ${formatErrorDetails(err) || String(err)}`),
        retry,
        retrying: false,
      })
      window.requestAnimationFrame(() => {
        if (disposed) return
        const active = document.activeElement
        if (active && active !== document.body && active !== document.documentElement && active.isConnected) return
        const retryButton = document.querySelector<HTMLButtonElement>(".conversation-read-retry:not(:disabled)")
        if (retryButton?.isConnected && retryButton.getClientRects().length > 0) {
          retryButton.focus({ preventScroll: true })
          return
        }
        if (returnFocusTarget?.isConnected && returnFocusTarget.getClientRects().length > 0) {
          returnFocusTarget.focus({ preventScroll: true })
          return
        }
        const composer = document.querySelector<HTMLTextAreaElement>("#chatTextarea:not(:disabled)")
        if (composer?.isConnected && composer.getClientRects().length > 0) {
          composer.focus({ preventScroll: true })
        }
      })
    }
  }

  function executeCommand(
    cmd: Command,
    authority: ApiAuthority,
    returnFocusTarget?: HTMLElement | null,
  ) {
    if (disposed || !isApiAuthorityCurrent(authority)) return
    try {
      void Promise.resolve(cmd.run({ returnFocusTarget })).catch((err) => {
        surfaceCommandFailure(cmd, authority, err, returnFocusTarget)
      })
    } catch (err) {
      surfaceCommandFailure(cmd, authority, err, returnFocusTarget)
    }
  }

  function resolveOriginFocusTarget(): HTMLElement | null {
    if (priorFocus?.isConnected && priorFocus.getClientRects().length > 0) return priorFocus
    if (priorFallbackFocus?.isConnected && priorFallbackFocus.getClientRects().length > 0) return priorFallbackFocus
    return priorFocus ?? priorFallbackFocus
  }

  function runCommand(cmd: Command | null) {
    if (!cmd) return
    const authority = captureApiAuthority()
    const originFocus = resolveOriginFocusTarget()
    runAfterClose = cmd.runAfterClose ? () => executeCommand(cmd, authority, originFocus) : undefined
    close()
    if (!cmd.runAfterClose) executeCommand(cmd, authority, originFocus)
  }

  // Global hotkey: Cmd+K (mac) / Ctrl+K (others). Captured in capture
  // phase so we trump an open <textarea> default behavior. Skip when a
  // shared dialog content node is mounted — those modals own Esc/Enter.
  useHotkey({
    ...COMMAND_PALETTE_SHORTCUT,
    target: "window",
    capture: true,
    when: () => palette.open() || !hasBlockingModalLayer(),
    run: (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (palette.open()) {
        close()
        return
      }
      capturePriorFocus()
      palette.openIt()
    },
  })

  useHotkey(
    Array.from({ length: 9 }, (_, index) => ({
      key: String(index + 1),
      ctrl: true,
      meta: false,
      alt: false,
      shift: false,
      target: "window" as const,
      capture: true,
      when: () => palette.open(),
      run: (event: KeyboardEvent) => {
        const command = visibleCommands().filter((item) => item.id.startsWith("ledger:"))[index]
        if (!command) return
        event.preventDefault()
        event.stopPropagation()
        runCommand(command)
      },
    })),
  )

  return (
    <Dialog
      id="commandPaletteDialog"
      open={palette.open()}
      title={t("command_palette.label")}
      titleAs="h2"
      class="cmdk-dialog"
      overlayClass="cmdk-backdrop"
      formClass="cmdk-panel"
      headerClass="cmdk-header"
      onClose={() => {
        if (palette.open()) {
          if (!runAfterClose) handoffClosingModalOpener(priorFocus ?? priorFallbackFocus)
          close()
        }
      }}
      initialFocusTarget={() => inputRef}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        if (inputRef?.isConnected) inputRef.focus()
      }}
      onCloseAutoFocus={(event) => {
        const restore = !event.defaultPrevented
        event.preventDefault()
        const command = runAfterClose
        runAfterClose = undefined
        if (palette.open()) return
        const target = priorFocus
        const fallback = priorFallbackFocus
        priorFocus = null
        priorFallbackFocus = null
        // Combobox selection focuses its input after onChange. Restore only
        // once that focus scope has retired, preserving a command's new focus.
        if (!command && restore) {
          if (hasActiveModalDialog()) {
            handoffClosingModalOpener(target ?? fallback)
          } else {
            clearPendingModalOpener(target ?? fallback)
            focusPaletteReturnTarget(target, fallback)
          }
        }
        command?.()
      }}
    >
      <ComboboxControl<Command>
        class="cmdk-combobox"
        controlClass="cmdk-control"
        inputClass="cmdk-input"
        leadingIcon="search"
        listboxClass="cmdk-list"
        optionClass="cmdk-item"
        optionPrefixClass="cmdk-item-group"
        optionLabelClass="cmdk-item-label"
        optionDescriptionClass="cmdk-item-hint"
        inputID={COMMAND_PALETTE_INPUT_ID}
        listboxID={COMMAND_PALETTE_LISTBOX_ID}
        spellcheck={false}
        inputRef={(el) => {
          inputRef = el
        }}
        ariaLabel={t("cmdk.placeholder")}
        placeholder={t("cmdk.placeholder")}
        options={visibleCommands()}
        optionValue="id"
        optionTextValue={(command) => `${command.label} ${command.hint || ""} ${command.keywords || ""}`}
        optionLabel="label"
        value={null}
        open={palette.open()}
        noResetInputOnBlur
        preserveListFocusOnTab
        onInputKeyDown={(event) => {
          if (!isPlainEscapeKey(event)) return
          event.preventDefault()
          event.stopPropagation()
          close()
        }}
        onInputChange={setRawInput}
        clearable
        clearDataUI="cmdk-clear"
        preserveFocusedOptionOnInputChange={(value) => normalizeWorkLedgerSearch(value) === query()}
        loadingLeadingOptions={initialLedgerPending()}
        defaultFilter={() => true}
        allowsEmptyCollection
        closeOnSelection
        onChange={runCommand}
        renderOptionPrefix={(command) => (
          <>
            <Show when={command.groupStart}>
              <span
                class="cmdk-group-label oc-section-heading"
                role="presentation"
                onPointerDown={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
                onPointerUp={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
                onMouseDown={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
                onMouseUp={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
              >
                {command.group}
              </span>
            </Show>
            <span class="cmdk-item-icon" aria-hidden="true">
              <Icon name={command.icon} size="medium" />
            </span>
          </>
        )}
        renderOptionLabel={(command) => command.label}
        renderOptionDescription={(command) => (
          <>
            <Show when={command.hint}>
              <span class="cmdk-item-project">
                <Show when={command.pendingMissionRequest}>
                  {(request) => (
                    <span class="cmdk-item-draft" title={request()}>
                      {t("mission_board.create.manual_draft")} · <bdi>{missionCardMatchExcerpt(request(), query()) ?? request()}</bdi>
                    </span>
                  )}
                </Show>
                <span class="cmdk-item-project-path" title={command.hint}>{command.hint}</span>
              </span>
            </Show>
            <Show when={command.currentPreference}>
              <span>{t("cmdk.current_preference")}</span>
            </Show>
            <Show when={command.shortcut}>
              <span class="cmdk-item-shortcut">{command.shortcut}</span>
            </Show>
          </>
        )}
        optionData={(command) => ({
          "data-command-id": command.id,
          "data-kind": command.kind,
          "data-full-title": query() && (command.kind === "mission" || command.kind === "chat") ? "" : undefined,
          "data-group": command.group,
          "data-group-start": command.groupStart ? "" : undefined,
        })}
        emptyContent={<Show when={!ledgerLoading() && !ledgerError()}><div class="cmdk-empty">{t("cmdk.empty")}</div></Show>}
      />
      <Show when={ledgerLoading() || ledgerError() || ledgerCursor()}>
        <div class="cmdk-footer cmdk-ledger-footer">
          <Show when={ledgerLoading() && !ledgerError() && !ledgerCursor()}>
            <div role="status" aria-live="polite">{t("common.loading")}</div>
          </Show>
          <Show when={ledgerCursor() || ledgerError()}>
            <Button
              ref={ledgerActionButton}
              type="button"
              variant="ghost"
              size="md"
              tone="neutral"
              class="cmdk-ledger-action"
              aria-disabled={ledgerLoading() || undefined}
              aria-busy={ledgerLoading() || undefined}
              onClick={loadMore}
            >
              {t(ledgerError()
                ? ledgerLoading() ? "common.retrying" : "common.retry"
                : ledgerLoading() ? "common.loading" : "work_ledger.load_more")}
            </Button>
          </Show>
          <Show when={ledgerError()}>
            {(details) => <Feedback tone="error" details={details()}>{t("cmdk.search_failed")}</Feedback>}
          </Show>
        </div>
      </Show>
      <div class="cmdk-footer cmdk-hints-footer" aria-hidden="true">
        <span class="cmdk-hint-item">
          <kbd class="cmdk-hint-key">↑↓</kbd>
          <span>{t("cmdk.hint_navigate")}</span>
        </span>
        <span class="cmdk-hint-item">
          <kbd class="cmdk-hint-key">↵</kbd>
          <span>{t("cmdk.hint_open")}</span>
        </span>
        <span class="cmdk-hint-item" data-ui="cmdk-hint-escape">
          <kbd class="cmdk-hint-key">Esc</kbd>
          <span>{resolveClearableSearchEscape(rawInput()) === "clear" ? t("common.clear") : t("cmdk.hint_close")}</span>
        </span>
      </div>
    </Dialog>
  )
}
