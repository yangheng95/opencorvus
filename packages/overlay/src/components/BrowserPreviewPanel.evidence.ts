import { feedbackText } from "../utils/i18n"
import { createEffect, createMemo, createResource, createSignal, onCleanup } from "solid-js"
import {
  loadTaskBrowserPreviewEvidence, loadTaskBrowserPreviewEvidenceCaptureObjectUrl, probeWebEmbedTarget,
  type BrowserPreviewViewportID, type WebEmbedProbeResult,
} from "../services/browser-preview"
import { browserPreviewNativeSurfaceAvailable } from "../services/browser-preview-native"
import { appStore } from "../store/app"
import {
  currentBrowserHistoryUrl, mountBrowserHistory, type BrowserHistoryState,
} from "../utils/browser-history"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import {
  type BrowserPreviewLatestEvidenceScope, type BrowserPreviewLatestEvidenceResult, isAbortError,
  type BrowserPreviewRenderedEvidence, type BrowserPreviewNativeScope,
  type BrowserPreviewEvidenceImageLoadResult,
  type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import { browserPreviewErrorMessage } from "./BrowserPreviewPanel.format"

function isLoopbackHostName(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase()
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1" || normalized.endsWith(".localhost")
}

function effectiveUrlPort(url: URL): string {
  if (url.port) return url.port
  return url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : ""
}

export function isSameOriginBrowserEmbedTarget(targetUrl: string, viewerOrigin?: string): boolean {
  if (!viewerOrigin) return false
  let target: URL
  let selfUrl: URL
  try {
    target = new URL(targetUrl)
    selfUrl = new URL(viewerOrigin)
  } catch {
    return false
  }
  if (target.origin === selfUrl.origin) return true
  return (
    isLoopbackHostName(target.hostname) &&
    isLoopbackHostName(selfUrl.hostname) &&
    target.protocol === selfUrl.protocol &&
    effectiveUrlPort(target) === effectiveUrlPort(selfUrl)
  )
}

function isSelfOriginProbeError(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 400) return false
  return /opencorvus server origin/i.test(browserPreviewErrorMessage(error))
}

