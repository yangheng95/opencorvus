import { createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { Virtualizer, type CustomContainerComponentProps, type CustomItemComponentProps } from "virtua/solid"
import { cardTreeStore } from "../store/card-tree"
import { settingsStore } from "../store/settings"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import {
  buildScreenshotBrowserRows,
  groupScreenshotBrowserItems,
  isScreenshotBrowserThumbnailUrl,
  type ScreenshotBrowserItem,
  type ScreenshotBrowserRow,
} from "../utils/screenshot-browser"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import {
  captureApiAuthority,
  fetchResourceAsObjectUrl,
  isApiAuthorityCurrent,
  peekResourceObjectUrl,
} from "../services/api"
import { fullStampWithRelative, compactDetailStamp, shortStamp } from "../utils/time"
import { useNowTick } from "../services/clock"
import { t } from "../utils/i18n"
import { roleLabel } from "../utils/message"
import { filterScreenshotItems } from "../utils/deliveries-filter"
import { formatScreenshotContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { Avatar } from "./Avatar"
import { PreviewableImage } from "./ImagePreview"

const SCREENSHOT_BROWSER_ROW_BUFFER_PIXELS = 0
const SCREENSHOT_BROWSER_CARD_WIDTH = 208
const SCREENSHOT_BROWSER_COMPACT_CARD_WIDTH = 152
const SCREENSHOT_BROWSER_ESTIMATED_ROW_HEIGHT = 196
const SCREENSHOT_BROWSER_COMPACT_ROW_HEIGHT = 154
const SCREENSHOT_BROWSER_GRID_GAP = 12
const SCREENSHOT_BROWSER_LAZY_ROOT_MARGIN = "96px"
const SCREENSHOT_BROWSER_THUMBNAIL_LOADS_PER_FRAME = 1

interface ScreenshotThumbnailLoadJob {
  readonly load: () => void
}

const pendingThumbnailLoads: ScreenshotThumbnailLoadJob[] = []
let thumbnailLoadFrame = 0

function scheduleThumbnailLoadPump(): void {
  if (thumbnailLoadFrame) return
  thumbnailLoadFrame = requestAnimationFrame(() => {
    thumbnailLoadFrame = 0
    const batch = pendingThumbnailLoads.splice(0, SCREENSHOT_BROWSER_THUMBNAIL_LOADS_PER_FRAME)
    for (const job of batch) job.load()
    if (pendingThumbnailLoads.length > 0) scheduleThumbnailLoadPump()
  })
}

function enqueueScreenshotThumbnailLoad(load: () => void): () => void {
  const job: ScreenshotThumbnailLoadJob = { load }
  pendingThumbnailLoads.push(job)
  scheduleThumbnailLoadPump()
  return () => {
    const index = pendingThumbnailLoads.indexOf(job)
    if (index >= 0) pendingThumbnailLoads.splice(index, 1)
    if (pendingThumbnailLoads.length === 0 && thumbnailLoadFrame) {
      cancelAnimationFrame(thumbnailLoadFrame)
      thumbnailLoadFrame = 0
    }
  }
}

function ScreenshotVirtualWindow(props: CustomContainerComponentProps) {
  const setRef = (node: HTMLDivElement) => {
    if (typeof props.ref === "function") props.ref(node)
  }
  return (
    <div ref={setRef} class="screenshot-browser-virtual-window" style={props.style}>
      {props.children}
    </div>
  )
}

function ScreenshotVirtualItem(props: CustomItemComponentProps) {
  const setRef = (node: HTMLDivElement) => {
    if (typeof props.ref === "function") props.ref(node)
  }
  return (
    <div ref={setRef} class="screenshot-browser-virtual-item" style={props.style}>
      {props.children}
    </div>
  )
}

function ScreenshotThumbnail(props: { item: ScreenshotBrowserItem }) {
  let thumbnailHost: HTMLDivElement | undefined
  let cancelQueuedLoad: (() => void) | undefined
  let thumbnailLoadController: AbortController | undefined
  const [loadAllowed, setLoadAllowed] = createSignal(false)
  const sourceError = createMemo(() =>
    loadAllowed() &&
    (!isStoredAttachmentUrl(props.item.src) || !isScreenshotBrowserThumbnailUrl(props.item.thumbnailSrc))
      ? t("screenshots.thumbnail_invalid_source")
      : "",
  )
  let disposed = false
  onCleanup(() => {
    disposed = true
  })
  const thumbnailSource = createMemo(
    () => (loadAllowed() && !sourceError() ? { url: props.item.thumbnailSrc, authority: captureApiAuthority() } : null),
    undefined,
    {
      equals: (prev, next) =>
        prev?.url === next?.url && prev?.authority.revision === next?.authority.revision,
    },
  )
  const [objectUrl] = createResource(thumbnailSource, async (source) => {
    thumbnailLoadController?.abort(new DOMException("Screenshot thumbnail source changed", "AbortError"))
    thumbnailLoadController = undefined
    const cached = peekResourceObjectUrl(source.url)
    if (cached) return { source, url: cached }
    const controller = new AbortController()
    thumbnailLoadController = controller
    try {
      const url = await fetchResourceAsObjectUrl(source.url, { signal: controller.signal, authority: source.authority })
      return { source, url }
    } finally {
      if (thumbnailLoadController === controller) thumbnailLoadController = undefined
    }
  })
  const src = () => {
    const currentSource = thumbnailSource()
    if (!currentSource || objectUrl.loading || objectUrl.error) return null
    const resolved = objectUrl()
    return resolved && resolved.source === currentSource && isApiAuthorityCurrent(resolved.source.authority)
      ? resolved.url
      : null
  }
  const thumbnailError = () => sourceError() || (!objectUrl.loading && objectUrl.error ? t("screenshots.thumbnail_load_failed") : "")

  onMount(() => {
    if (!thumbnailHost) throw new Error("Screenshot thumbnail host was not mounted")
    if (typeof IntersectionObserver === "undefined") {
      throw new Error("Screenshot thumbnail lazy loading requires IntersectionObserver")
    }
    const root = thumbnailHost.closest<HTMLElement>('.screenshot-browser-groups[data-virtualized="true"]')
    if (!root) throw new Error("Screenshot thumbnail must mount inside the virtual screenshot browser list")
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        cancelQueuedLoad = enqueueScreenshotThumbnailLoad(() => {
          if (!disposed) setLoadAllowed(true)
        })
        observer.disconnect()
      },
      { root, rootMargin: SCREENSHOT_BROWSER_LAZY_ROOT_MARGIN },
    )
    observer.observe(thumbnailHost)
    onCleanup(() => {
      cancelQueuedLoad?.()
      thumbnailLoadController?.abort(new DOMException("Screenshot thumbnail unmounted", "AbortError"))
      thumbnailLoadController = undefined
      observer.disconnect()
    })
  })

  return (
    <div ref={thumbnailHost} class="screenshot-browser__thumb-slot">
      <Show
        when={!thumbnailError()}
        fallback={
          <div
            class="screenshot-browser__thumb-trigger screenshot-browser__thumb-error"
            role="img"
            aria-label={thumbnailError()}
            title={thumbnailError()}
          >
            <Icon name="status-failed" size="medium" />
            <span>{thumbnailError()}</span>
          </div>
        }
      >
        <Show
          when={src()}
          fallback={
            <div class="screenshot-browser__thumb-trigger screenshot-browser__thumb-placeholder" aria-hidden="true" />
          }
        >
          {(resolved) => (
            <PreviewableImage
              src={resolved()}
              resourceUrl={props.item.src}
              alt={props.item.alt}
              filename={props.item.filename}
              triggerClass="screenshot-browser__thumb-trigger"
              imageClass="screenshot-browser__thumb-image"
              imageAttributes={{
                decoding: "async",
                fetchpriority: "low",
              }}
            />
          )}
        </Show>
      </Show>
    </div>
  )
}

