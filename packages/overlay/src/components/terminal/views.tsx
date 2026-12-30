import { isImeKeyboardEvent, isPlainEscapeKey, resolveClearableSearchEscape } from "../../utils/keyboard"
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { dismissDetectedPort } from "../../services/detected-ports"
import { formatErrorDetails } from "../../services/diagnostics"
import { terminalTabState } from "../../services/pty"
import { t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { Icon } from "../ui/Icon"
import { SearchField } from "../ui/SearchField"
import { type TerminalPanelProps, type TerminalPaneProps } from "./model"
import { createTerminalPanelController, createTerminalPaneController } from "./controller"
import { PaneToolbar } from "./PaneToolbar"

import "@xterm/xterm/css/xterm.css"

export function TerminalPanel(props: TerminalPanelProps) {
  const {
    split,
    focused,
    setFocused,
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
  } = createTerminalPanelController(props)

  const [paneSearchOpen, setPaneSearchOpen] = createSignal<[boolean, boolean]>([false, false])
  const [paneChromePx, setPaneChromePx] = createSignal<[number, number]>([0, 0])
  const setSearchOpenForPane = (index: 0 | 1, open: boolean) => {
    setPaneSearchOpen((prev) => {
      if (prev[index] === open) return prev
      return index === 0 ? [open, prev[1]] : [prev[0], open]
    })
  }
  createEffect(() => {
    const isSplit = split()
    const isWide = wide()
    const searchFlags = paneSearchOpen()
    const container = bindings.panes
    if (!isSplit || isWide || !container) {
      setPaneChromePx([0, 0])
      return
    }
    const observedNodes = new WeakSet<Element>()
    const observeNode = (node: Element | null | undefined) => {
      if (!node || !observer || observedNodes.has(node)) return
      observedNodes.add(node)
      observer.observe(node)
    }
    const measure = () => {
      if (!container.isConnected) return
      const panes = Array.from(container.children).filter((el): el is HTMLElement =>
        el.classList.contains("terminal-panel__pane"),
      )
      const next: [number, number] = [0, 0]
      for (const idx of [0, 1] as const) {
        const paneEl = panes[idx]
        if (!paneEl) continue
        observeNode(paneEl)
        const header = paneEl.querySelector<HTMLElement>(".terminal-panel__pane-header")
        const searchBar = searchFlags[idx] ? paneEl.querySelector<HTMLElement>(".terminal-panel__search-bar") : null
        observeNode(header)
        observeNode(searchBar)
        next[idx] = Math.ceil((header?.getBoundingClientRect().height ?? 0) + (searchBar?.getBoundingClientRect().height ?? 0))
      }
      setPaneChromePx((prev) => (prev[0] === next[0] && prev[1] === next[1] ? prev : next))
    }
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined
    const mutation = typeof MutationObserver !== "undefined" ? new MutationObserver(measure) : undefined
    observeNode(container)
    for (const child of Array.from(container.children)) {
      if (child.classList.contains("terminal-panel__pane")) {
        observeNode(child)
        mutation?.observe(child, { childList: true, subtree: true, characterData: true })
      }
    }
    const frame = requestAnimationFrame(measure)
    onCleanup(() => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      mutation?.disconnect()
    })
  })
  createEffect(() => {
    const isSplit = split()
    const isWide = wide()
    const activeIndex = focused()
    const searchFlags = paneSearchOpen()
    const chrome = paneChromePx()
    const container = bindings.panes
    if (!isSplit || isWide || !container) return
    void searchFlags[activeIndex]
    void chrome[activeIndex]
    const frame = requestAnimationFrame(() => {
      if (!container.isConnected) return
      const panes = Array.from(container.children).filter((el): el is HTMLElement =>
        el.classList.contains("terminal-panel__pane"),
      )
      const activePane = panes[activeIndex]
      if (!activePane) return
      const containerRect = container.getBoundingClientRect()
      const paneRect = activePane.getBoundingClientRect()
      if (paneRect.bottom > containerRect.bottom) {
        const needed = Math.ceil(paneRect.bottom - containerRect.bottom)
        const maxWithoutClippingTop = Math.max(0, Math.floor(paneRect.top - containerRect.top))
        const delta = paneRect.height <= containerRect.height ? needed : maxWithoutClippingTop
        if (delta > 0) container.scrollTop += delta
      } else if (paneRect.top < containerRect.top) {
        container.scrollTop -= Math.ceil(containerRect.top - paneRect.top)
      }
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })
  const minTrackPx = (index: 0 | 1) => {
    if (wide()) return 0
    const scale =
      typeof document !== "undefined"
        ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale")) || 1
        : 1
    const baseMin = (paneSearchOpen()[index] ? 88 : 54) * scale
    const measuredChrome = paneChromePx()[index]
    const stageFloor = Math.ceil(44 * scale)
    return measuredChrome > 0 ? Math.max(baseMin, measuredChrome + stageFloor) : baseMin
  }
  const minTrack = (index: 0 | 1) => {
    if (wide()) return "0"
    const px = minTrackPx(index)
    if (px > 0) return `${Math.ceil(px)}px`
    if (paneSearchOpen()[index]) {
      return `calc(88px * var(--ui-scale))`
    }
    return `calc(54px * var(--ui-scale))`
  }
  const splitBounds = () => {
    if (wide()) return { min: 25, max: 75 }
    const total = panesSize().height
    if (total <= 0) return { min: 25, max: 75 }
    const dividerPx = 6
    const available = Math.max(1, total - dividerPx)
    const min0 = minTrackPx(0)
    const min1 = minTrackPx(1)
    if (min0 + min1 >= available) {
      const equal = Math.round((min0 / Math.max(1, min0 + min1)) * 100)
      return { min: equal, max: equal }
    }
    const min = Math.max(25, Math.min(75, Math.ceil((min0 / available) * 100)))
    const max = Math.min(75, Math.max(25, Math.floor(100 - (min1 / available) * 100)))
    if (min >= max) {
      const mid = Math.round((min + max) / 2)
      return { min: mid, max: mid }
    }
    return { min, max }
  }
  const effectiveRatio = () => {
    const { min, max } = splitBounds()
    return Math.max(min, Math.min(max, ratio()))
  }

  const pane = (index: 0 | 1) => (
    <TerminalPane
      {...props}
      paneIndex={index}
      toolbar={bindings.toolbar}
      project={project()}
      split={split()}
      focused={focused() === index}
      onFocusPane={() => setFocused(index)}
      claimSplitFocus={() => claimSplitFocus(index)}
      panelContainsFocus={panelContainsFocus}
      toggleSplit={toggleSplit}
      onSearchOpenChange={(open) => setSearchOpenForPane(index, open)}
    />
  )

  return (
    <section
      ref={(element) => {
        bindings.panelRoot = element
      }}
      class="terminal-panel"
      data-ui="terminal-panel"
      data-split={String(split())}
      data-status={terminalTabState(props.tabID)?.status ?? "idle"}
      aria-label={t("right_dock.tool.terminal")}
      onKeyDown={(event) => {
        if (event.defaultPrevented || isImeKeyboardEvent(event)) return
        if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.code === "Digit5" && directory()) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) toggleSplit()
        }
      }}
    >
      <Show
        when={directory()}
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
        <div ref={bindings.toolbar} />
        <Show when={ports().length}>
          <div class="terminal-panel__ports" data-ui="terminal-detected-ports">
            <For each={ports()}>
              {(entry) => (
                <div class="terminal-panel__port">
                  <button
                    type="button"
                    data-ui="terminal-port-open"
                    title={t("terminal.port_open", { url: entry.url })}
                    aria-label={t("terminal.port_open", { url: entry.url })}
                    onClick={() => props.onOpenUrl?.(entry.url)}
                  >
                    <span class="local-server-dot" aria-hidden="true" />
                    {entry.host}:{entry.port}
                  </button>
                  <button
                    type="button"
                    data-ui="terminal-port-copy"
                    title={t("browser_preview.web.copy_url")}
                    aria-label={t("browser_preview.web.copy_url")}
                    onClick={() => void copyPort(entry.url)}
                  >
                    <Show when={copyStatus()?.url === entry.url} fallback={<Icon name="copy" size="compact" />}>
                      <span role="status">
                        {t(copyStatus()?.failed ? "terminal.port_copy_failed" : "common.copied")}
                      </span>
                    </Show>
                  </button>
                  <button
                    type="button"
                    data-ui="terminal-port-dismiss"
                    title={t("common.dismiss")}
                    aria-label={t("common.dismiss")}
                    onClick={() => dismissDetectedPort(entry.directory, entry.key)}
                  >
                    <Icon name="close" size="compact" />
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>
        <div
          ref={observePanes}
          class="terminal-panel__panes"
          data-wide={String(wide())}
          style={
            split()
              ? {
                  [wide() ? "grid-template-columns" : "grid-template-rows"]:
                    `minmax(${minTrack(0)}, ${effectiveRatio()}fr) auto minmax(${minTrack(1)}, ${100 - effectiveRatio()}fr)`,
                }
              : {}
          }
        >
          {pane(0)}
          <Show when={split()}>
            <div
              class="terminal-panel__divider"
              data-ui="terminal-split-resizer"
              role="separator"
              tabIndex={0}
              aria-label={t("terminal.resize_split")}
              aria-orientation={wide() ? "vertical" : "horizontal"}
              aria-valuemin={splitBounds().min}
              aria-valuemax={splitBounds().max}
              aria-valuenow={Math.round(effectiveRatio())}
              onPointerDown={(event) => {
                if (event.button !== 0) return
                event.preventDefault()
                event.currentTarget.setPointerCapture(event.pointerId)
              }}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
                const rect = bindings.panes.getBoundingClientRect()
                const bounds = splitBounds()
                resize(
                  100 * (wide() ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height),
                  bounds.min,
                  bounds.max,
                )
              }}
              onDblClick={() => {
                const bounds = splitBounds()
                resize(50, bounds.min, bounds.max)
              }}
              onKeyDown={(event) => {
                if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                const step = wide() ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
                if (!step.includes(event.key)) return
                event.preventDefault()
                const bounds = splitBounds()
                resize(effectiveRatio() + (event.key === step[0] ? -5 : 5), bounds.min, bounds.max)
              }}
            />
            {pane(1)}
          </Show>
        </div>
      </Show>
    </section>
  )
}

