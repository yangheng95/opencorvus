import { browserDevToolsHeight, currentUIScale } from "../utils/layout-tokens"
import { batch, createEffect, createMemo, createSignal, For, Index, Match, on, onCleanup, Show, Switch, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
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
  navigation?: () => number | undefined
  evaluate: (expression: string, complete: (text: string, ok: boolean) => void) => Promise<void>
}) {
  const [open, setOpen] = createSignal(false)
  const [tab, setTab] = createSignal<Tab>("console")
  const bounds = browserDevToolsHeight()
  const [height, setHeight] = createSignal(bounds.clamp(272))
  const [snapshot, setSnapshot] = createSignal<BrowserDevToolsSnapshot>()
  const [inspectMode, setInspectMode] = createSignal(false)
  const [element, setElement] = createSignal<BrowserInspectedElement>()
  const [elementNavigation, setElementNavigation] = createSignal<number | undefined>()
  const [observedNavigation, setObservedNavigation] = createSignal<number | undefined>()
  const [selector, setSelector] = createSignal("")
  // A lookup can miss or select a sibling without retiring the inspected document.
  const [comments, setComments] = createStore<Record<string, string | undefined>>({})
  const commentKey = (item: BrowserInspectedElement) => JSON.stringify([item.selector, item.tag, item.id])
  const comment = (item: BrowserInspectedElement) => comments[commentKey(item)] ?? ""
  const setComment = (item: BrowserInspectedElement, text: string) => setComments(commentKey(item), text || undefined)
  const [miss, setMiss] = createSignal(false)
  const [error, setError] = createSignal("")
  const [readError, setReadError] = createSignal("")
  const [evaluating, setEvaluating] = createSignal(false)
  const [evaluations, setEvaluations] = createSignal<ConsoleItem[]>([])
  const [expression, setExpression] = createSignal("")
  let historyIndex = 0
  let historyDraft = ""
  const issues = createMemo(() => countDevToolsIssues(snapshot()))
  const target = createMemo(input.target)
  const tabId = createMemo(input.tabId)
  const url = createMemo(input.url)
  const streamNavigation = createMemo(() => input.navigation?.())
  const scope = createMemo(() => {
    const connection = target()
    const id = tabId()
    const address = url()
    if (connection && id && address && input.active()) return { connection, id, address }
  })
  let reading: AbortController | undefined
  let inspecting: AbortController | undefined
  const message = (cause: unknown) => formatErrorSummary(cause)

  function detachDocumentWork() {
    setElement(undefined)
    setElementNavigation(undefined)
    setMiss(false)
    setSelector("")
    setComments(reconcile({}))
    setEvaluations([])
    editExpression("")
  }

  function advanceDocumentNavigation(nextNavigation: number | undefined): boolean {
    if (nextNavigation === undefined) return false
    const previous = observedNavigation()
    if (previous !== undefined && previous !== nextNavigation) {
      batch(() => {
        setObservedNavigation(nextNavigation)
        detachDocumentWork()
      })
      return true
    }
    if (previous === undefined) setObservedNavigation(nextNavigation)
    return false
  }

  function editExpression(value: string) {
    historyIndex = 0
    historyDraft = ""
    setExpression(value)
  }

  function browseHistory(step: 1 | -1) {
    const history = evaluations().filter((entry) => entry.kind === "input")
    if (!historyIndex) historyDraft = expression()
    historyIndex = Math.min(history.length, Math.max(0, historyIndex + step))
    setExpression(historyIndex ? history[history.length - historyIndex].text : historyDraft)
  }

  async function refresh() {
    const current = scope()
    if (!current) return
    reading?.abort()
    const controller = reading = new AbortController()
    try {
      const next = await getBrowserDevTools(current.connection, current.id, controller.signal)
      if (controller.signal.aborted || scope() !== current || next.tabId !== current.id || next.url !== current.address) return
      advanceDocumentNavigation(next.navigation)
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
    const initialSelector = selector()
    if (!recheck) {
      setInspectMode(false)
      setTab("elements")
      setOpen(true)
      setError("")
    }
    try {
      const result = await inspectBrowserElement(current.connection, { ...point, tabId: current.id }, controller.signal)
      if (controller.signal.aborted || scope() !== current || result.tabId !== current.id || result.url !== current.address) return
      const reloaded = advanceDocumentNavigation(result.navigation)
      if (recheck && (reloaded || (result.navigation !== undefined && elementNavigation() !== undefined && result.navigation !== elementNavigation()))) {
        detachDocumentWork()
        return
      }
      const next = result.element
      batch(() => {
        setMiss(!result.found)
        // A temporary polling miss hides the selection but keeps its draft for the next recheck.
        if (recheck && !next) return
        if (next && !recheck && selector() === initialSelector) setSelector(next.selector)
        setElement(next)
        setElementNavigation(next ? (result.navigation ?? observedNavigation()) : undefined)
      })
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

  // Visibility pauses polling. A different browser target or same-URL reload retires unsent work.
  createEffect(on([target, tabId, url], () => {
    setObservedNavigation(untrack(streamNavigation))
    detachDocumentWork()
  }))

  createEffect(on(streamNavigation, (nextNav) => {
    if (nextNav !== undefined) advanceDocumentNavigation(nextNav)
  }))

  createEffect(() => {
    const current = scope()
    batch(() => {
      setSnapshot(undefined)
      setInspectMode(false)
      setError("")
      setReadError("")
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
    if (selected === "console") editExpression("")
    try {
      const result = await clearBrowserDevTools(current.connection, { tabId: current.id, scope: selected })
      if (scope() !== current) return
      if (result.cleared === "console") setEvaluations([])
      await refresh()
    } catch (cause) {
      if (scope() === current) setError(message(cause))
    }
  }

  async function evaluate() {
    const current = scope()
    const value = expression().trim()
    if (!current || !value || evaluating()) return
    const append = (kind: "input" | "output", text: string, ok: boolean) => {
      setEvaluations((items) => [...items.slice(-99), {
        id: randomUUID(), timestamp: Date.now(), level: ok ? "log" : "error", kind, text,
      }])
    }
    setEvaluating(true)
    append("input", value, true)
    editExpression("")
    try {
      await input.evaluate(value, (text, ok) => {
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
    open, toggle, tab, select, scope, snapshot, issues, element: () => miss() ? undefined : element(), elementNavigation, miss, inspectMode, inspect, sync, clear, evaluate,
    expression, editExpression, browseHistory, selector, setSelector, comment, setComment,
    evaluations, evaluating, height, bounds, resize: (next: number) => setHeight(bounds.clamp(next)),
    error: () => error() || readError(),
    togglePicker: () => setInspectMode(!inspectMode()),
    send(text: string) {
      const sent = sendContextToChat(text)
      setError(sent ? "" : t("browser_preview.live.chat_unavailable"))
      return sent
    },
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

function consoleSourceLabel(item: ConsoleItem) {
  if (!item.url) return
  const coordinates = [item.lineNumber, item.columnNumber]
    .filter((value): value is number => value !== undefined && Number.isInteger(value) && value >= 0)
    .map((value) => value + 1)
  return [item.url, ...coordinates].join(":")
}

function ConsolePanel({ tools }: { tools: Tools }) {
  const [filter, setFilter] = createSignal<ConsoleFilter>("all")
  const [query, setQuery] = createSignal("")
  const { expression } = tools
  const items = createMemo(() => filterConsoleItems(tools.snapshot(), filter(), query(), tools.evaluations()))
  const errors = createMemo(() => filterConsoleItems(tools.snapshot(), "error", "", tools.evaluations()))
  const send = (entries: ConsoleItem[]) => tools.send(formatBrowserConsoleForChat({ url: tools.scope()!.address, entries }))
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
            <Show when={consoleSourceLabel(item())}>{(label) => (
              <div class="bd-url" title={label()}>{label()}</div>
            )}</Show>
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
        if (!expression().trim() || tools.evaluating()) return
        follow = true
        setFilter("all")
        setQuery("")
        void tools.evaluate()
      }}>
      <span aria-hidden="true">{tools.evaluating() ? "…" : ">"}</span>
      <input data-ui="browser-devtools-repl-input" autocomplete="off" spellcheck={false} autocapitalize="off" maxlength={16000}
        value={expression()} placeholder={t("browser_devtools.repl")} aria-label={t("browser_devtools.repl")}
        onInput={(event) => tools.editExpression(event.currentTarget.value)} onKeyDown={(event) => {
          if (
            isImeKeyboardEvent(event) ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            (event.key !== "ArrowUp" && event.key !== "ArrowDown")
          ) return
          event.preventDefault()
          tools.browseHistory(event.key === "ArrowUp" ? 1 : -1)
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
  const { selector, setSelector, comment, setComment } = tools
  const selected = createMemo(() => tools.element()?.selector)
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
          value={comment(element())} onInput={(event) => setComment(element(), event.currentTarget.value)} />
        <Button type="button" variant="solid" tone="neutral" size="sm" data-ui="browser-devtools-send-element"
          onClick={() => {
            const selected = element()
            const evidence = formatBrowserElementForChat({ url: tools.scope()!.address, element: selected, comment: comment(selected) })
            if (tools.send(evidence)) setComment(selected, "")
          }}>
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
  const [effectiveMin, setEffectiveMin] = createSignal(tools.bounds.min)
  const [availableMax, setAvailableMax] = createSignal(tools.bounds.max)
  createEffect(() => {
    const el = drawerEl
    const panel = el?.closest<HTMLElement>(".browser-preview-panel")
    const stage = panel?.querySelector<HTMLElement>(".browser-preview-stage")
    if (!el || !panel || !stage) return
    // Responsive fit mode normally hides overflow and allows the canvas to shrink to zero.
    const previousOverflow = panel.style.overflowY
    const previousStageMin = stage.style.minHeight
    panel.style.overflowY = "auto"
    let panelBars: Element[]
    let drawerBars: Element[]
    let lastPanelBarsHeight: number | undefined
    let revealFrame = 0
    const totalHeight = (bars: Element[]) => bars.reduce((sum, bar) => sum + bar.getBoundingClientRect().height, 0)
    const scheduleReveal = () => {
      if (revealFrame) cancelAnimationFrame(revealFrame)
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0
        if (!el.isConnected || !panel.isConnected) return
        const panelRect = panel.getBoundingClientRect()
        const drawerRect = el.getBoundingClientRect()
        if (drawerRect.bottom > panelRect.bottom || drawerRect.top >= panelRect.bottom) {
          const maxScroll = Math.max(0, panel.scrollHeight - panel.clientHeight)
          const desiredTop = Math.max(0, el.offsetTop - Math.max(0, panel.clientHeight - drawerRect.height))
          panel.scrollTop = Math.min(maxScroll, desiredTop)
        }
      })
    }
    const measure = () => {
      const panelHeight = panel.clientHeight
      if (panelHeight <= 0) return
      const scale = currentUIScale()
      const stageFloor = Math.ceil(104 * scale)
      const listRow = 48 * scale
      const barsHeight = totalHeight(panelBars)
      const floor = Math.ceil(totalHeight(drawerBars) + listRow)
      const budget = Math.floor(panelHeight - barsHeight - stageFloor)
      stage.style.minHeight = `${stageFloor}px`
      batch(() => {
        setEffectiveMin(Math.max(tools.bounds.min, floor))
        setAvailableMax(Math.min(tools.bounds.max, budget))
      })
      if (lastPanelBarsHeight !== undefined && barsHeight > lastPanelBarsHeight + 2) {
        scheduleReveal()
      }
      lastPanelBarsHeight = barsHeight
    }
    const observer = new ResizeObserver(measure)
    const observeBars = () => {
      observer.disconnect()
      panelBars = Array.from(panel.children).filter((child) => child !== stage && child !== el)
      drawerBars = Array.from(el.children).filter((child) => !child.classList.contains("bd-list"))
      for (const node of [panel, ...panelBars, ...drawerBars]) observer.observe(node)
      measure()
    }
    // Rebind on toolbar insertion/removal, including the Elements comment row.
    const mutation = new MutationObserver(observeBars)
    mutation.observe(panel, { childList: true })
    mutation.observe(el, { childList: true })
    const selection = createMemo(() => tools.element()?.selector)
    createEffect(on([tools.tab, selection], observeBars))
    scheduleReveal()
    onCleanup(() => {
      if (revealFrame) cancelAnimationFrame(revealFrame)
      observer.disconnect()
      mutation.disconnect()
      panel.style.overflowY = previousOverflow
      stage.style.minHeight = previousStageMin
    })
  })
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
    style={{ height: `${effectiveHeight()}px`, "min-height": `${effectiveMin()}px` }}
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