function ScreenshotBrowserVirtualRow(props: { row: ScreenshotBrowserRow; columns: number }) {
  const now = useNowTick(15_000)
  if (props.row.kind === "group") {
    const row = props.row
    const ownerDisplay = () => (row.role === "user" && row.ownerID === "user" ? roleLabel(row.role) : row.ownerID)
    const ownerLabel = () => (row.label ? `${ownerDisplay()} · ${row.label}` : ownerDisplay())
    const ownerTitle = () =>
      row.label ? `${row.ownerID} · ${row.label} · ${roleLabel(row.role)}` : `${row.ownerID} · ${roleLabel(row.role)}`
    const labelTitle = () => (row.time > 0 ? `${ownerTitle()} · ${fullStampWithRelative(row.time, now())}` : ownerTitle())
    return (
      <section
        class="screenshot-browser-group"
        data-agent-id={row.ownerID}
        data-agent-role={row.role}
        data-owner-key={row.groupKey}
      >
        <header class="screenshot-browser-group__header oc-section-heading">
          <Avatar role={row.role} />
          <div class="screenshot-browser-group__identity" title={labelTitle()}>
            <strong>{ownerLabel()}</strong>
            <Show when={row.time > 0}>
              <time datetime={new Date(row.time).toISOString()}>{compactDetailStamp(row.time)}</time>
            </Show>
          </div>
          <small aria-label={t("screenshots.group_count", { count: props.row.count })}>
            {t("screenshots.group_count", { count: props.row.count })}
          </small>
        </header>
      </section>
    )
  }
  return (
    <div
      class="screenshot-browser-row-grid"
      data-agent-id={props.row.ownerID}
      data-agent-role={props.row.role}
      data-owner-key={props.row.groupKey}
      style={`--screenshot-browser-columns: ${props.columns}`}
    >
      <For each={props.row.items}>
        {(item) => (
          <article class="screenshot-browser-card" data-source={item.source}>
            <ScreenshotThumbnail item={item} />
            <div class="screenshot-browser-card__body">
              <div class="screenshot-browser-card__meta">
                <strong title={item.title}>{item.title}</strong>
                <Show when={item.time > 0}>
                  <time datetime={new Date(item.time).toISOString()} title={fullStampWithRelative(item.time, now())}>
                    {shortStamp(item.time)}
                  </time>
                </Show>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="screenshot-browser-card__quote"
                data-ui="screenshot-quote-chat"
                title={t("explorer.reference_in_chat")}
                aria-label={`${t("explorer.reference_in_chat")}: ${item.title}`}
                onClick={() => {
                  const formatted = formatScreenshotContextForChat({
                    title: item.title,
                    ownerLabel: item.ownerID,
                    sourceLabel: item.source,
                  })
                  if (formatted) sendContextToChat(formatted)
                }}
              >
                <Icon name="quotation" size="compact" />
              </Button>
            </div>
          </article>
        )}
      </For>
    </div>
  )
}

