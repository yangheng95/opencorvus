import { createEffect, createMemo, createResource, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"
import { imagePreviewState, openImagePreview, stepImagePreview } from "../services/image-preview"
import type { ImageSequence } from "../utils/image-sequence"
import {
  captureApiAuthority,
  fetchResourceAsBlob,
  fetchResourceAsObjectUrl,
  isApiAuthorityCurrent,
} from "../services/api"
import { downloadBlob } from "../services/file-download"
import {
  calculateImagePreviewFitScale,
  calculateImagePreviewOpenScale,
  calculateImagePreviewWidthScale,
  clampImagePreviewScale,
  imageScrollProgress,
  isSvgImageMime,
  orientedImagePreviewSize,
  resolveImageCopyDimensions,
  type ImagePreviewRotation,
  type ImagePreviewSize,
} from "../utils/image-preview-scale"
import { imagePreviewTriggerClass, imagePreviewTriggerContract } from "../utils/image-preview-trigger"
import { localeTag, t } from "../utils/i18n"
import { isImeKeyboardEvent } from "../utils/keyboard"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { attachmentImagePreviewUrl } from "../utils/attachment-resource"
import { closeArtifactWorkspace } from "../utils/top-layer"
import { isSvgImageSource, parseSvgIntrinsicSize } from "../utils/svg-dimensions"

export const SCALE_STEP = 0.25
const COPY_FEEDBACK_DURATION_MS = 2400
const IMAGE_COPY_SUCCESS_KEY = "image_preview.copy_status.copied"
const IMAGE_COPY_LOADING_KEY = "image_preview.copy_status.loading"
const IMAGE_COPY_CLIPBOARD_UNAVAILABLE_KEY = "image_preview.copy_status.clipboard_unavailable"
const IMAGE_COPY_SOURCE_KEY = "image_preview.copy_status.source_unavailable"
const IMAGE_COPY_CONVERSION_KEY = "image_preview.copy_status.conversion_failed"
const IMAGE_COPY_BLOCKED_KEY = "image_preview.copy_status.clipboard_blocked"
const IMAGE_COPY_IMAGE_UNAVAILABLE_KEY = "image_preview.copy_status.image_unavailable"
type ImageCopyFeedbackKey =
  | typeof IMAGE_COPY_SUCCESS_KEY
  | typeof IMAGE_COPY_LOADING_KEY
  | typeof IMAGE_COPY_CLIPBOARD_UNAVAILABLE_KEY
  | typeof IMAGE_COPY_SOURCE_KEY
  | typeof IMAGE_COPY_CONVERSION_KEY
  | typeof IMAGE_COPY_BLOCKED_KEY
  | typeof IMAGE_COPY_IMAGE_UNAVAILABLE_KEY

type CopyFeedback = {
  tone: "success" | "error"
  key: ImageCopyFeedbackKey
}

type PreviewableImageAttributes = JSX.ImgHTMLAttributes<HTMLImageElement> &
  Partial<Record<`data-${string}`, string | undefined>>

class ImageCopyError extends Error {
  constructor(readonly key: ImageCopyFeedbackKey) {
    super(key)
    this.name = "ImageCopyError"
  }
}

async function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result)
      else reject(new ImageCopyError(IMAGE_COPY_CONVERSION_KEY))
    }, "image/png")
  })
}

async function rasterizeSvgBlobToPng(blob: Blob, fallbackSize: { width: number; height: number }): Promise<Blob> {
  const objectUrl = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.decoding = "async"
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new ImageCopyError(IMAGE_COPY_CONVERSION_KEY))
      img.src = objectUrl
    })
    let dimensions = resolveImageCopyDimensions(img.naturalWidth, img.naturalHeight, fallbackSize)
    if (!dimensions) {
      const parsed = parseSvgIntrinsicSize(await blob.text().catch(() => ""))
      if (parsed) dimensions = resolveImageCopyDimensions(parsed.width, parsed.height)
    }
    if (!dimensions) throw new ImageCopyError(IMAGE_COPY_CONVERSION_KEY)
    const canvas = document.createElement("canvas")
    canvas.width = dimensions.width
    canvas.height = dimensions.height
    const context = canvas.getContext("2d")
    if (!context) throw new ImageCopyError(IMAGE_COPY_CONVERSION_KEY)
    context.drawImage(img, 0, 0, dimensions.width, dimensions.height)
    return await canvasToPngBlob(canvas)
  } catch (error) {
    if (error instanceof ImageCopyError) throw error
    throw new ImageCopyError(IMAGE_COPY_CONVERSION_KEY)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError"
}

