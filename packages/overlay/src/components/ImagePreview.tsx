import { onCleanup, Show } from "solid-js"
import { closeImagePreview, imagePreviewState } from "../services/image-preview"
import { formatErrorDetails } from "../utils/error-details"
import { t } from "../utils/i18n"
import { Dialog } from "./ui/Dialog"
import { Button } from "./ui/Button"
import { ContextMenu } from "./ui/ContextMenu"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"
import { Feedback } from "./ui/Feedback"
import { topLayerPortalMount } from "../utils/top-layer"
import { createImagePreviewModel, SCALE_STEP } from "./image-preview-model"

export { PreviewableImage } from "./image-preview-model"

export function ImagePreviewHost() {
  const {
    refs, resource, previewSource, linkedView, setLinkedView, imageSize, setImageSize, setImageFailed,
    imageUnavailable, imageReady, dimensionFormat, copyInFlight, downloadInFlight, downloadFailure, copyFeedback,
    panStart, scaleLabel, stageStyle, bindBody, measureLoadedImage, saveView, changeImage, setFitScale,
    setWidthScale, setOriginalScale, updateScale, rotateImage, imageCopyStatusText, copyPreviewImage,
    downloadPreviewImage, retryPreview, navigateImages, startPan, movePan, stopPan,
  } = createImagePreviewModel()

  function ImageActionItems({ menu }: { menu: Pick<typeof ContextMenu, "Item" | "Separator"> }) {
    return (
      <>
        <menu.Item disabled={copyInFlight()} closeOnSelect onSelect={() => void copyPreviewImage()}>
          <Icon name="copy" size="compact" />
          <span>{t("image_preview.copy_image")}</span>
        </menu.Item>
        <menu.Separator />
        <menu.Item disabled={!imageReady()} closeOnSelect onSelect={() => rotateImage(-90)}>
          <Icon name="rotate-left" size="compact" />
          <span>{t("image_preview.rotate_left")}</span>
        </menu.Item>
        <menu.Item disabled={!imageReady()} closeOnSelect onSelect={() => rotateImage(90)}>
          <Icon name="rotate-right" size="compact" />
          <span>{t("image_preview.rotate_right")}</span>
        </menu.Item>
        <menu.Separator />
        <menu.Item disabled={!imageReady()} closeOnSelect onSelect={setWidthScale}>
          <Icon name="panel-right" size="compact" />
          <span>{t("image_preview.fit_width")}</span>
        </menu.Item>
        <menu.Item disabled={!imageReady()} closeOnSelect onSelect={setFitScale}>
          <Icon name="maximize" size="compact" />
          <span>{t("image_preview.fit_image")}</span>
        </menu.Item>
        <menu.Item disabled={!imageReady()} closeOnSelect onSelect={setOriginalScale}>
          <span class="image-preview-dialog__menu-ratio" aria-hidden="true">1:1</span>
          <span>{t("image_preview.original_size")}</span>
        </menu.Item>
      </>
    )
  }

  return (
    <Dialog
      id="imagePreviewDialog"
      ref={(dialog) => {
        dialog.addEventListener("keydown", navigateImages)
        onCleanup(() => dialog.removeEventListener("keydown", navigateImages))
      }}
      class="image-preview-dialog"
      overlayClass="image-preview-dialog__overlay"
      formClass="image-preview-dialog__form"
      headerClass="image-preview-dialog__header"
      open={imagePreviewState().open}
      returnFocusTarget={imagePreviewState().returnFocusTarget}
      onFocusRestored={imagePreviewState().onFocusRestored}
      title={imagePreviewState().label || imagePreviewState().alt || t("image_preview.title")}
      onClose={closeImagePreview}
      wider
      draggable={false}
      headerActions={
        <>
          <Show when={imageReady()}>
            <span class="image-preview-dialog__dimensions">
              {t("image_preview.dimensions", {
                width: dimensionFormat().format(imageSize().width),
                height: dimensionFormat().format(imageSize().height),
              })}
            </span>
          </Show>
          <Show when={imagePreviewState().items.length > 1}>
            <div class="image-preview-dialog__navigation">
              <Button type="button" class="image-preview-dialog__header-action" data-chrome="icon-action"
                size="icon" variant="ghost" tone="neutral" aria-keyshortcuts="ArrowLeft"
                title={t("image_preview.previous")} aria-label={t("image_preview.previous")}
                aria-disabled={imagePreviewState().index === 0} onClick={() => changeImage(-1)}>
                <Icon name="chevron" class="image-preview-dialog__previous" />
              </Button>
              <span role="status" aria-atomic="true">
                {t("image_preview.position", {
                  current: dimensionFormat().format(imagePreviewState().index + 1),
                  total: dimensionFormat().format(imagePreviewState().items.length),
                })}
              </span>
              <Button type="button" class="image-preview-dialog__header-action" data-chrome="icon-action"
                size="icon" variant="ghost" tone="neutral" aria-keyshortcuts="ArrowRight"
                title={t("image_preview.next")} aria-label={t("image_preview.next")}
                aria-disabled={imagePreviewState().index + 1 === imagePreviewState().items.length} onClick={() => changeImage(1)}>
                <Icon name="chevron" />
              </Button>
            </div>
          </Show>
          <DropdownMenu.Root placement="bottom-end">
            <DropdownMenu.Trigger
              as={Button}
              class="image-preview-dialog__header-action"
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-chrome="icon-action"
              title={t("image_preview.actions")}
              aria-label={t("image_preview.actions")}
              ref={(element) => { refs.actionsTriggerRef = element }}
            >
              <Icon name="more-horizontal" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal mount={topLayerPortalMount(refs.actionsTriggerRef)}>
              <DropdownMenu.Content class="image-preview-dialog__menu">
                <ImageActionItems menu={DropdownMenu} />
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <Button
            class="image-preview-dialog__header-action"
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="icon-action"
            title={t(downloadInFlight() ? "file.downloading" : "file.download")}
            aria-label={t(downloadInFlight() ? "file.downloading" : "file.download")}
            disabled={!previewSource()}
            aria-disabled={downloadInFlight() || undefined}
            aria-busy={downloadInFlight() || undefined}
            ref={(element) => { refs.downloadButtonRef = element }}
            onClick={() => {
              if (!downloadInFlight()) void downloadPreviewImage()
            }}
          >
            <Icon name="download" />
          </Button>
          <Button
            class="image-preview-dialog__header-action"
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="icon-action"
            title={t("common.close")}
            aria-label={t("common.close")}
            onClick={closeImagePreview}
          >
            <Icon name="close" />
          </Button>
        </>
      }
    >
      <Show when={downloadFailure()}>
        {(failure) => (
          <Feedback
            class="image-preview-dialog__download-failure"
            tone="error"
            title={t("file.download_failed")}
            details={formatErrorDetails(failure().cause)}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                aria-disabled={downloadInFlight() || undefined}
                aria-busy={downloadInFlight() || undefined}
                aria-label={`${t("file.retry_download")}: ${imagePreviewState().alt || t("image_preview.title")}`}
                ref={(element) => { refs.downloadRetryRef = element }}
                onClick={() => {
                  if (!downloadInFlight()) void downloadPreviewImage()
                }}
              >
                {t(downloadInFlight() ? "common.retrying" : "file.retry_download")}
              </Button>
            }
          >
            {imagePreviewState().alt || t("image_preview.title")}
          </Feedback>
        )}
      </Show>
      <div class="image-preview-dialog__viewport">
        <div
          class="image-preview-dialog__body"
          data-panning={panStart() ? "true" : "false"}
          ref={(element) => {
            bindBody(element)
          }}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={stopPan}
          onPointerCancel={stopPan}
        >
        <div class="image-preview-dialog__stage" style={stageStyle()}>
          <ContextMenu.Root>
            <ContextMenu.Trigger as="div" class="image-preview-dialog__image-menu-target">
              <Show when={resource.loading && !resource.error}>
                <div role="status">{t("common.loading")}</div>
              </Show>
              <div class="image-preview-dialog__image-frame"
                data-unavailable={!previewSource() || imageUnavailable() ? "true" : undefined}>
              <img
                class="image-preview-dialog__image"
                src={previewSource() || undefined}
                alt={imagePreviewState().alt}
                ref={(element) => {
                  refs.imageRef = element
                }}
                onLoad={(event) => {
                  if (previewSource() && event.currentTarget.getAttribute("src") === previewSource())
                    measureLoadedImage(event.currentTarget)
                }}
                onError={(event) => {
                  if (previewSource() && event.currentTarget.getAttribute("src") === previewSource()) {
                    setImageFailed(true)
                    setImageSize({ width: 0, height: 0 })
                  }
                }}
              />
              </div>
              <Show when={imageUnavailable()}>
                <Feedback
                  class="image-preview-dialog__failure"
                  tone="error"
                  title={t("image_preview.load_failed")}
                  details={resource.error ? formatErrorDetails(resource.error) : undefined}
                  actions={
                    <Show when={imagePreviewState().resourceUrl && resource.error}>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        aria-disabled={resource.loading || undefined}
                        aria-busy={resource.loading || undefined}
                        aria-label={`${t("file.retry_preview")}: ${imagePreviewState().alt || t("image_preview.title")}`}
                        onClick={(event) => {
                          if (!resource.loading) void retryPreview(event)
                        }}
                      >
                        {t(resource.loading ? "common.retrying" : "file.retry_preview")}
                      </Button>
                    </Show>
                  }
                >
                  {t("image_preview.load_failed_hint")}
                </Feedback>
              </Show>
            </ContextMenu.Trigger>
            <ContextMenu.Portal mount={refs.bodyRef}>
              <ContextMenu.Content
                class="image-preview-dialog__menu"
                onPointerDown={(event) => event.stopPropagation()}
              >
                <ImageActionItems menu={ContextMenu} />
              </ContextMenu.Content>
            </ContextMenu.Portal>
          </ContextMenu.Root>
        </div>
        </div>
        <Show when={copyFeedback()}>
          {(feedback) => (
            <span
              class="image-preview-dialog__copy-status"
              data-ui="image-copy-toast"
              data-status={feedback().tone}
              role={feedback().tone === "error" ? "alert" : "status"}
              aria-live={feedback().tone === "error" ? "assertive" : "polite"}
            >
              {imageCopyStatusText(feedback().key)}
            </span>
          )}
        </Show>
      </div>
      <div class="image-preview-dialog__zoom" role="toolbar" aria-label={t("image_preview.controls")}>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          data-chrome="icon-action"
          title={t("image_preview.zoom_out")}
          aria-disabled={!imageReady()}
          aria-label={t("image_preview.zoom_out")}
          onClick={() => updateScale(-SCALE_STEP)}
        >
          <Icon name="minimize" />
        </Button>
        <span class="image-preview-dialog__scale" role="status" aria-label={t("image_preview.current_zoom")}>
          {imageReady() ? scaleLabel() : "—"}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          data-chrome="icon-action"
          title={t("image_preview.zoom_in")}
          aria-disabled={!imageReady()}
          aria-label={t("image_preview.zoom_in")}
          onClick={() => updateScale(SCALE_STEP)}
        >
          <Icon name="plus" />
        </Button>
        <Show when={imagePreviewState().items.length > 1}>
          <Button type="button" class="image-preview-dialog__link" size="sm" variant="ghost" tone="neutral"
            aria-pressed={Boolean(linkedView())}
            aria-disabled={!imageReady() && !linkedView()}
            title={t("image_preview.link_views_hint")}
            onClick={() => setLinkedView(linkedView() ? undefined : saveView())}>
            <Icon name="channel-link" size="compact" />
            {t("image_preview.link_views")}
          </Button>
        </Show>
      </div>
    </Dialog>
  )
}
