import { createEffect, createMemo, createResource, createSignal, onCleanup } from "solid-js"
import {
  browserPreviewEvidenceChoices, matchesBrowserPreviewEvidence, type ComparisonImageRole,
  loadTaskBrowserPreviewEvidence, loadTaskBrowserPreviewEvidenceImageObjectUrl, probeWebEmbedTarget,
  type BrowserPreviewViewportID, type WebEmbedProbeResult,
} from "../services/browser-preview"
import { browserPreviewNativeSurfaceAvailable } from "../services/browser-preview-native"
import { appStore } from "../store/app"
import {
  currentBrowserHistoryUrl, mountBrowserHistory, type BrowserHistoryState,
} from "../utils/browser-history"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import {
  type BrowserPreviewLatestEvidenceScope, type BrowserPreviewLatestEvidenceResult, type BrowserPreviewNativeScope,
  type BrowserPreviewPanelProps,
} from "./BrowserPreviewPanel.contract"
import { browserPreviewErrorMessage } from "./BrowserPreviewPanel.format"
import { isSameOriginBrowserEmbedTarget } from "../utils/browser-viewport"
import { resolveDefaultBrowserEngine } from "../utils/browser-dock"

export { isSameOriginBrowserEmbedTarget }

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
  const configuredBrowserEnabled = createMemo<boolean>((previous) =>
    appStore.config ? appStore.config.browser?.enabled !== false : previous ?? true,
  )
  const currentTarget = () => props.targetRead?.target()
  const targetLoading = () => props.targetRead?.loading() ?? false
  const canRetryTarget = () => props.targetRead?.retryable()
  const hasTaskPreview = createMemo(() => {
    const taskID = props.taskID()
    const directory = props.directory().trim()
    if (!taskID || !directory) return false
    if (targetLoading() || canRetryTarget()) return true
    const target = currentTarget()
    return Boolean(target && (target.status === "ready" || target.url || target.id))
  })
  const [chosenEngine, setChosenEngine] = createSignal<"embed" | "live" | undefined>(
    props.initialMode === "embed" ? "embed" : props.initialMode ? "live" : undefined,
  )
  const browserEngine = createMemo<"embed" | "live">(() =>
    chosenEngine() ??
    resolveDefaultBrowserEngine({
      configuredMode: configuredBrowserMode(),
      browserEnabled: configuredBrowserEnabled(),
      hasProjectDirectory: Boolean(props.directory().trim()),
      hasTaskPreview: hasTaskPreview(),
    }),
  )
  const setBrowserEngine = (next: "embed" | "live") => setChosenEngine(next)
  const isLive = () => browserEngine() === "live"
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
  const choices = createMemo(() => {
    const target = currentTarget()
    if (!panelActive() || !target?.id || !isApiAuthorityCurrent(target.authority) ||
        target.taskID !== props.taskID() || target.directory !== props.directory().trim()) return []
    return browserPreviewEvidenceChoices(target)
  })
  const [chosenKey, setChosenKey] = createSignal<string>()
  const selected = createMemo(() => choices().find((item) => item.selectionKey === chosenKey()))
  const [imageRole, setImageRole] = createSignal<ComparisonImageRole>("source")
  function selectEvidence(key?: string) {
    setChosenKey(key)
    setImageRole("source")
  }
  createEffect(() => {
    if (chosenKey() && !selected()) selectEvidence()
  })

  const latestEvidenceScope = createMemo<BrowserPreviewLatestEvidenceScope | undefined>(() => {
    const target = currentTarget()
    if (!target?.id || !target.taskID || !target.directory) return
    const choice = selected() ?? (!isLive() && target.status === "ready" && choices().find((item) =>
      item.operationKind === "preview-capture" && item.viewportID === viewportID()))
    if (!choice) return
    return { taskID: target.taskID, directory: target.directory, choice, targetID: target.id, authority: target.authority }
  })
  const [result, setResult] = createSignal<BrowserPreviewLatestEvidenceResult>()
  createEffect(() => {
    const scope = latestEvidenceScope()
    if (!scope) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const owns = () => !controller.signal.aborted && scope === latestEvidenceScope() && isApiAuthorityCurrent(scope.authority)
    void loadTaskBrowserPreviewEvidence({
      ...scope, evidenceID: scope.choice.evidenceID, signal: controller.signal,
    }).then((evidence) => {
      if (!owns()) return
      if (evidence.taskID !== scope.taskID || evidence.targetID !== scope.targetID ||
          !matchesBrowserPreviewEvidence(scope.choice, evidence)) {
        setResult({ scope, status: "failed", message: { key: "browser_preview.evidence.mismatch" } })
        return
      }
      setResult({ scope, status: "loaded", evidence: { ...evidence, viewportID: scope.choice.viewportID } })
    }, (error) => {
      if (owns()) setResult({ scope, status: "failed", message: browserPreviewErrorMessage(error) })
    })
  })
  const latestEvidence = createMemo(() => {
    const latest = result()
    return latest && latest.scope === latestEvidenceScope() ? latest : undefined
  })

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

  const renderedEvidence = createMemo(() => {
    const latest = latestEvidence()
    return latest?.status === "loaded" ? latest.evidence : undefined
  })
  const currentLatestEvidenceError = createMemo(() => {
    const latest = latestEvidence()
    return latest?.status === "failed" ? latest : undefined
  })
  const currentLatestEvidenceLoading = createMemo(() => Boolean(latestEvidenceScope() && !latestEvidence()))
  const previewActionPending = createMemo(() => targetLoading() || currentLatestEvidenceLoading())

  function createEvidenceImages(
    nativePreviewScope: () => BrowserPreviewNativeScope | undefined,
    nodeSelectionEnabled: () => boolean,
  ) {
    const evidenceForDisplay = createMemo(() =>
      !selected() && (nodeSelectionEnabled() || isLive() || nativePreviewScope()) ? undefined : renderedEvidence(),
    )
    const imageRequest = createMemo(() => {
      const evidence = evidenceForDisplay()
      const scope = latestEvidenceScope()
      if (!evidence || !scope) return
      if (scope.choice.operationKind === "preview-capture" && !evidence.captureAvailable) return
      const role = scope.choice.operationKind === "reference-comparison" ? imageRole() : "capture" as const
      return { taskID: scope.taskID, directory: scope.directory, authority: scope.authority, evidenceID: evidence.id, role }
    })
    type ImageResult = { request: ReturnType<typeof imageRequest> } & (
      | { status: "loaded"; url: string; resourceUrl: string }
      | { status: "failed"; message: string }
    )
    const [image, setImage] = createSignal<ImageResult>()
    createEffect(() => {
      const request = imageRequest()
      if (!request) return
      const controller = new AbortController()
      let acceptedUrl: string | undefined
      onCleanup(() => {
        controller.abort()
        if (acceptedUrl) URL.revokeObjectURL(acceptedUrl)
      })
      const owns = () => !controller.signal.aborted && request === imageRequest() && isApiAuthorityCurrent(request.authority)
      void loadTaskBrowserPreviewEvidenceImageObjectUrl({ ...request, signal: controller.signal }).then(
        (resource) => {
          if (!owns()) {
            URL.revokeObjectURL(resource.url)
            return
          }
          acceptedUrl = resource.url
          setImage({ request, status: "loaded", ...resource })
        },
        (error) => {
          if (owns()) setImage({ request, status: "failed", message: browserPreviewErrorMessage(error) })
        },
      )
    })
    const currentImage = createMemo(() => {
      const latest = image()
      return latest && latest.request === imageRequest() ? latest : undefined
    })
    return {
      evidenceForDisplay,
      imageLoading: () => Boolean(imageRequest() && !currentImage()),
      loadedImage: () => {
        const current = currentImage()
        return current?.status === "loaded" ? current : undefined
      },
      imageError: () => {
        const current = currentImage()
        return current?.status === "failed" ? current : undefined
      },
    }
  }

  const refs = {
    get addressInput() { return addressInput },
    set addressInput(value: typeof addressInput) { addressInput = value },
    get retryFocus() { return retryFocus },
  }

  return {
    currentTarget, isLive, panelActive, taskMount, hasTaskPreview, targetUrl, previewActionPending, configuredBrowserMode,
    setBrowserEngine, setChosenEngine, acceptedWebProbe, activeWebPreviewUrl, webEmbedHostMode,
    canRetryTarget, targetLoading, currentLatestEvidenceLoading, currentLatestEvidenceError, webPreviewUrl,
    browserEngine, retryTarget, refetchWebProbe, refs, createEvidenceImages,
    evidencePicker: { choices, selected, selectEvidence, imageRole, setImageRole },
  }
}