export function PreviewableImage(props: {
  src: string
  sequence?: () => ImageSequence | undefined
  alt?: string
  filename?: string
  displayLabel?: string
  triggerClass?: string
  imageClass?: string
  imageDataUI?: string
  imageAttributes?: PreviewableImageAttributes
  resourceUrl?: string
  focusOrigin?: HTMLButtonElement
  triggerRef?: (element: HTMLButtonElement) => void
}) {
  let triggerButton: HTMLButtonElement | undefined
  const alt = () => props.alt || ""
  // Display annotations name the trigger; alt describes the image, filename names its download.
  const trigger = createMemo(() => imagePreviewTriggerContract({ src: props.src, alt: props.displayLabel ?? alt() }))
  const triggerClass = () => imagePreviewTriggerClass(props.triggerClass)
  const imageClass = () => ["md-img", props.imageClass].filter(Boolean).join(" ")
  const imageAttributes = () => props.imageAttributes ?? {}
  const [failedSource, setFailedSource] = createSignal<string | null>(null)
  const [intrinsicSize, setIntrinsicSize] = createSignal<{ width: number; height: number } | null>(null)
  const failed = () => failedSource() === props.src
  const delegatedPreview = () => !props.resourceUrl

  let imageElement: HTMLImageElement | undefined
  const captureIntrinsicSize = (element: HTMLImageElement) => {
    if (element.getAttribute("src") !== props.src) return
    const width = element.naturalWidth
    const height = element.naturalHeight
    if (width > 0 && height > 0) {
      setIntrinsicSize({ width, height })
    }
  }

  createEffect(() => {
    void props.src
    setIntrinsicSize(null)
    queueMicrotask(() => {
      if (imageElement?.isConnected && imageElement.complete && imageElement.naturalWidth > 0) {
        captureIntrinsicSize(imageElement)
      }
    })
  })

  const resolvedImageStyle = createMemo<JSX.CSSProperties | string | undefined>(() => {
    const base = imageAttributes().style
    const size = intrinsicSize()
    if (!size) return base
    const intrinsicVars: Record<string, string> = {
      "--md-img-natural-width": `${size.width}px`,
      "--md-img-aspect": `${size.width} / ${size.height}`,
      "--md-img-ratio": `${size.width / size.height}`,
    }
    if (typeof base === "string") {
      const prefix = base.trim() ? `${base.replace(/;?\s*$/, "; ")}` : ""
      return `${prefix}--md-img-natural-width: ${size.width}px; --md-img-aspect: ${size.width} / ${size.height}; --md-img-ratio: ${size.width / size.height};`
    }
    return { ...(base ?? {}), ...intrinsicVars } as JSX.CSSProperties
  })

  onMount(() => {
    const origin = props.focusOrigin
    if (!origin || !triggerButton?.isConnected || triggerButton.closest("[inert], [hidden]")) return
    const active = document.activeElement
    if (active === origin || (!origin.isConnected && active === document.body)) triggerButton.focus({ preventScroll: true })
  })

  function handlePreviewOpen(event: MouseEvent): void {
    if (event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    const resourceUrl = props.resourceUrl ?? (props.src.startsWith("/") ? props.src : undefined)
    openImagePreview(props.sequence?.() ?? {
      src: props.src, alt: alt(), resourceUrl, filename: props.filename, label: props.displayLabel,
    })
  }

  return (
    <Button
      ref={(element) => {
        triggerButton = element
        props.triggerRef?.(element)
      }}
      type="button"
      variant={trigger().variant}
      size={trigger().size}
      tone={trigger().tone}
      class={triggerClass()}
      data-ui={trigger().dataUi}
      data-image-preview-trigger={delegatedPreview() ? trigger().triggerFlag : undefined}
      data-image-preview-src={delegatedPreview() ? trigger().src : undefined}
      data-image-preview-alt={delegatedPreview() ? alt() : undefined}
      data-image-preview-filename={delegatedPreview() ? props.filename : undefined}
      data-image-failed={failed() ? "true" : undefined}
      aria-label={failed() ? t("image_preview.load_failed") : trigger().label}
      onClick={handlePreviewOpen}
    >
      <img
        {...imageAttributes()}
        ref={(el) => {
          imageElement = el
          if (el.complete && el.naturalWidth > 0) captureIntrinsicSize(el)
        }}
        class={imageClass()}
        style={resolvedImageStyle()}
        data-intrinsic-size={intrinsicSize() ? "true" : undefined}
        src={props.src}
        alt={alt()}
        loading="lazy"
        data-ui={props.imageDataUI}
        onError={(event) => {
          if (event.currentTarget.getAttribute("src") === props.src) {
            setIntrinsicSize(null)
            setFailedSource(props.src)
          }
        }}
        onLoad={(event) => {
          if (event.currentTarget.getAttribute("src") === props.src) {
            setFailedSource(null)
            captureIntrinsicSize(event.currentTarget)
          }
        }}
      />
      <Show when={failed()}>
        <span class="msg-image-failure" role="status">
          <Icon name="file-image" size="compact" />
          <span>{t("image_preview.load_failed")}</span>
        </span>
      </Show>
    </Button>
  )
}

type ReadingView = {
  scale: number
  rotation: ImagePreviewRotation
  horizontal: number
  vertical: number
}

export function createImagePreviewModel() {
  createEffect(() => {
    if (!imagePreviewState().open) return
    for (const workspace of document.querySelectorAll<HTMLElement>("[data-artifact-workspace]:popover-open")) {
      closeArtifactWorkspace(workspace)
    }
  })
  const [resource, { refetch }] = createResource(
    () => {
      const state = imagePreviewState()
      return state.open && state.resourceUrl
        ? { url: attachmentImagePreviewUrl(state.resourceUrl), revision: state.revision, authority: captureApiAuthority() }
        : null
    },
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority }),
  )
  const previewSource = () => {
    const state = imagePreviewState()
    if (!state.open) return ""
    return state.resourceUrl ? (!resource.loading && !resource.error && resource()) || "" : state.src
  }
  const [scale, setScale] = createSignal(1)
  const [rotation, setRotation] = createSignal<ImagePreviewRotation>(0)
  const [linkedView, setLinkedView] = createSignal<ReadingView>()
  const views = new Map<number, ReadingView>()
  let group: ImageSequence["items"] | undefined
  let positioned = false
  const [imageSize, setImageSize] = createSignal<ImagePreviewSize>({ width: 0, height: 0 })
  const [imageFailed, setImageFailed] = createSignal(false)
  const imageUnavailable = () => imageFailed() || Boolean(imagePreviewState().resourceUrl && resource.error)
  const imageReady = () => !imageUnavailable() && imageSize().width > 0 && imageSize().height > 0
  const dimensionFormat = createMemo(() => new Intl.NumberFormat(localeTag()))
  const [copyInFlight, setCopyInFlight] = createSignal(false)
  const [downloadInFlight, setDownloadInFlight] = createSignal(false)
  const [downloadFailure, setDownloadFailure] = createSignal<{ cause: unknown } | null>(null)
  const refs: {
    downloadButtonRef?: HTMLButtonElement
    downloadRetryRef?: HTMLButtonElement
    bodyRef?: HTMLDivElement
    actionsTriggerRef?: HTMLButtonElement
    imageRef?: HTMLImageElement
  } = {}
  let downloadGeneration = 0
  let downloadController: AbortController | undefined
  const [copyFeedback, setCopyFeedback] = createSignal<CopyFeedback | null>(null)
  const [panStart, setPanStart] = createSignal<{
    pointerID: number
    x: number
    y: number
    scrollLeft: number
    scrollTop: number
  } | null>(null)
  let pendingWheelScale: { clientX: number; clientY: number; delta: number } | null = null
  let copyGeneration = 0
  let copyFeedbackTimer: ReturnType<typeof setTimeout> | undefined
  const applyWheelScaleOnFrame = createAnimationFrameScheduler(() => {
    const pending = pendingWheelScale
    if (!pending) return
    pendingWheelScale = null
    const body = refs.bodyRef
    if (!body?.isConnected) return
    const bounds = body.getBoundingClientRect()
    applyScale(scale() + pending.delta, {
      x: pending.clientX - bounds.left,
      y: pending.clientY - bounds.top,
    })
  })

  createEffect(() => {
    const state = imagePreviewState()
    const src = previewSource()
    if (group !== state.items) {
      views.clear()
      setLinkedView(undefined)
      group = state.items
    }
    positioned = false
    copyGeneration += 1
    downloadGeneration += 1
    downloadController?.abort()
    downloadController = undefined
    setDownloadInFlight(false)
    setDownloadFailure(null)
    setCopyInFlight(false)
    clearCopyFeedback()
    setPanStart(null)
    setRotation(0)
    setImageFailed(false)
    pendingWheelScale = null
    applyWheelScaleOnFrame.cancel()
    if (!state.open) return
    setScale(1)
    setImageSize({ width: 0, height: 0 })
    queueMicrotask(() => {
      if (imagePreviewState().revision !== state.revision || previewSource() !== src) return
      if (src && refs.imageRef?.complete && refs.imageRef.getAttribute("src") === src) measureLoadedImage(refs.imageRef)
    })
  })

  onCleanup(() => {
    downloadGeneration += 1
    downloadController?.abort()
    refs.bodyRef?.removeEventListener("wheel", handleWheel)
    applyWheelScaleOnFrame.cancel()
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
  })

  const orientedSize = createMemo(() => orientedImagePreviewSize(imageSize(), rotation()))
  const renderedSize = createMemo(() => {
    const size = orientedSize()
    return {
      width: size.width * scale(),
      height: size.height * scale(),
    }
  })

  const scaleLabel = () => `${Math.round(scale() * 100)}%`
  const stageStyle = () => {
    const rendered = renderedSize()
    return rendered.width > 0 && rendered.height > 0
      ? ({
          "--image-preview-rendered-width": `${rendered.width}px`,
          "--image-preview-rendered-height": `${rendered.height}px`,
          "--image-preview-source-width": `${imageSize().width * scale()}px`,
          "--image-preview-source-height": `${imageSize().height * scale()}px`,
          "--image-preview-rotation": `${rotation()}deg`,
        } as Record<string, string>)
      : undefined
  }

  function readViewportSize(): ImagePreviewSize {
    const body = refs.bodyRef
    if (!body) return { width: 0, height: 0 }
    const styles = window.getComputedStyle(body)
    const paddingX = Number.parseFloat(styles.paddingLeft) + Number.parseFloat(styles.paddingRight)
    const paddingY = Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom)
    return {
      width: Math.max(0, body.clientWidth - paddingX),
      height: Math.max(0, body.clientHeight - paddingY),
    }
  }

  function bindBody(element: HTMLDivElement): void {
    if (refs.bodyRef === element) return
    refs.bodyRef?.removeEventListener("wheel", handleWheel)
    refs.bodyRef = element
    refs.bodyRef.addEventListener("wheel", handleWheel, { passive: false })
  }

  function afterImageLayout(update: (body: HTMLDivElement) => void): void {
    const revision = imagePreviewState().revision
    const angle = rotation()
    const body = refs.bodyRef
    requestAnimationFrame(() => {
      if (body?.isConnected && refs.bodyRef === body && imagePreviewState().revision === revision && rotation() === angle) {
        update(body)
      }
    })
  }

  function resetReadingOrigin(): void {
    saveView({ scale: scale(), rotation: rotation(), horizontal: 0, vertical: 0 })
    afterImageLayout(body => body.scrollTo(0, 0))
  }

  function measureLoadedImage(image: HTMLImageElement): void {
    // A cached image can already be complete when its native load event arrives.
    if (imageReady()) return
    const nextSize = {
      width: image.naturalWidth,
      height: image.naturalHeight,
    }
    if (nextSize.width <= 0 || nextSize.height <= 0) {
      setImageFailed(true)
      setImageSize({ width: 0, height: 0 })
      return
    }
    const state = imagePreviewState()
    const revision = state.revision
    const applyResolvedSize = (resolved: ImagePreviewSize) => {
      const view = linkedView() ?? views.get(imagePreviewState().index)
      setImageFailed(false)
      setImageSize(resolved)
      setRotation(view?.rotation ?? 0)
      setScale(view?.scale ?? calculateImagePreviewOpenScale(resolved, readViewportSize()))
      afterImageLayout(body => {
        body.scrollTo(
          (view?.horizontal ?? 0) * (body.scrollWidth - body.clientWidth),
          (view?.vertical ?? 0) * (body.scrollHeight - body.clientHeight),
        )
        positioned = true
      })
    }
    applyResolvedSize(nextSize)
    const src = image.currentSrc || image.src
    if (
      state.open &&
      src &&
      isSvgImageSource({ src: state.src || src, alt: state.alt, title: state.filename ?? state.label }) &&
      (nextSize.width <= 300 || nextSize.height <= 150)
    ) {
      void fetch(src)
        .then((res) => (res.ok ? res.text() : ""))
        .then((markup) => {
          if (!markup || imagePreviewState().revision !== revision) return
          const intrinsic = parseSvgIntrinsicSize(markup)
          if (!intrinsic) return
          if (intrinsic.width !== nextSize.width || intrinsic.height !== nextSize.height) {
            applyResolvedSize(intrinsic)
          }
        })
        .catch(() => {})
    }
  }

  function readView(): ReadingView | undefined {
    const body = refs.bodyRef
    if (!body?.isConnected || !imageReady() || !positioned) return
    const view = linkedView() ?? views.get(imagePreviewState().index)
    return {
      scale: scale(),
      rotation: rotation(),
      horizontal: imageScrollProgress(body.scrollLeft, body.scrollWidth - body.clientWidth, view?.horizontal),
      vertical: imageScrollProgress(body.scrollTop, body.scrollHeight - body.clientHeight, view?.vertical),
    }
  }

  function saveView(view = readView()): ReadingView | undefined {
    if (!view) return
    if (linkedView()) setLinkedView(view)
    else views.set(imagePreviewState().index, view)
    return view
  }

  function changeImage(direction: -1 | 1): void {
    saveView()
    stepImagePreview(direction)
  }

  function applyScale(nextScale: number, anchor?: { x: number; y: number }): void {
    if (!imageReady()) return
    const body = refs.bodyRef
    const image = refs.imageRef
    const size = imageSize()
    const resolvedScale = clampImagePreviewScale(nextScale)
    if (!body || !image || size.width <= 0 || size.height <= 0) {
      setScale(resolvedScale)
      return
    }

    const bodyBounds = body.getBoundingClientRect()
    const imageBounds = image.getBoundingClientRect()
    const anchorX = bodyBounds.left + (anchor?.x ?? body.clientLeft + body.clientWidth / 2)
    const anchorY = bodyBounds.top + (anchor?.y ?? body.clientTop + body.clientHeight / 2)
    const ratioX = (anchorX - imageBounds.left) / Math.max(1, imageBounds.width)
    const ratioY = (anchorY - imageBounds.top) / Math.max(1, imageBounds.height)

    setScale(resolvedScale)
    afterImageLayout(body => {
      const nextBounds = image.getBoundingClientRect()
      body.scrollLeft += nextBounds.left + ratioX * nextBounds.width - anchorX
      body.scrollTop += nextBounds.top + ratioY * nextBounds.height - anchorY
    })
  }

  function setFitScale(): void {
    applyScale(calculateImagePreviewFitScale(orientedSize(), readViewportSize()), { x: 0, y: 0 })
    resetReadingOrigin()
  }

  function setWidthScale(): void {
    applyScale(calculateImagePreviewWidthScale(orientedSize(), readViewportSize()), { x: 0, y: 0 })
    resetReadingOrigin()
  }

  function setOriginalScale(): void {
    applyScale(1, { x: 0, y: 0 })
    resetReadingOrigin()
  }

  function updateScale(delta: number): void {
    applyScale(scale() + delta)
  }

  function rotateImage(direction: -90 | 90): void {
    if (!imageReady()) return
    const next = ((rotation() + direction + 360) % 360) as ImagePreviewRotation
    pendingWheelScale = null
    applyWheelScaleOnFrame.cancel()
    setPanStart(null)
    setRotation(next)
    setScale(calculateImagePreviewFitScale(orientedSize(), readViewportSize()))
    resetReadingOrigin()
  }

  async function prepareImageCopyBlob(src: string): Promise<Blob> {
    if (!src) throw new ImageCopyError(IMAGE_COPY_SOURCE_KEY)
    let blob: Blob
    try {
      blob = await fetchResourceAsBlob(src)
    } catch {
      throw new ImageCopyError(IMAGE_COPY_SOURCE_KEY)
    }
    if (blob.type.toLowerCase() === "image/png") return blob
    if (isSvgImageMime(blob.type)) {
      return await rasterizeSvgBlobToPng(blob, {
        width: refs.imageRef?.naturalWidth || imageSize().width,
        height: refs.imageRef?.naturalHeight || imageSize().height,
      })
    }

    let bitmap: ImageBitmap | undefined
    try {
      bitmap = await createImageBitmap(blob)
      const canvas = document.createElement("canvas")
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext("2d")
      if (!context) throw new ImageCopyError(IMAGE_COPY_CONVERSION_KEY)
      context.drawImage(bitmap, 0, 0)
      return await canvasToPngBlob(canvas)
    } catch {
      throw new ImageCopyError(IMAGE_COPY_CONVERSION_KEY)
    } finally {
      bitmap?.close()
    }
  }

  function copyErrorKey(error: unknown): ImageCopyFeedbackKey {
    return error instanceof ImageCopyError ? error.key : IMAGE_COPY_BLOCKED_KEY
  }

  function imageCopyStatusText(key: ImageCopyFeedbackKey): string {
    const labels: Record<ImageCopyFeedbackKey, string> = {
      [IMAGE_COPY_SUCCESS_KEY]: t("image_preview.copy_status.copied"),
      [IMAGE_COPY_LOADING_KEY]: t("image_preview.copy_status.loading"),
      [IMAGE_COPY_CLIPBOARD_UNAVAILABLE_KEY]: t("image_preview.copy_status.clipboard_unavailable"),
      [IMAGE_COPY_SOURCE_KEY]: t("image_preview.copy_status.source_unavailable"),
      [IMAGE_COPY_CONVERSION_KEY]: t("image_preview.copy_status.conversion_failed"),
      [IMAGE_COPY_BLOCKED_KEY]: t("image_preview.copy_status.clipboard_blocked"),
      [IMAGE_COPY_IMAGE_UNAVAILABLE_KEY]: t("image_preview.copy_status.image_unavailable"),
    }
    return labels[key]
  }

  function clearCopyFeedback(): void {
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
    copyFeedbackTimer = undefined
    setCopyFeedback(null)
  }

  function showCopyFeedback(feedback: CopyFeedback): void {
    clearCopyFeedback()
    setCopyFeedback(feedback)
    copyFeedbackTimer = setTimeout(clearCopyFeedback, COPY_FEEDBACK_DURATION_MS)
  }

  async function copyPreviewImage(): Promise<void> {
    const image = refs.imageRef
    const clipboardWrite = navigator.clipboard?.write
    const preview = imagePreviewState()
    const src = previewSource()
    const authority = preview.resourceUrl ? captureApiAuthority() : undefined
    const operationGeneration = ++copyGeneration
    const ownsOperation = () =>
      operationGeneration === copyGeneration &&
      imagePreviewState().open &&
      imagePreviewState().revision === preview.revision &&
      previewSource() === src &&
      (!authority || isApiAuthorityCurrent(authority))
    clearCopyFeedback()
    if (imageUnavailable()) {
      showCopyFeedback({ tone: "error", key: IMAGE_COPY_IMAGE_UNAVAILABLE_KEY })
      return
    }
    if (!image || !image.complete || imageSize().width <= 0 || imageSize().height <= 0) {
      showCopyFeedback({ tone: "error", key: IMAGE_COPY_LOADING_KEY })
      return
    }
    if (!clipboardWrite || typeof ClipboardItem === "undefined") {
      showCopyFeedback({ tone: "error", key: IMAGE_COPY_CLIPBOARD_UNAVAILABLE_KEY })
      return
    }

    setCopyInFlight(true)
    try {
      const blob = await prepareImageCopyBlob(src)
      if (!ownsOperation()) return
      await clipboardWrite.call(navigator.clipboard, [new ClipboardItem({ "image/png": blob })])
      if (ownsOperation()) showCopyFeedback({ tone: "success", key: IMAGE_COPY_SUCCESS_KEY })
    } catch (error) {
      if (ownsOperation() && !isAbortError(error)) {
        showCopyFeedback({ tone: "error", key: copyErrorKey(error) })
      }
    } finally {
      if (ownsOperation()) setCopyInFlight(false)
    }
  }

  async function downloadPreviewImage(): Promise<void> {
    if (downloadInFlight()) return
    const preview = imagePreviewState()
    const authority = preview.resourceUrl ? captureApiAuthority() : undefined
    const generation = ++downloadGeneration
    const controller = new AbortController()
    downloadController = controller
    const current = () => generation === downloadGeneration && imagePreviewState().open &&
      imagePreviewState().revision === preview.revision &&
      (!authority || isApiAuthorityCurrent(authority))
    setDownloadInFlight(true)
    try {
      const source = preview.resourceUrl || previewSource()
      if (!source) return
      const blob = preview.resourceUrl
        ? await fetchResourceAsBlob(preview.resourceUrl, { authority, signal: controller.signal })
        : await fetchResourceAsBlob(source, { signal: controller.signal })
      if (!current()) return
      await downloadBlob(blob, preview.filename || "image")
      if (!current()) return
      const retryHasFocus = refs.downloadRetryRef === document.activeElement
      setDownloadFailure(null)
      if (retryHasFocus) refs.downloadButtonRef?.focus()
    } catch (error) {
      if (current()) setDownloadFailure({ cause: error })
    } finally {
      if (generation === downloadGeneration) {
        downloadController = undefined
        setDownloadInFlight(false)
      }
    }
  }

  async function retryPreview(event: MouseEvent & { currentTarget: HTMLButtonElement }): Promise<void> {
    const preview = imagePreviewState()
    if (!preview.resourceUrl || resource.loading || !resource.error) return
    const authority = captureApiAuthority()
    const button = event.currentTarget
    const hadFocus = document.activeElement === button
    await refetch()
    if (
      hadFocus && !button.isConnected && document.activeElement === document.body &&
      imagePreviewState().open && imagePreviewState().revision === preview.revision &&
      isApiAuthorityCurrent(authority) && !resource.loading && !resource.error
    ) refs.downloadButtonRef?.focus({ preventScroll: true })
  }

  function navigateImages(event: KeyboardEvent): void {
    if (imagePreviewState().items.length < 2 || event.defaultPrevented || isImeKeyboardEvent(event) ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
    if (event.target instanceof Element && event.target.closest('[role="menu"], input, textarea, [contenteditable="true"]')) return
    event.preventDefault()
    event.stopPropagation()
    changeImage(event.key === "ArrowLeft" ? -1 : 1)
    // A retry or download control may disappear or become disabled on a new source.
    const revision = imagePreviewState().revision
    queueMicrotask(() => {
      if (document.activeElement === document.body && imagePreviewState().revision === revision) {
        refs.actionsTriggerRef?.focus({ preventScroll: true })
      }
    })
  }

  function handleWheel(event: WheelEvent): void {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    event.stopPropagation()
    if (!imageReady()) return
    const direction = event.deltaY > 0 ? -1 : 1
    pendingWheelScale = {
      clientX: event.clientX,
      clientY: event.clientY,
      delta: (pendingWheelScale?.delta ?? 0) + direction * SCALE_STEP,
    }
    applyWheelScaleOnFrame.schedule()
  }

  function startPan(event: PointerEvent): void {
    const body = refs.bodyRef
    if (!body || !imageReady() || event.button !== 0 || event.isPrimary === false) return
    event.preventDefault()
    body.setPointerCapture(event.pointerId)
    setPanStart({
      pointerID: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      scrollLeft: body.scrollLeft,
      scrollTop: body.scrollTop,
    })
  }

  function movePan(event: PointerEvent): void {
    const body = refs.bodyRef
    const start = panStart()
    if (!body || !start || start.pointerID !== event.pointerId) return
    body.scrollLeft = start.scrollLeft - (event.clientX - start.x)
    body.scrollTop = start.scrollTop - (event.clientY - start.y)
  }

  function stopPan(event: PointerEvent): void {
    const body = refs.bodyRef
    const start = panStart()
    if (!body || !start || start.pointerID !== event.pointerId) return
    body.releasePointerCapture(event.pointerId)
    setPanStart(null)
  }

  return {
    refs, resource, previewSource, linkedView, setLinkedView, imageSize, setImageSize, setImageFailed,
    imageUnavailable, imageReady, dimensionFormat, copyInFlight, downloadInFlight, downloadFailure, copyFeedback,
    panStart, scaleLabel, stageStyle, bindBody, measureLoadedImage, saveView, changeImage, setFitScale,
    setWidthScale, setOriginalScale, updateScale, rotateImage, imageCopyStatusText, copyPreviewImage,
    downloadPreviewImage, retryPreview, navigateImages, startPan, movePan, stopPan,
  }
}