function TerminalPane(props: TerminalPaneProps) {
  const controller = createTerminalPaneController(props)
  const {
    primary, operationFailure, selectedProfileID, status, exitCode, errorDetails, errorSummary, searchOpen,
    searchQuery, updateSearchQuery, searchCaseSensitive, setSearchCaseSensitive, searchRegex,
    setSearchRegex, searchRegexError, scrolledUp, setScrolledUp, paneDisplayTitle, searchStatusText,
    sendTerminalToChat, outputOwner, startSession, retrySession, truncationNotice, runSearch, refreshSearchHighlights, toggleSearch,
    statusLabel, bindings,
  } = controller

  createEffect(() => {
    props.onSearchOpenChange?.(searchOpen())
  })
  onCleanup(() => {
    props.onSearchOpenChange?.(false)
  })

  return (
    <section
      ref={(element) => { bindings.root = element }}
      class="terminal-panel__pane"
      data-ui="terminal-pane"
      data-pane-index={props.paneIndex}
      data-focused={String(props.focused)}
      data-search-open={searchOpen() ? "true" : undefined}
      onFocusIn={props.onFocusPane}
      onPointerDown={props.onFocusPane}
      data-status={status()}
      aria-label={paneDisplayTitle()}
      onKeyDown={(event) => {
        if (event.defaultPrevented || isImeKeyboardEvent(event)) return
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
          event.preventDefault()
          event.stopPropagation()
          if (!searchOpen()) toggleSearch()
          else if (bindings.searchInputRef?.isConnected) bindings.searchInputRef.focus({ preventScroll: true })
        }
      }}
    >
      <PaneToolbar pane={props} controller={controller} />

      <Show when={props.split}>
        <div class="terminal-panel__pane-header">
          <span class="terminal-panel__status-dot" data-status={status()} aria-hidden="true" />
          <span>{paneDisplayTitle()}</span>
          <Show when={!primary}>
            <button
              type="button"
              data-ui="terminal-split-close"
              aria-label={t("terminal.close_split")}
              title={t("terminal.close_split")}
              onClick={props.toggleSplit}
            >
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
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            inputRef={(el) => {
              bindings.searchInputRef = el
            }}
            inputDataUI="terminal-search-input"
            clearDataUI="terminal-search-clear"
            value={searchQuery()}
            invalid={Boolean(searchRegexError())}
            placeholder={t("artifact.terminal.search")}
            onValueChange={updateSearchQuery}
            onSubmit={() => runSearch("next")}
            onKeyDown={(event) => {
              if (isPlainEscapeKey(event)) {
                if (resolveClearableSearchEscape(searchQuery()) === "clear") return
                event.preventDefault()
                event.stopPropagation()
                toggleSearch()
                return
              }
              if (event.key === "Enter" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault()
                runSearch("previous")
              }
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="terminal-panel__search-flag"
            data-ui="terminal-search-case"
            aria-pressed={searchCaseSensitive()}
            title={t("workspace_search.case_sensitive")}
            aria-label={t("workspace_search.case_sensitive")}
            onClick={() => {
              setSearchCaseSensitive((value) => !value)
              refreshSearchHighlights()
            }}
          >
            Aa
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="terminal-panel__search-flag"
            data-ui="terminal-search-regex"
            aria-pressed={searchRegex()}
            title={t("workspace_search.use_regex")}
            aria-label={t("workspace_search.use_regex")}
            onClick={() => {
              setSearchRegex((value) => !value)
              refreshSearchHighlights()
            }}
          >
            .*
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-ui="terminal-search-prev"
            disabled={!searchQuery() || Boolean(searchRegexError())}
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
            data-ui="terminal-search-next"
            disabled={!searchQuery() || Boolean(searchRegexError())}
            title={t("artifact.terminal.next_match")}
            aria-label={t("artifact.terminal.next_match")}
            onClick={() => runSearch("next")}
          >
            <Icon name="chevron-down" size="compact" />
          </Button>
          <Show when={searchStatusText()}>
            {(text) => (
              <span
                class="terminal-panel__search-status"
                data-ui="terminal-search-status"
                data-invalid={searchRegexError() ? "true" : undefined}
                role={searchRegexError() ? "alert" : "status"}
                aria-live={searchRegexError() ? undefined : "polite"}
                title={searchRegexError() ?? undefined}
              >
                {text()}
              </span>
            )}
          </Show>
          <Show when={scrolledUp()}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              class="terminal-panel__scroll-bottom terminal-panel__scroll-bottom--inline"
              data-ui="terminal-scroll-bottom"
              onClick={(event) => {
                event.stopPropagation()
                bindings.terminal?.scrollToBottom()
                setScrolledUp(false)
                bindings.restoreTerminalFocus(undefined, { explicit: true, target: "terminal" })
              }}
            >
              <Icon name="chevron-down" size="compact" />
              <span>{t("terminal.scroll_to_bottom")}</span>
            </Button>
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

      <Show when={operationFailure()}>
        {(failure) => (
          <Feedback tone="error" details={formatErrorDetails(failure().error)}>
            {t(`terminal.${failure().operation}_failed`)}
          </Feedback>
        )}
      </Show>
      <Show when={truncationNotice()}>
        <Feedback tone="warning">{truncationNotice()}</Feedback>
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
                data-ui="terminal-error-retry"
                aria-disabled={status() === "starting" || undefined}
                aria-busy={status() === "starting" || undefined}
                onClick={() => {
                  if (status() === "starting") return
                  if (status() === "missing") void startSession(selectedProfileID() || undefined, { kind: "create" })
                  else void retrySession()
                }}
              >
                {t(status() === "missing" ? "terminal.create" : status() === "disconnected" ? "terminal.reconnect" : "common.retry")}
              </Button>
            }
          >
            {errorSummary()}
          </Feedback>
        </div>
      </Show>

      <div class="terminal-panel__stage" onClick={() => bindings.restoreTerminalFocus(undefined, { explicit: true, target: "terminal" })}>
        <div
          class="terminal-panel__viewport"
          ref={(el) => {
            bindings.viewportHost = el
          }}
        />
        <Show when={scrolledUp() && !searchOpen()}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            class="terminal-panel__scroll-bottom"
            data-ui="terminal-scroll-bottom"
            onClick={(event) => {
              event.stopPropagation()
              bindings.terminal?.scrollToBottom()
              setScrolledUp(false)
              bindings.restoreTerminalFocus(undefined, { explicit: true })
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
              disabled={!outputOwner()}
              onClick={() => sendTerminalToChat("recent")}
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
              onClick={() => void startSession(selectedProfileID() || undefined, { kind: "create" })}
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
