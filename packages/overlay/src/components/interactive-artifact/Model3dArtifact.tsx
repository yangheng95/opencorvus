import { previewSubscription } from "./preview-lifetime"
import { Show, createEffect, createResource, createSignal, onCleanup, onMount } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { captureApiAuthority, fetchResourceAsObjectUrl, peekResourceObjectUrl } from "../../services/api"
import { artifactModel3dPosition, setArtifactModel3dPosition } from "../../store/conversation-ui"
import { t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { ArtifactFrame } from "./ArtifactFrame"
import { attachArtifactWheelZoomGuard } from "./wheel-zoom-guard"
import {
  clearModelViewerSource,
  captureModelViewerCamera,
  configureModelViewer,
  createModelViewer,
  modelViewerAnimationState,
  resetModelViewerCamera,
  restoreModelViewerCamera,
  setModelViewerAccessibility,
  toggleModelViewerAnimation,
} from "./model-viewer-adapter"

type Model3dPayload = Extract<InteractiveArtifactPayload, { renderer: "model-3d@1" }>

export function Model3dArtifact(props: { payload: Model3dPayload; stateKey: string }) {
  let host: HTMLDivElement | undefined
  const [viewer, setViewer] = createSignal<HTMLElement>()
  const [viewerState, setViewerState] = createSignal<"loading" | "ready" | "loadfailure" | "webglcontextlost">(
    "loading",
  )
  const [animationState, setAnimationState] = createSignal({ available: false, paused: true })
  const model = previewSubscription()
  const poster = previewSubscription()
  onCleanup(() => {
    model.retire()
    poster.retire()
  })
  const [modelUrl] = createResource(
    () => ({
      url: props.payload.source.url,
      signal: model.replace(),
      authority: props.payload.source.url.startsWith("/") ? captureApiAuthority() : undefined,
    }),
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority, signal: source.signal }),
    { initialValue: peekResourceObjectUrl(props.payload.source.url) },
  )
  const [posterUrl] = createResource(
    () => {
      const signal = poster.replace()
      return props.payload.poster
        ? {
            signal,
            url: props.payload.poster.url,
            authority: props.payload.poster.url.startsWith("/") ? captureApiAuthority() : undefined,
          }
        : undefined
    },
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority, signal: source.signal }),
    { initialValue: props.payload.poster ? peekResourceObjectUrl(props.payload.poster.url) : undefined },
  )

  const failure = () => {
    if (viewerState() === "webglcontextlost") return t("artifact.model3d.context_lost")
    if (modelUrl.error || posterUrl.error || viewerState() === "loadfailure") return t("artifact.model3d.load_failed")
    return undefined
  }

  const resetCamera = () => {
    const element = viewer()
    if (!element) return
    resetModelViewerCamera(element, props.payload.cameraOrbit)
  }

  const toggleAnimation = () => {
    const element = viewer()
    if (!element || viewerState() !== "ready" || failure() || !animationState().available) return
    toggleModelViewerAnimation(element)
  }

  onMount(() => {
    if (!host) return
    const owner = { id: props.stateKey, authority: captureApiAuthority() }
    let position = artifactModel3dPosition(owner.id, owner.authority)
    const stopWheelGuard = attachArtifactWheelZoomGuard(host)
    const element = createModelViewer()
    element.className = "msg-artifact-model3d"
    const syncAnimation = () => setAnimationState(modelViewerAnimationState(element))
    const markReady = () => {
      if (position) {
        restoreModelViewerCamera(element, position)
        position = undefined
      }
      element.dataset.ready = "true"
      syncAnimation()
      setViewerState("ready")
    }
    const markFailed = (event: Event) => {
      const type = (event as CustomEvent<{ type: string }>).detail?.type
      if (type !== "loadfailure" && type !== "webglcontextlost") return
      delete element.dataset.ready
      setViewerState(type)
    }
    element.addEventListener("load", markReady)
    element.addEventListener("error", markFailed)
    element.addEventListener("play", syncAnimation)
    element.addEventListener("pause", syncAnimation)
    host.append(element)
    setViewer(element)
    onCleanup(() => {
      try {
        if (viewerState() === "ready" && !failure()) {
          setArtifactModel3dPosition(owner.id, captureModelViewerCamera(element), owner.authority)
        }
      } finally {
        stopWheelGuard()
        element.removeEventListener("load", markReady)
        element.removeEventListener("error", markFailed)
        element.removeEventListener("play", syncAnimation)
        element.removeEventListener("pause", syncAnimation)
        element.remove()
        setViewer(undefined)
      }
    })
  })

  createEffect(() => {
    const element = viewer()
    if (!element) return
    setModelViewerAccessibility(element, {
      "interaction-prompt": t("artifact.model3d.interaction_prompt"),
      "live-announcements": t("artifact.model3d.live_announcements"),
      front: t("artifact.model3d.view_front"),
      back: t("artifact.model3d.view_back"),
      left: t("artifact.model3d.view_left"),
      right: t("artifact.model3d.view_right"),
      "upper-front": t("artifact.model3d.view_upper_front"),
      "upper-back": t("artifact.model3d.view_upper_back"),
      "upper-left": t("artifact.model3d.view_upper_left"),
      "upper-right": t("artifact.model3d.view_upper_right"),
      "lower-front": t("artifact.model3d.view_lower_front"),
      "lower-back": t("artifact.model3d.view_lower_back"),
      "lower-left": t("artifact.model3d.view_lower_left"),
      "lower-right": t("artifact.model3d.view_lower_right"),
    })
  })

  createEffect(() => {
    const element = viewer()
    const source = modelUrl.loading || modelUrl.error ? undefined : modelUrl()
    if (!element) return
    if (!source) {
      clearModelViewerSource(element)
      delete element.dataset.ready
      setViewerState("loading")
      return
    }
    const sourceChanged = configureModelViewer(element, {
      src: source,
      alt: props.payload.alt,
      poster: posterUrl.loading || posterUrl.error ? undefined : posterUrl(),
      exposure: props.payload.exposure,
      cameraOrbit: props.payload.cameraOrbit,
      animation: props.payload.animation,
    })
    if (sourceChanged) {
      delete element.dataset.ready
      setViewerState("loading")
    }
  })

  return (
    <ArtifactFrame
      payload={props.payload}
      title={props.payload.title}
      kind="3D model"
      headerActions={
        <>
          <Show when={props.payload.animation}>
            <Button
              variant="ghost"
              size="sm"
              tone="neutral"
              onClick={toggleAnimation}
              disabled={viewerState() !== "ready" || Boolean(failure()) || !animationState().available}
            >
              {t(animationState().paused ? "artifact.model3d.resume_animation" : "artifact.model3d.pause_animation")}
            </Button>
          </Show>
          <Button
            variant="ghost"
            size="sm"
            tone="neutral"
            onClick={resetCamera}
            disabled={viewerState() !== "ready" || Boolean(failure())}
          >
            {t("artifact.model3d.reset_camera")}
          </Button>
        </>
      }
    >
      <div class="msg-artifact-model3d-host" role="application" aria-label={props.payload.alt}>
        <div
          class="msg-artifact-model3d-canvas"
          hidden={Boolean(failure())}
          ref={(element) => {
            host = element
          }}
        />
        <Show when={failure()}>
          {(message) => (
            <div class="msg-artifact-state msg-tool-error msg-artifact-model3d-loading" role="alert">
              {message()}
            </div>
          )}
        </Show>
        <Show when={!failure() && (modelUrl.loading || viewerState() === "loading")}>
          <div class="msg-artifact-state msg-artifact-model3d-loading" role="status">
            {t("artifact.model3d.loading")}
          </div>
        </Show>
      </div>
    </ArtifactFrame>
  )
}
