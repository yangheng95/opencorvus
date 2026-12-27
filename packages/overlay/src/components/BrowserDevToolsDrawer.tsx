import { browserDevToolsHeight, currentUIScale } from "../utils/layout-tokens"
import { batch, createEffect, createMemo, createSignal, For, Index, Match, onCleanup, Show, Switch, untrack } from "solid-js"
import {
  clearBrowserDevTools, getBrowserDevTools, inspectBrowserElement, type BrowserDevToolsSnapshot,
  type BrowserInspectInput, type BrowserInspectedElement, type BrowserTarget,
} from "../services/browser"
import {
  formatBrowserConsoleForChat, formatBrowserElementForChat, formatBrowserNetworkForChat, formatBrowserPerfForChat,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import {
  countDevToolsIssues, filterConsoleItems, filterNetworkEntries, formatDevToolsBytes, formatDevToolsDuration, isFailedRequest,
  type ConsoleFilter, type ConsoleItem, type NetworkFilter,
} from "../utils/browser-devtools"
import { formatErrorSummary } from "../utils/error-details"
import { localeTag, t } from "../utils/i18n"
import { guardModifiedSearchEscape, guardNativeFormEnter, isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { randomUUID } from "../utils/random-id"
import { Button } from "./ui/Button"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { Feedback } from "./ui/Feedback"
import { Icon, type IconName } from "./ui/Icon"

const tabs = ["console", "network", "elements", "performance"] as const
type Tab = typeof tabs[number]
type Tools = ReturnType<typeof createBrowserDevTools>

export function createBrowserDevTools(input: {
  target: () => BrowserTarget | undefined
  active: () => boolean
  tabId: () => string | undefined
  url: () => string | undefined
  evaluate: (expression: string, complete: (text: string, ok: boolean) => void) => Promise<void>
}) {
  const [open, setOpen] = createSignal(false)
  const [tab, setTab] = createSignal<Tab>("console")
  const bounds = browserDevToolsHeight()
  const [height, setHeight] = createSignal(bounds.clamp(272))
  const [snapshot, setSnapshot] = createSignal<BrowserDevToolsSnapshot>()
  const [inspectMode, setInspectMode] = createSignal(false)
  const [element, setElement] = createSignal<BrowserInspectedElement>()
  const [miss, setMiss] = createSignal(false)
  const [error, setError] = createSignal("")
  const [readError, setReadError] = createSignal("")
  const [evaluating, setEvaluating] = createSignal(false)
  const [evaluations, setEvaluations] = createSignal<ConsoleItem[]>([])
  const issues = createMemo(() => countDevToolsIssues(snapshot()))
  const target = createMemo(input.target)
  const tabId = createMemo(input.tabId)
  const url = createMemo(input.url)
  const scope = createMemo(() => {
    const connection = target()
    const id = tabId()
    const address = url()
    if (connection && id && address && input.active()) return { connection, id, address }
  })
  let reading: AbortController | undefined
  let inspecting: AbortController | undefined
  const message = (cause: unknown) => formatErrorSummary(cause)

  async function refresh() {
    const current = scope()
    if (!current) return
    reading?.abort()
    const controller = reading = new AbortController()
    try {
      const next = await getBrowserDevTools(current.connection, current.id, controller.signal)
      if (controller.signal.aborted || scope() !== current || next.tabId !== current.id || next.url !== current.address) return
      setSnapshot(next)
      setReadError("")
    } catch (cause) {
      if (!controller.signal.aborted) setReadError(message(cause))
    } finally {
      if (reading === controller) reading = undefined
    }
  }

  async function inspect(point: BrowserInspectInput, recheck = false) {
    const current = scope()
    if (!current) return
    inspecting?.abort()
    const controller = inspecting = new AbortController()
    if (!recheck) {
      setInspectMode(false)
      setTab("elements")
      setOpen(true)
      setElement(undefined)
      setMiss(false)
      setError("")
    }
    try {
      const result = await inspectBrowserElement(current.connection, { ...point, tabId: current.id }, controller.signal)
      if (controller.signal.aborted || scope() !== current || result.tabId !== current.id || result.url !== current.address) return
      setElement(result.element)
      setMiss(!result.found)
    } catch (cause) {
      if (!controller.signal.aborted) setError(message(cause))
    } finally {
      if (inspecting === controller) inspecting = undefined
    }
  }

  function sync() {
    if (!reading) void refresh()
    const selector = element()?.selector
    if (open() && tab() === "elements" && selector && !inspecting) void inspect({ selector }, true)
  }

  createEffect(() => {
    const current = scope()
    batch(() => {
      setSnapshot(undefined)
      setElement(undefined)
      setMiss(false)
      setInspectMode(false)
      setError("")
      setReadError("")
      setEvaluations([])
      setEvaluating(false)
      if (!target()) setOpen(false)
    })
    if (!current) return
    untrack(sync)
    const timer = setInterval(sync, 2000)
    onCleanup(() => {
      clearInterval(timer)
      reading?.abort()
      inspecting?.abort()
      reading = inspecting = undefined
    })
  })

  async function clear() {
    const current = scope()
    const selected = tab()
    if (!current || evaluating() || (selected !== "network" && selected !== "console")) return
    setError("")
    try {
      const result = await clearBrowserDevTools(current.connection, { tabId: current.id, scope: selected })
      if (scope() !== current) return
      if (result.cleared === "console") setEvaluations([])
      await refresh()
    } catch (cause) {
      if (scope() === current) setError(message(cause))
    }
  }

  async function evaluate(expression: string) {
    const current = scope()
    if (!current || !expression || evaluating()) return
    const append = (kind: "input" | "output", text: string, ok: boolean) => {
      setEvaluations((items) => [...items.slice(-99), {
        id: randomUUID(), timestamp: Date.now(), level: ok ? "log" : "error", kind, text,
      }])
    }
    setEvaluating(true)
    append("input", expression, true)
    try {
      await input.evaluate(expression, (text, ok) => {
        if (scope() === current) append("output", text, ok)
      })
    } finally {
      if (scope() === current) {
        setEvaluating(false)
        void refresh()
      }
    }
  }

  function select(value: Tab) {
    setTab(value)
    setInspectMode(false)
    setError("")
    sync()
  }

  function toggle() {
    setInspectMode(false)
    setOpen(!open())
    if (open()) sync()
  }

  return {
    open, toggle, tab, select, scope, snapshot, issues, element, miss, inspectMode, inspect, sync, clear, evaluate,
    evaluations, evaluating, height, bounds, resize: (next: number) => setHeight(bounds.clamp(next)),
    error: () => error() || readError(),
    togglePicker: () => setInspectMode(!inspectMode()),
    send: (text: string) => setError(sendContextToChat(text) ? "" : t("browser_preview.live.chat_unavailable")),
  }
}

function ToolAction(props: {
  id?: string
  label: string
  icon: IconName
  action: () => void
  disabled?: boolean
  ariaDisabled?: boolean
  ariaBusy?: boolean
}) {
  return <Button type="button" variant="ghost" tone="neutral" size="icon" data-ui={props.id} title={props.label}
    aria-label={props.label} onClick={() => { if (!props.ariaDisabled) props.action() }} disabled={props.disabled}
    aria-disabled={props.ariaDisabled || undefined} aria-busy={props.ariaBusy || undefined}>
    <Icon name={props.icon} size="compact" />
  </Button>
}

function Filters<Value extends string>(props: {
  options: readonly Value[]; selected: Value; select: (value: Value) => void; query: string; search: (value: string) => void
  count: number; section: "console" | "network"; send: () => void
}) {
  const sendLabel = () => t(`browser_devtools.send_${props.section}`, { count: props.count.toLocaleString(localeTag()) })
  return <div class="bd-tools">
    <For each={props.options}>{(value) => (
      <button type="button" class="bd-filter" aria-pressed={props.selected === value} onClick={() => props.select(value)}>
        {t(`browser_devtools.filter.${value}`)}
      </button>
    )}</For>
    <input type="search" spellcheck={false} autocomplete="off" placeholder={t("common.search")} aria-label={t("common.search")} value={props.query}
      onInput={(event) => props.search(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (isImeKeyboardEvent(event) || guardModifiedSearchEscape(event)) return
        if (isPlainEscapeKey(event) && props.query) {
          event.preventDefault()
          event.stopPropagation()
          props.search("")
        }
      }} />
    <Show when={props.count > 0}>
      <Button type="button" class="bd-send-group" variant="ghost" size="mini" tone="neutral"
        data-ui={`browser-devtools-send-${props.section}-errors`} onClick={() => props.send()} title={sendLabel()} aria-label={sendLabel()}>
        <Icon name="side-chat" size="compact" />{props.count.toLocaleString(localeTag())}
      </Button>
    </Show>
  </div>
}

function ConsolePanel({ tools }: { tools: Tools }) {
  const [filter, setFilter] = createSignal<ConsoleFilter>("all")
  const [query, setQuery] = createSignal("")
  const [expression, setExpression] = createSignal("")
  const history = createMemo(() => tools.evaluations().filter((entry) => entry.kind === "input").map((entry) => entry.text))
  const items = createMemo(() => filterConsoleItems(tools.snapshot(), filter(), query(), tools.evaluations()))
  const errors = createMemo(() => filterConsoleItems(tools.snapshot(), "error", "", tools.evaluations()))
  const send = (entries: ConsoleItem[]) => tools.send(formatBrowserConsoleForChat({ url: tools.scope()!.address, entries }))
  let index = 0
  let draft = ""
  let feed!: HTMLDivElement
  let follow = true
  createEffect(() => {
    items()
    if (follow) queueMicrotask(() => { if (feed?.isConnected) feed.scrollTop = feed.scrollHeight })
  })
  return <>
    <Filters options={["all", "error", "warning", "log"] as const} selected={filter()} select={setFilter}
      query={query()} search={setQuery} section="console" count={errors().length} send={() => send(errors())} />
    <div class="bd-list" ref={feed} onScroll={() => { follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 10 }}>
      <Index each={items()} fallback={<div class="bd-empty">{t("browser_devtools.empty_console")}</div>}>{(item) => (
        <div class="bd-line" data-level={item().level}>
          <span class="bd-level">{item().kind === "input" ? ">" : item().kind === "output" ? "<" :
            t(`browser_devtools.level.${item().kind ?? item().level}`)}</span>
          <div class="bd-message">{item().text}
            <Show when={item().stack}><details><summary>{t("browser_devtools.stack")}</summary>{item().stack}</details></Show>
            <Show when={item().url}><div class="bd-url" title={item().url}>
              {[item().url, item().lineNumber, item().columnNumber].filter((value) => value !== undefined).join(":")}
            </div></Show>
          </div>
          <ToolAction icon="side-chat" label={t("browser_preview.live.send")} action={() => send([item()])} />
        </div>
      )}</Index>
    </div>
    <form
      class="bd-tools bd-repl"
      data-ui="browser-devtools-repl-form"
      onKeyDown={(event) => {
        guardNativeFormEnter(event)
      }}
      onSubmit={(event) => {
      event.preventDefault()
      const value = expression().trim()
      if (!value || tools.evaluating()) return
      index = 0
      follow = true
      setExpression("")
      setFilter("all")
      setQuery("")
      void tools.evaluate(value)
    }}>
      <span aria-hidden="true">{tools.evaluating() ? "…" : ">"}</span>
      <input data-ui="browser-devtools-repl-input" autocomplete="off" spellcheck={false} autocapitalize="off" maxlength={16000}
        value={expression()} placeholder={t("browser_devtools.repl")} aria-label={t("browser_devtools.repl")}
        onInput={(event) => { index = 0; setExpression(event.currentTarget.value) }} onKeyDown={(event) => {
          if (
            isImeKeyboardEvent(event) ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            (event.key !== "ArrowUp" && event.key !== "ArrowDown")
          ) return
          event.preventDefault()
          if (!index) draft = expression()
          index = Math.min(history().length, Math.max(0, index + (event.key === "ArrowUp" ? 1 : -1)))
          setExpression(index ? history()[history().length - index] : draft)
        }} />
      <Button type="submit" variant="ghost" tone="neutral" size="mini" disabled={!expression().trim()} aria-disabled={tools.evaluating() || undefined} aria-busy={tools.evaluating() || undefined}>
        {t("browser_devtools.run")}
      </Button>
    </form>
  </>
}

function NetworkPanel({ tools }: { tools: Tools }) {
  const [filter, setFilter] = createSignal<NetworkFilter>("all")
  const [query, setQuery] = createSignal("")
  const entries = () => tools.snapshot()?.network ?? []
  const send = (requests: BrowserDevToolsSnapshot["network"]) => tools.send(formatBrowserNetworkForChat({
    url: tools.scope()!.address, entries: requests,
  }))
  return <>
    <Filters options={["all", "error", "fetch"] as const} selected={filter()} select={setFilter} section="network"
      query={query()} search={setQuery} count={tools.issues().networkErrors} send={() => send(entries().filter(isFailedRequest))} />
    <div class="bd-list">
      <Index each={filterNetworkEntries(entries(), filter(), query())}
        fallback={<div class="bd-empty">{t("browser_devtools.empty_network")}</div>}>{(entry) => (
        <div class="bd-line bd-request" data-level={isFailedRequest(entry()) ? "error" : "log"}>
          <span class="bd-level" title={entry().failureReason ?? entry().statusText}>
            {entry().status ?? (entry().failureReason ? t("browser_devtools.failed") : "…")}
          </span>
          <div class="bd-message">
            <div class="bd-url" title={entry().url}><strong>{entry().method}</strong> {entry().url.replace(/^https?:\/\//, "")}</div>
            <div class="bd-meta">{entry().resourceType} · {formatDevToolsDuration(entry().durationMs, localeTag())} · {formatDevToolsBytes(entry().sizeBytes, localeTag())}</div>
            <Show when={entry().failureReason}>{entry().failureReason}</Show>
          </div>
          <ToolAction icon="side-chat" label={t("browser_preview.live.send")} action={() => send([entry()])} />
        </div>
      )}</Index>
    </div>
  </>
}

function ElementPanel({ tools }: { tools: Tools }) {
  const [selector, setSelector] = createSignal("")
  const [comment, setComment] = createSignal("")
  const selected = createMemo(() => tools.element()?.selector)
  createEffect(() => {
    const value = selected()
    if (value) setSelector(value)
    setComment("")
  })
  const copy = createClipboardCopy({ text: () => selected() ?? "", label: () => t("browser_devtools.copy_selector"), diagnosticID: "browser-selector" })
  const dimension = (value: number) => value.toLocaleString(localeTag(), { maximumFractionDigits: 1 })
  return <>
    <form
      class="bd-tools"
      onKeyDown={(event) => {
        guardNativeFormEnter(event)
      }}
      onSubmit={(event) => {
      event.preventDefault()
      if (selector().trim()) void tools.inspect({ selector: selector().trim() })
    }}>
      <Button type="button" variant="ghost" size="mini" tone="neutral" aria-pressed={tools.inspectMode()}
        data-ui="browser-devtools-pick-element" onClick={tools.togglePicker}>
        <Icon name="inspect" size="compact" />{t("browser_devtools.pick")}
      </Button>
      <input data-ui="browser-devtools-selector-input" value={selector()} aria-label={t("browser_devtools.selector")}
        placeholder={t("browser_devtools.selector")} spellcheck={false} autocomplete="off" autocapitalize="off" onInput={(event) => setSelector(event.currentTarget.value)} />
      <ToolAction icon={copy.copied() ? "check" : "copy"} label={copy.label()} action={copy.copy} disabled={!selected()} ariaDisabled={copy.pending()} ariaBusy={copy.pending()} />
    </form>
    <Show when={copy.failure()}>
      {(failure) => <Feedback tone="error" details={failure().details}>{failure().message}</Feedback>}
    </Show>
    <div class="bd-list bd-details">
      <Show when={tools.element()} fallback={<div class="bd-empty">{t(tools.miss() ? "browser_devtools.missing" : "browser_devtools.pick_hint")}</div>}>
        {(element) => <>
          <div class="bd-identity"><code>{element().selector}</code>
            <span>{dimension(element().rect.width)} × {dimension(element().rect.height)}</span>
          </div>
          <div class="bd-meta">{[`<${element().tag}>`, element().role, element().accessibleName].filter(Boolean).join(" · ")}</div>
          <Show when={element().textPreview}><p>{element().textPreview}</p></Show>
          <Show when={Object.keys(element().attributes).length}>
            <h4>{t("browser_devtools.attributes")}</h4>
            <For each={Object.keys(element().attributes)}>{(name) => <div><code>{name}</code> = {element().attributes[name]}</div>}</For>
          </Show>
          <h4>{t("browser_devtools.styles")}</h4>
          <div class="bd-grid">
            <Index each={Object.entries(element().computedStyles)}>{(pair) => (
              <div><span class="bd-meta">{pair()[0]}</span> <code>{pair()[1]}</code></div>
            )}</Index>
          </div>
        </>}
      </Show>
    </div>
    <Show when={tools.element()}>{(element) => (
      <div class="bd-tools bd-comment">
        <input data-ui="browser-devtools-element-comment" aria-label={t("browser_devtools.comment")} placeholder={t("browser_devtools.comment")}
          value={comment()} onInput={(event) => setComment(event.currentTarget.value)} />
        <Button type="button" variant="solid" tone="neutral" size="sm" data-ui="browser-devtools-send-element"
          onClick={() => tools.send(formatBrowserElementForChat({ url: tools.scope()!.address, element: element(), comment: comment() }))}>
          <Icon name="side-chat" size="compact" />{t("browser_preview.live.send")}
        </Button>
      </div>
    )}</Show>
  </>
}

function PerformancePanel({ tools }: { tools: Tools }) {
  return <Show when={tools.snapshot()} fallback={<div class="bd-empty">{t("common.loading")}</div>}>{(data) => {
    const metrics = () => [
      [t("browser_devtools.ttfb"), formatDevToolsDuration(data().perf.ttfbMs, localeTag())],
      [t("browser_devtools.dom"), formatDevToolsDuration(data().perf.domContentLoadedMs, localeTag())],
      [t("browser_devtools.load"), formatDevToolsDuration(data().perf.loadMs, localeTag())],
      [t("browser_devtools.resources"), data().perf.resourceCount.toLocaleString(localeTag())],
      [t("browser_devtools.transfer"), formatDevToolsBytes(data().perf.transferBytes, localeTag())],
      [t("browser_devtools.heap"), formatDevToolsBytes(data().perf.jsHeapUsedBytes, localeTag())],
    ]
    return <div class="bd-list bd-details">
      <div class="bd-grid bd-metrics">
        <Index each={metrics()}>{(pair) => <div><span>{pair()[0]}</span><strong>{pair()[1]}</strong></div>}</Index>
      </div>
      <Button type="button" variant="outline" tone="neutral" size="sm" data-ui="browser-devtools-send-perf"
        onClick={() => tools.send(formatBrowserPerfForChat({ url: data().url, title: data().title, perf: data().perf }))}>
        <Icon name="side-chat" size="compact" />{t("browser_preview.live.send")}
      </Button>
    </div>
  }}</Show>
}

export function BrowserDevToolsDrawer({ tools }: { tools: Tools }) {
  let start = 0
  let drawerEl: HTMLElement | undefined
  const [availableMax, setAvailableMax] = createSignal(tools.bounds.max)
  createEffect(() => {
    const el = drawerEl
    const panel = el?.closest<HTMLElement>(".browser-preview-panel")
    if (!el || !panel) return
    const measure = () => {
      const panelHeight = panel.clientHeight
      if (!Number.isFinite(panelHeight) || panelHeight <= 0) return
      const commandHeight = panel.querySelector<HTMLElement>(".browser-preview-command-surface")?.getBoundingClientRect().height ?? 0
      const viewportBarHeight = panel.querySelector<HTMLElement>('[data-ui="browser-preview-viewport-bar"]')?.getBoundingClientRect().height ?? 0
      const stageFloor = Math.round(104 * currentUIScale())
      const budget = Math.floor(panelHeight - commandHeight - viewportBarHeight - stageFloor)
      const clampedMax = Math.max(Math.min(tools.bounds.min, Math.max(96, budget)), Math.min(tools.bounds.max, budget))
      setAvailableMax(clampedMax)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    const commandBar = panel.querySelector<HTMLElement>(".browser-preview-command-surface")
    if (commandBar) observer.observe(commandBar)
    const viewportBar = panel.querySelector<HTMLElement>('[data-ui="browser-preview-viewport-bar"]')
    if (viewportBar) observer.observe(viewportBar)
    const mutation = new MutationObserver(measure)
    mutation.observe(panel, { childList: true })
    onCleanup(() => {
      observer.disconnect()
      mutation.disconnect()
    })
  })
  const effectiveMin = () => Math.min(tools.bounds.min, availableMax())
  const effectiveMax = () => Math.max(effectiveMin(), availableMax())
  const effectiveHeight = () => Math.min(Math.max(tools.height(), effectiveMin()), effectiveMax())
  const closeDrawer = () => {
    const ownerDoc = drawerEl?.ownerDocument ?? document
    const focusedInside = Boolean(drawerEl && ownerDoc.activeElement && drawerEl.contains(ownerDoc.activeElement))
    const hostPanel = drawerEl?.closest<HTMLElement>(".browser-preview-panel, .right-dock") ?? null
    tools.toggle()
    if (!focusedInside) return
    queueMicrotask(() => {
      const active = ownerDoc.activeElement
      if (active && active !== ownerDoc.body && active.isConnected) return
      const opener =
        hostPanel?.querySelector<HTMLButtonElement>('[data-ui="browser-preview-devtools-toggle"]:not(:disabled)') ??
        ownerDoc.querySelector<HTMLButtonElement>('[data-ui="browser-preview-devtools-toggle"]:not(:disabled)')
      if (opener?.isConnected && opener.getClientRects().length > 0) {
        opener.focus({ preventScroll: true })
      }
    })
  }
  return <section ref={drawerEl} class="browser-devtools" data-ui="browser-devtools-drawer" aria-label={t("browser_devtools.title")}
    style={{ height: `${effectiveHeight()}px` }}
    onKeyDown={(event) => {
      if (event.defaultPrevented || isImeKeyboardEvent(event)) return
      if (isPlainEscapeKey(event)) {
        event.preventDefault()
        event.stopPropagation()
        closeDrawer()
      }
    }}>
    <div class="bd-handle" role="separator" tabIndex={0} aria-label={t("browser_devtools.resize")} aria-orientation="horizontal"
      aria-valuemin={effectiveMin()} aria-valuemax={effectiveMax()} aria-valuenow={effectiveHeight()}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        start = effectiveHeight() + event.clientY
        event.currentTarget.setPointerCapture(event.pointerId)
      }} onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          tools.resize(Math.min(effectiveMax(), start - event.clientY))
        }
      }} onKeyDown={(event) => {
        if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
        event.preventDefault()
        tools.resize(Math.min(effectiveMax(), effectiveHeight() + (event.key === "ArrowUp" ? 16 : -16)))
      }} />
    <div class="bd-header">
      <div class="bd-tabs">
        <For each={tabs}>{(name) => (
          <button type="button" data-ui={`browser-devtools-tab-${name}`} aria-pressed={tools.tab() === name} onClick={() => tools.select(name)}>
            {t(`browser_devtools.${name}`)}
          </button>
        )}</For>
      </div>
      <ToolAction id="browser-devtools-refresh" label={t("common.refresh")} icon="refresh" action={tools.sync} />
      <ToolAction id="browser-devtools-clear" label={t("common.clear")} icon="delete" action={tools.clear}
        disabled={tools.tab() !== "console" && tools.tab() !== "network"} ariaDisabled={tools.evaluating()} ariaBusy={tools.evaluating()} />
      <ToolAction id="browser-devtools-close" label={t("common.close")} icon="close" action={closeDrawer} />
    </div>
    <Show when={tools.error()}>{(error) => <div class="bd-error" role="alert">{t("browser_preview.live.failure", { error: error() })}</div>}</Show>
    <Show when={tools.scope()} keyed>{(_current) => (
      <Switch>
        <Match when={tools.tab() === "console"}><ConsolePanel tools={tools} /></Match>
        <Match when={tools.tab() === "network"}><NetworkPanel tools={tools} /></Match>
        <Match when={tools.tab() === "elements"}><ElementPanel tools={tools} /></Match>
        <Match when={tools.tab() === "performance"}><PerformancePanel tools={tools} /></Match>
      </Switch>
    )}</Show>
  </section>
}