export function createBrowserEvidence(
  props: BrowserPreviewPanelProps,
  { viewportID, webHistory, webPreviewNonce }: {
    viewportID: () => BrowserPreviewViewportID
    webHistory: () => BrowserHistoryState
    webPreviewNonce: () => number
  },
) {
  const panelActive = createMemo(() => props.active())
  const configuredBrowserMode = createMemo<string | undefined>((previous) =>
    appStore.config ? appStore.config.browser?.mode : previous,
  )
  const [chosenEngine, setChosenEngine] = createSignal<"embed" | "live">()
  const browserEngine = createMemo<"embed" | "live">(() =>
    chosenEngine() ??
    (configuredBrowserMode() === "extension" || configuredBrowserMode() === "remote_debugging" ? "live" : "embed"),
  )
  const setBrowserEngine = (next: "embed" | "live") => setChosenEngine(next)
  const isLive = () => browserEngine() === "live"
  const currentTarget = () => props.targetRead?.target()
  const targetLoading = () => props.targetRead?.loading() ?? false
  const canRetryTarget = () => props.targetRead?.retryable()
  let addressInput: HTMLInputElement | undefined
  let retryFocus: { button: HTMLButtonElement; owned: boolean } | undefined

  async function retryTarget(button: HTMLButtonElement): Promise<void> {
    const read = props.targetRead
    const scope = read?.scope()
    if (!read || !scope || !read.retryable() || targetLoading()) return
    const focus = { button, owned: document.activeElement === button }
    retryFocus = focus
    try {
      const accepted = await read.retry()
      if (!accepted || read.scope() !== scope || retryFocus !== focus || !focus.owned || !panelActive()) return
      if (document.activeElement !== button && document.activeElement !== document.body) return
      if (addressInput?.isConnected && !addressInput.disabled) addressInput.focus()
    } finally {
      if (retryFocus === focus) retryFocus = undefined
    }
  }
  onCleanup(() => { retryFocus = undefined })
  const latestEvidenceScope = createMemo<BrowserPreviewLatestEvidenceScope | undefined>(() => {
    if (!panelActive() || isLive()) return undefined
    const taskID = props.taskID()
    const targetID = currentTarget()?.id
    const evidenceID = currentTarget()?.latestEvidenceIDs?.[viewportID()]
    const directory = props.directory()
    if (!taskID || !directory || !targetID || !evidenceID) return undefined
    return { taskID, directory, evidenceID, targetID, viewportID: viewportID(), authority: captureApiAuthority() }
  })
  let latestEvidenceAbort: AbortController | undefined
  onCleanup(() => latestEvidenceAbort?.abort())
  const [latestEvidence] = createResource(
    latestEvidenceScope,
    async (scope): Promise<BrowserPreviewLatestEvidenceResult> => {
      latestEvidenceAbort?.abort()
      const controller = new AbortController()
      latestEvidenceAbort = controller
      try {
        return {
          ...scope,
          status: "loaded",
          evidence: await loadTaskBrowserPreviewEvidence({ ...scope, signal: controller.signal }),
        }
      } catch (error) {
        if (isAbortError(error)) throw error
        return { ...scope, status: "failed", message: browserPreviewErrorMessage(error) }
      } finally {
        if (latestEvidenceAbort === controller) latestEvidenceAbort = undefined
      }
    },
  )

  const targetUrl = createMemo(() => currentTarget()?.url)

  const webEmbedHostMode = () => !browserPreviewNativeSurfaceAvailable()
  const webPreviewUrl = () => currentBrowserHistoryUrl(webHistory())
  const activeWebPreviewUrl = createMemo(() => {
    if (!webEmbedHostMode()) return ""
    return webPreviewUrl()
  })

  let webProbeAbort: AbortController | undefined
  const [webProbeResult, { refetch: refetchWebProbe }] = createResource(
    () => {
      const url = activeWebPreviewUrl()
      if (isLive() || !webEmbedHostMode() || !url) return undefined
      return {
        url,
        nonce: webPreviewNonce(),
        viewerOrigin: typeof window !== "undefined" ? window.location.origin : undefined,
        authority: captureApiAuthority(),
      }
    },
    async (scope): Promise<{ scope: typeof scope; probe: WebEmbedProbeResult } | undefined> => {
      webProbeAbort?.abort()
      const controller = new AbortController()
      webProbeAbort = controller
      if (isSameOriginBrowserEmbedTarget(scope.url, scope.viewerOrigin)) {
        return {
          scope,
          probe: {
            url: scope.url,
            finalUrl: scope.url,
            embeddable: false,
            blockReason: "self-origin",
            detail: "Refusing to probe the OpenCorvus server origin.",
          },
        }
      }
      try {
        const probe = await probeWebEmbedTarget({
          url: scope.url,
          viewerOrigin: scope.viewerOrigin,
          authority: scope.authority,
          signal: controller.signal,
        })
        return { scope, probe }
      } catch (error) {
        if (controller.signal.aborted) return
        const probe: WebEmbedProbeResult = {
          url: scope.url,
          finalUrl: scope.url,
          embeddable: false,
          blockReason: isSelfOriginProbeError(error) ? "self-origin" : "unreachable",
          detail: browserPreviewErrorMessage(error),
        }
        return { scope, probe }
      } finally {
        if (webProbeAbort === controller) webProbeAbort = undefined
      }
    },
  )
  onCleanup(() => webProbeAbort?.abort())
  const acceptedWebProbe = createMemo(() => {
    if (isLive() || webProbeResult.loading) return
    const result = webProbeResult()
    if (!result || result.scope.url !== activeWebPreviewUrl() || result.scope.nonce !== webPreviewNonce() ||
      !isApiAuthorityCurrent(result.scope.authority)) return
    return result.probe
  })

  const taskMount = createMemo(() => {
    if (isLive()) return
    const taskID = props.taskID()
    const directory = props.directory()
    const resolved = currentTarget()
    if (!taskID || !directory || resolved?.status !== "ready" || !resolved.id || !resolved.url) return
    return mountBrowserHistory(taskID, directory, resolved.id, resolved.url)
  })

  const renderedEvidence = createMemo<BrowserPreviewRenderedEvidence | undefined>(() => {
    const resolved = currentTarget()
    if (resolved?.status !== "ready" || !resolved.id) return undefined
    const scope = latestEvidenceScope()
    const latest = latestEvidence()
    const taskID = props.taskID()
    const targetID = resolved.id
    if (
      !scope ||
      !latest ||
      !isApiAuthorityCurrent(latest.authority) ||
      latest.status !== "loaded" ||
      !taskID ||
      !targetID
    )
      return undefined
    if (
      latest.taskID !== scope.taskID ||
      latest.directory !== scope.directory ||
      latest.targetID !== scope.targetID ||
      latest.evidenceID !== scope.evidenceID ||
      latest.viewportID !== scope.viewportID
    ) {
      return undefined
    }
    const evidence = latest.evidence
    const selectedViewportID = viewportID()
    if (evidence.taskID !== taskID || evidence.targetID !== targetID || evidence.viewportID !== selectedViewportID) {
      return undefined
    }
    if (evidence.id !== scope.evidenceID) {
      return undefined
    }
    return {
      ...evidence,
      viewportID: selectedViewportID,
    }
  })
  const currentLatestEvidenceError = createMemo(() => {
    const scope = latestEvidenceScope()
    if (!scope || latestEvidence.loading || renderedEvidence()) return undefined
    const latest = latestEvidence()
    if (!latest || !isApiAuthorityCurrent(latest.authority) || latest.status !== "failed") return undefined
    if (
      latest.taskID !== scope.taskID ||
      latest.directory !== scope.directory ||
      latest.targetID !== scope.targetID ||
      latest.evidenceID !== scope.evidenceID ||
      latest.viewportID !== scope.viewportID
    ) {
      return undefined
    }
    return latest
  })
  const currentLatestEvidenceLoading = createMemo(() =>
    Boolean(latestEvidenceScope() && latestEvidence.loading && !renderedEvidence()),
  )
  const previewActionPending = createMemo(() => targetLoading() || currentLatestEvidenceLoading())

  function createEvidenceCapture(
    nativePreviewScope: () => BrowserPreviewNativeScope | undefined,
    nodeSelectionEnabled: () => boolean,
  ) {
    const evidenceForDisplay = createMemo(() => {
      if (nodeSelectionEnabled()) return undefined
      return renderedEvidence()
    })

    const [captureImage, setCaptureImage] = createSignal<BrowserPreviewEvidenceImageLoadResult>()
    createEffect(() => {
      setCaptureImage(undefined)
      if (!panelActive()) {
        latestEvidenceAbort?.abort()
        return
      }
      if (isLive() || nativePreviewScope()) return
      const evidence = renderedEvidence()
      const directory = props.directory()
      if (!evidence?.captureAvailable || !evidence.id || !directory) return
      const scope = {
        taskID: evidence.taskID,
        directory,
        evidenceID: evidence.id,
        viewportID: evidence.viewportID,
        authority: captureApiAuthority(),
      }
      const controller = new AbortController()
      let acceptedUrl: string | undefined
      onCleanup(() => {
        controller.abort()
        if (acceptedUrl) URL.revokeObjectURL(acceptedUrl)
      })
      const current = () => !controller.signal.aborted && isApiAuthorityCurrent(scope.authority) &&
        panelActive() && !isLive() && !nativePreviewScope() && renderedEvidence() === evidence &&
        props.directory() === directory
      void loadTaskBrowserPreviewEvidenceCaptureObjectUrl({ ...scope, signal: controller.signal }).then(
        (capture) => {
          if (!current()) {
            URL.revokeObjectURL(capture.url)
            return
          }
          acceptedUrl = capture.url
          setCaptureImage({ ...scope, status: "loaded", url: capture.url, resourceUrl: capture.resourceUrl })
        },
        (error) => {
          if (current() && !isAbortError(error))
            setCaptureImage({ ...scope, status: "failed", message: browserPreviewErrorMessage(error) })
        },
      )
    })
    const currentCaptureImage = createMemo(() => {
      const evidence = renderedEvidence()
      const image = captureImage()
      const directory = props.directory()
      if (!evidence?.id || !image) return undefined
      if (image.status !== "loaded" || !isApiAuthorityCurrent(image.authority)) return undefined
      if (
        image.taskID !== evidence.taskID ||
        image.evidenceID !== evidence.id ||
        image.viewportID !== evidence.viewportID ||
        image.directory !== directory
      ) {
        return undefined
      }
      return image
    })
    const currentCaptureImageError = createMemo(() => {
      const evidence = renderedEvidence()
      if (!evidence?.captureAvailable || !evidence.id) {
        return undefined
      }
      const result = captureImage()
      if (!result || result.status !== "failed" || !isApiAuthorityCurrent(result.authority)) return undefined
      if (
        result.taskID !== evidence.taskID ||
        result.evidenceID !== evidence.id ||
        result.viewportID !== evidence.viewportID ||
        result.directory !== props.directory()
      ) {
        return undefined
      }
      return feedbackText({ key: "browser_preview.evidence.image_failed", diagnostic: result.message })
    })

    return { evidenceForDisplay, currentCaptureImage, currentCaptureImageError }
  }

  const refs = {
    get addressInput() { return addressInput },
    set addressInput(value: typeof addressInput) { addressInput = value },
    get retryFocus() { return retryFocus },
  }

  return {
    currentTarget, isLive, panelActive, taskMount, targetUrl, previewActionPending, configuredBrowserMode,
    setBrowserEngine, setChosenEngine, acceptedWebProbe, activeWebPreviewUrl, webEmbedHostMode,
    canRetryTarget, targetLoading, currentLatestEvidenceLoading, currentLatestEvidenceError, webPreviewUrl,
    browserEngine, retryTarget, refetchWebProbe, refs, createEvidenceCapture,
  }
}