export function ScreenshotBrowserPanel(props: { active: () => boolean }) {
  const [listEl, setListEl] = createSignal<HTMLDivElement>()
  const [listWidth, setListWidth] = createSignal(0)
  const [rowsReady, setRowsReady] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [density, setDensity] = createSignal<"standard" | "compact">("standard")
  const active = createMemo(() => props.active())
  const uiScale = createMemo(() => settingsStore.zoom)
  const cardWidth = createMemo(
    () => (density() === "compact" ? SCREENSHOT_BROWSER_COMPACT_CARD_WIDTH : SCREENSHOT_BROWSER_CARD_WIDTH) * uiScale(),
  )
  const estimatedRowHeight = createMemo(
    () =>
      (density() === "compact" ? SCREENSHOT_BROWSER_COMPACT_ROW_HEIGHT : SCREENSHOT_BROWSER_ESTIMATED_ROW_HEIGHT) *
      uiScale(),
  )
  const sourceItems = createMemo(() => {
    if (!active()) return []
    return cardTreeStore.screenshotItems
  })
  const filteredItems = createMemo(() => filterScreenshotItems(sourceItems(), query()))
  const groups = createMemo(() => groupScreenshotBrowserItems(filteredItems()))
  const columnCount = createMemo(() => {
    const scale = uiScale()
    const fixedCardWidth = cardWidth()
    const gap = SCREENSHOT_BROWSER_GRID_GAP * scale
    const width = listWidth()
    if (width <= 0) return 1
    return Math.max(1, Math.floor((width + gap) / (fixedCardWidth + gap)))
  })
  const rows = createMemo(() => buildScreenshotBrowserRows(groups(), columnCount()))

  createEffect(() => {
    const shouldRender = active() && sourceItems().length > 0
    setRowsReady(false)
    if (!shouldRender) return
    let cancelled = false
    let frameID = 0
    frameID = window.requestAnimationFrame(() => {
      if (cancelled) return
      frameID = window.requestAnimationFrame(() => {
        frameID = 0
        if (!cancelled) setRowsReady(true)
      })
    })
    onCleanup(() => {
      cancelled = true
      if (frameID) window.cancelAnimationFrame(frameID)
    })
  })

  createEffect(() => {
    const element = listEl()
    if (!element) return
    let pendingWidth = 0
    const commitWidth = () => setListWidth(pendingWidth)
    const measureOnFrame = createAnimationFrameScheduler(commitWidth)
    const observer = new ResizeObserver((entries) => {
      const entry = entries.find((candidate) => candidate.target === element)
      if (!entry) return
      pendingWidth = entry.contentRect.width
      measureOnFrame.schedule()
    })
    observer.observe(element)
    onCleanup(() => {
      measureOnFrame.cancel()
      observer.disconnect()
    })
  })

  return (
    <section class="screenshot-browser-panel" data-active={String(active())} aria-label={t("screenshots.title")}>
      <Show
        when={sourceItems().length > 0}
        fallback={
          <div class="screenshot-browser-empty right-dock-panel-empty">
            <span class="right-dock-panel-empty__icon" aria-hidden="true">
              <Icon name="screenshots" size="medium" />
            </span>
            <strong>{t("screenshots.title")}</strong>
            <p>{t("screenshots.empty")}</p>
          </div>
        }
      >
        <div class="screenshot-browser-toolbar" data-ui="screenshots-toolbar">
          <SearchField
            size="sm"
            clearable
            class="screenshot-browser-search"
            inputDataUI="screenshots-search-input"
            value={query()}
            placeholder={t("screenshots.search_placeholder")}
            clearLabel={t("common.clear")}
            onValueChange={setQuery}
          />
          <SegmentedControl<"standard" | "compact">
            size="sm"
            value={density()}
            ariaLabel={t("screenshots.density.label")}
            class="screenshot-browser-density"
            options={[
              { value: "standard", label: t("screenshots.density.standard") },
              { value: "compact", label: t("screenshots.density.compact") },
            ]}
            itemAttributes={(option) => ({
              "data-ui": "screenshots-density-option",
              "data-density": option.value,
            })}
            onChange={setDensity}
          />
        </div>
        <div
          ref={setListEl}
          class="screenshot-browser-groups"
          data-virtualized="true"
          data-density={density()}
          data-item-count={filteredItems().length}
          data-rendered-count={rowsReady() ? filteredItems().length : 0}
        >
          <Show
            when={filteredItems().length > 0}
            fallback={
              <div class="screenshot-browser-filter-empty">
                <p class="empty-hint">{t("screenshots.no_matches")}</p>
                <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => setQuery("")}>
                  {t("files.clear_filters")}
                </Button>
              </div>
            }
          >
            <Show when={rowsReady() && groups().length > 0}>
              <Virtualizer
                data={rows()}
                itemSize={estimatedRowHeight()}
                bufferSize={SCREENSHOT_BROWSER_ROW_BUFFER_PIXELS}
                as={ScreenshotVirtualWindow}
                item={ScreenshotVirtualItem}
              >
                {(row) => (
                  <ScreenshotBrowserVirtualRow
                    row={row}
                    columns={row.kind === "items" ? Math.max(columnCount(), row.items.length) : columnCount()}
                  />
                )}
              </Virtualizer>
            </Show>
          </Show>
        </div>
      </Show>
    </section>
  )
}
