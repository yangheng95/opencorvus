import type { ManagedTab } from "./worker-entry.model"
import {
  type BrowserObserveParams,
  BrowserUseError,
  type BrowserTextObservation,
  BrowserObserveParamsSchema,
  type BrowserSelectorProbe,
} from "./protocol"
import type { Locator, Page } from "playwright-core"
import { filterInteractiveAriaSnapshot } from "./security"
import { createHash, randomUUID } from "node:crypto"
import { computeAccessibilityDiff } from "../util/accessibility-diff"
import { safeOrigin, assertCaptureStillCurrent, invalidateSnapshot, extractAriaRefs } from "./worker-entry.snap"
import { readBrowserObservation } from "./execution"
import { diagnostics } from "./worker-entry.telemetry"
import { performanceMetrics } from "./devtools"
import { probeWebMcpTools } from "./worker-entry.webtools"
import { runPageOperation, requireSession, requireTab } from "./worker-entry.tabs"

let snapshotCounter = 0

function observationLocator(tab: ManagedTab, params: BrowserObserveParams): Locator | undefined {
  const root = params.frame ? tab.page.frameLocator(params.frame) : tab.page
  const selector = params.scope_ref ? `aria-ref=${params.scope_ref}` : params.selector
  if (selector) return root.locator(selector)
  if (params.mode === "text") return root.locator("body")
  if (params.frame) return root.locator(":root")
  return undefined
}

async function captureAriaSnapshot(
  tab: ManagedTab,
  signal: AbortSignal,
  options: {
    depth?: number
    boxes?: boolean
    target?: Locator
    frameUrl?: string
    interactiveOnly?: boolean
    diff?: boolean
    forceFull?: boolean
    screenshot?: boolean
  } = {},
): Promise<{
  snapshotId: string
  topLevelUrl: string
  url: string
  title: string
  origin: string
  snapshotKind: "full" | "diff"
  aria: string
  addedLines: number
  removedLines: number
  totalLines: number
  screenshot?: Awaited<ReturnType<typeof captureViewportScreenshot>>
}> {
  const { page, navigation } = tab
  const snapOpts = {
    mode: "ai" as const,
    signal,
    ...(typeof options.depth === "number" ? { depth: options.depth } : {}),
    ...(options.boxes ? { boxes: true } : {}),
  }

  const {
    data: rawAria,
    url,
    title,
    screenshot,
  } = await captureObservation(
    tab,
    navigation,
    signal,
    Boolean(options.screenshot),
    (): Promise<string> => (options.target ?? page).ariaSnapshot(snapOpts),
  )
  const resolvedUrl = options.frameUrl ?? url
  const filtered = options.interactiveOnly ? filterInteractiveAriaSnapshot(rawAria) : rawAria

  const snapshotId = `snap_${++snapshotCounter}_${createHash("sha256").update(resolvedUrl).update("\0").update(rawAria).digest("hex").slice(0, 8)}`
  tab.latestSnapshotId = snapshotId
  tab.snapshotRefs = extractAriaRefs(rawAria)

  const previous = tab.previousView
  const view = options.target
    ? undefined
    : {
        url: resolvedUrl,
        tree: filtered,
        interactiveOnly: Boolean(options.interactiveOnly),
        boxes: Boolean(options.boxes),
        depth: options.depth,
      }
  const comparable =
    view &&
    previous &&
    previous.url === view.url &&
    previous.interactiveOnly === view.interactiveOnly &&
    previous.boxes === view.boxes &&
    previous.depth === view.depth
  const diffResult = computeAccessibilityDiff(comparable ? previous.tree : undefined, filtered, {
    forceFull: Boolean(options.forceFull || !options.diff),
  })
  tab.previousView = view

  return {
    snapshotId,
    topLevelUrl: url,
    url: resolvedUrl,
    title,
    origin: safeOrigin(resolvedUrl),
    snapshotKind: diffResult.kind,
    aria: diffResult.content,
    addedLines: diffResult.addedLines,
    removedLines: diffResult.removedLines,
    totalLines: diffResult.totalLines,
    screenshot,
  }
}

async function captureObservation<T>(
  tab: ManagedTab,
  navigation: number,
  signal: AbortSignal,
  requested: boolean,
  read: () => Promise<T>,
) {
  const observation = await readBrowserObservation({
    capture: () => captureViewportScreenshot(tab, navigation, signal, requested),
    title: () => tab.page.title().catch(() => ""),
    read,
    checkCurrent: () => {
      signal.throwIfAborted()
      assertCaptureStillCurrent(tab, navigation)
    },
  })
  tab.heading = { navigation, title: observation.title }
  return { ...observation, url: String(tab.page.url()) }
}

async function captureViewportScreenshot(
  tab: ManagedTab,
  navigation: number,
  signal: AbortSignal,
  requested: boolean,
  fullPage = false,
): Promise<
  | {
      captureId: string
      navigation: number
      durationMs: number
      dataBase64: string
      mimeType: "image/png"
      url: string
    }
  | undefined
> {
  signal.throwIfAborted()
  assertCaptureStillCurrent(tab, navigation)
  if (!requested) return
  const started = performance.now()
  const buffer: Buffer = await tab.page.screenshot({
    type: "png",
    fullPage,
    animations: "disabled",
    scale: "css",
    signal,
  })
  signal.throwIfAborted()
  assertCaptureStillCurrent(tab, navigation)
  // The host validates and measures these bytes once when it stores the attachment.
  return {
    captureId: randomUUID(),
    navigation,
    durationMs: Math.round(performance.now() - started),
    dataBase64: buffer.toString("base64"),
    mimeType: "image/png",
    url: String(tab.page.url?.() ?? "about:blank"),
  }
}

async function readPageData(tab: ManagedTab, params: BrowserObserveParams, first?: Locator) {
  if (params.mode === "diagnostics") {
    return { diagnostics: diagnostics(tab), dialogs: tab.dialogs, downloads: tab.downloads }
  }
  if (params.mode === "perf") {
    const metrics = await (tab.page as Page).evaluate(performanceMetrics)
    return {
      perf: {
        ttfb_ms: metrics.ttfbMs,
        dom_content_loaded_ms: metrics.domContentLoadedMs,
        load_ms: metrics.loadMs,
        resource_count: metrics.resourceCount,
      },
    }
  }
  if (params.mode === "webmcp") {
    const probed = await probeWebMcpTools(tab.page)
    return { webmcp_available: probed.webmcpAvailable, tools: probed.tools }
  }
  if (params.mode !== "text" || !first) throw new BrowserUseError("BROWSER_WORKER_ERROR", "Expected a text target.")
  // Resolve once in the selector's own world. evaluateAll forces the page
  // world, which cannot see refs issued by Playwright's accessibility tree.
  // A current observation must not wait for a future match under the tab lock.
  const [target] = await first.elementHandles()
  if (!target) return { text_status: "target_missing" }
  try {
    return await target.evaluate((element: Element, attribute?: string): BrowserTextObservation => {
      if (!element.isConnected) return { text_status: "target_missing" }
      const text = attribute ? element.getAttribute(attribute) : (element as HTMLElement).innerText
      if (text === null) return { text_status: "attribute_missing" }
      if (typeof text !== "string") throw new Error("The selected element does not support innerText.")
      return { text_status: "read", text: text.slice(0, 64_000), truncated: text.length > 64_000 }
    }, params.attribute)
  } finally {
    await target.dispose()
  }
}

async function handleObserve(
  ownerKey: string,
  rawParams: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const params = BrowserObserveParamsSchema.parse(rawParams)
  const session = requireSession(ownerKey, params.session_id)
  if (!params.tab_id) await session.tabs.settled(signal)
  const tab = requireTab(session, params.tab_id)

  return runPageOperation(session, tab, signal, false, async () => {
    signal.throwIfAborted()
    const navigation = tab.navigation
    const candidates =
      params.mode === "snapshot" || params.mode === "text" ? observationLocator(tab, params) : undefined
    const target = candidates?.first()
    // Report the selector before narrowing to its first match. Visibility is
    // an immediate layout probe, independent of the subsequent tree or text.
    const count = candidates && (params.selector || params.mode === "snapshot") ? await candidates.count() : undefined
    let probe: BrowserSelectorProbe | undefined
    if (params.selector && target && count !== undefined) {
      probe = count === 0 ? { matches: 0 } : { matches: count, first_visible: await target.isVisible() }
    }
    signal.throwIfAborted()
    assertCaptureStillCurrent(tab, navigation)
    let frameUrl: string | undefined
    if (params.frame && target && count !== 0) {
      const handle = await target.elementHandle({ timeout: 2_000 }).catch(() => null)
      try {
        const ownerFrame = await handle?.ownerFrame()
        const candidate = ownerFrame?.url()
        if (candidate) frameUrl = candidate
      } finally {
        await handle?.dispose().catch(() => {})
      }
      signal.throwIfAborted()
      assertCaptureStillCurrent(tab, navigation)
    }
    const identity = () => ({
      session_id: session.sessionId,
      tab_id: tab.tabId,
      active: tab.tabId === session.tabs.activeId,
      selection_revision: session.tabs.revision,
      ...(probe ? { selector_probe: probe } : {}),
    })
    // A missing scoped target still has a real viewport. It cannot issue an
    // actionable snapshot or leave an earlier snapshot current for this tab.
    if (params.mode !== "snapshot" || count === 0) {
      if (params.mode === "snapshot") invalidateSnapshot(tab)
      const { data, url, title, screenshot } = await captureObservation(
        tab,
        navigation,
        signal,
        params.screenshot,
        async () =>
          params.mode === "snapshot"
            ? { snapshot_status: "target_missing" }
            : count === 0
              ? { text_status: "target_missing" }
              : readPageData(tab, params, target),
      )
      const resolvedUrl = frameUrl ?? url
      return {
        ...identity(),
        top_level_url: url,
        url: resolvedUrl,
        title,
        origin: safeOrigin(resolvedUrl),
        ...data,
        ...(screenshot ? { screenshot } : {}),
      }
    }

    const snap = await captureAriaSnapshot(tab, signal, {
      depth: params.depth,
      boxes: params.boxes,
      target,
      frameUrl,
      interactiveOnly: params.interactive_only,
      diff: params.diff,
      screenshot: params.screenshot,
    })
    const screenshot = snap.screenshot
    const issues = diagnostics(tab)
    return {
      ...identity(),
      snapshot_status: "captured",
      snapshot_id: snap.snapshotId,
      snapshot_kind: snap.snapshotKind,
      top_level_url: snap.topLevelUrl,
      url: snap.url,
      title: snap.title,
      origin: snap.origin,
      aria: snap.aria,
      stats: {
        added_lines: snap.addedLines,
        removed_lines: snap.removedLines,
        total_lines: snap.totalLines,
      },
      diagnostics_summary: {
        console_errors: issues.consoleErrors.length,
        page_errors: issues.pageErrors.length,
        failed_requests: issues.failedRequests.length,
        http_errors: issues.httpErrors.length,
      },
      ...(screenshot ? { screenshot } : {}),
    }
  })
}

export { handleObserve, captureViewportScreenshot, captureAriaSnapshot }
