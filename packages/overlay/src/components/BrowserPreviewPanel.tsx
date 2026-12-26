import { createNativeTransitions } from "./BrowserPreviewPanel.commands"
import { For, Match, Show, Switch } from "solid-js"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { guardNativeFormEnter, isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import { BrowserLiveCanvas, BrowserLiveChrome } from "./BrowserDockLive"
import { BrowserExtensionCard } from "./BrowserExtensionCard"
import { BrowserDevToolsDrawer } from "./BrowserDevToolsDrawer"
import {
  WEB_EMBED_VIEWPORT_PRESETS, WEB_EMBED_ZOOM_MAX, WEB_EMBED_ZOOM_MIN, WEB_EMBED_ZOOM_STEP,
  type WebEmbedViewportPresetID,
} from "../utils/browser-viewport"
import { Icon } from "./ui/Icon"
import { PreviewableImage } from "./ImagePreview"
import { Button } from "./ui/Button"
import { SegmentedControl } from "./ui/SegmentedControl"
import { TextField } from "./ui/TextField"
import { Feedback } from "./ui/Feedback"
import {
  createBrowserPreviewPanelController, type BrowserPreviewPanelController,
} from "./BrowserPreviewPanel.controller"
import { evidenceStatusLabel, viewportLabel } from "./BrowserPreviewPanel.format"
import { type BrowserPreviewPanelProps } from "./BrowserPreviewPanel.contract"

export type { BrowserPreviewPanelProps } from "./BrowserPreviewPanel.contract"

export function BrowserPreviewPanel(props: BrowserPreviewPanelProps) {
  const transitions = createNativeTransitions()
  if (!props.targetRead) return <BrowserPreviewSurface {...props} transitions={transitions} />
  // Use the same stable scope object as the backend read. Polls keep the
  // current navigation, while a new selection disposes history and probes.
  return <Show when={props.targetRead.scope() ?? true} keyed>
    {(scope) => <BrowserPreviewSurface {...props} transitions={transitions}
      taskID={() => scope === true ? undefined : scope.taskID} />}
  </Show>
}

function BrowserPreviewSurface(props: BrowserPreviewPanelProps & { transitions: ReturnType<typeof createNativeTransitions> }) {
  const {
    browser: {
      nativePreviewError, nativePreviewCleanupError, nativePreviewSyncing, nodeSelectionEnabled, panelActive,
      isLive, currentTarget, targetLoading, canRetryTarget, retryTarget, targetUrl, addressDraft,
      setAddressDraft, addressDirty, setAddressDirty, addressSubmitting, addressExternalOpening, setAddressFeedback,
      addressFeedback, browserMenuOpen, modeMenuOpen, browserMenuError, targetMode, dockMode,
      nativeBrowserName, extension, extensionReady, isRealBrowser, realTabs, realSetupMethod,
      viewportBarOpen, setViewportBarOpen, live, bookmarks, updateBookmarks, viewportPreset,
      viewportRotated, resolvedSize, shownViewport, commitDimension, rotateViewport, switchEngine,
      attachAgent, connectRealBrowser, connectNativeRemoteBrowser, cancelLiveConnection,
      retryLiveConnection, fallbackToIsolated, fallbackToExtensionSetup, dismissLiveError,
      webZoomFactor, activePorts, quickUrlEntries, selectViewportPreset, adjustWebZoom, resetWebZoom,
    },
    preview: {
      webZoomPercentLabel, webEmbedHostMode, activeWebPreviewUrl, refetchWebProbe, acceptedWebProbe, webCardUrlCopy,
      currentLatestEvidenceError, nativePreviewScope, evidenceForDisplay, stageKind, currentCaptureImage,
      currentCaptureImageError,
    },
    navigation: {
      unsent, setUnsent, applyGuestNodeComment, nativePreviewNavigationReady, bindNativePreviewElement,
      clearNodeSelection, canNavigateBack, canNavigateForward, navigatePreview, displayedAddress,
      chromeUrlCopy, addressNavigationSupported, addressExternalOpenSupported, addressActionBusy,
      addressInputSupported, addressNavigationReady, addressInputAvailable, addressNavigationAvailable,
      addressExternalOpenAvailable, readAddressInput, requestAddressNavigation, openExternalUrl, openModeMenu,
      openBrowserMenu,
    },
    refs,
  }: BrowserPreviewPanelController = createBrowserPreviewPanelController(props, props.transitions)

  const modePillLabel = () => {
    const mode = dockMode()
    if (mode === "real") return t("browser_extension.real")
    if (mode === "isolated") return t("browser_extension.isolated")
    return t(webEmbedHostMode() ? "browser_preview.mode.embed_short" : "browser_preview.engine.native")
  }

  const modePillState = () => {
    if (isLive() && live.error() && !live.state()) return "error"
    if (isLive() && live.opening()) return "connecting"
    if (isLive() && live.state()) return "connected"
    if (dockMode() === "real" && extensionReady()) return "ready"
    return "idle"
  }
  return (
    <section
      ref={refs.panelElement}
      class="browser-preview-panel"
      aria-label={t("browser_preview.title")}
      data-active={String(panelActive())}
    >
      <div class="browser-preview-command-surface">
        <Show when={nativePreviewCleanupError()}>
          {(error) => (
            <code
              class="browser-preview-native-cleanup-error"
              data-status="failed"
              data-ui="browser-preview-native-cleanup-error"
              role="alert"
            >
              {error()}
            </code>
          )}
        </Show>
        <Show when={unsent()}>
          {(draft) => (
            <div class="browser-preview-native-cleanup-error">
              <span role="alert">{t("browser_preview.live.chat_unavailable")}</span>
              <textarea aria-label={t("browser_preview.comment.label")} value={draft().comment}
                onInput={event => setUnsent({ ...draft(), comment: event.currentTarget.value })} />
              <Button type="button" variant="outline" tone="accent" size="sm" onClick={() => applyGuestNodeComment(draft().selection, draft().comment)}>
                {t("browser_preview.comment.send")}
              </Button>
              <Button type="button" variant="ghost" tone="neutral" size="sm" onClick={() => clearNodeSelection()}>{t("common.cancel")}</Button>
            </div>
          )}
        </Show>
        <Show when={browserMenuError()}>
          {(error) => (
            <code
              class="browser-preview-native-cleanup-error"
              data-status="failed"
              data-ui="browser-preview-menu-error"
              role="alert"
            >
              {error()}
            </code>
          )}
        </Show>
        <Show when={chromeUrlCopy.failure()}>
          {(failure) => (
            <Feedback tone="error" details={failure().details}>
              {failure().message}
            </Feedback>
          )}
        </Show>
        <div class="browser-preview-chrome" data-ui="browser-preview-chrome">
          <div class="browser-preview-browser-controls" data-ui="browser-preview-navigation-controls">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="browser-preview-back"
              title={t("browser_preview.navigation.back_title")}
              aria-label={t("browser_preview.navigation.back_title")}
              disabled={!canNavigateBack()}
              onClick={() => navigatePreview("back")}
            >
              <Icon name="nav-back" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="browser-preview-forward"
              title={t("browser_preview.navigation.forward_title")}
              aria-label={t("browser_preview.navigation.forward_title")}
              disabled={!canNavigateForward()}
              onClick={() => navigatePreview("forward")}
            >
              <Icon name="nav-forward" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="browser-preview-reload"
              title={t("browser_preview.navigation.reload_title")}
              aria-label={t("browser_preview.navigation.reload_title")}
              disabled={isLive() ? !live.state() : !nativePreviewNavigationReady() && !(webEmbedHostMode() && Boolean(activeWebPreviewUrl()))}
              onClick={() => navigatePreview("reload")}
            >
              <Icon name="refresh" />
            </Button>
          </div>

          <form
            class="browser-preview-address-form"
            data-ui="browser-preview-address-form"
            onSubmit={(event) => {
              event.preventDefault()
              const raw = addressDraft().trim()
              if (!raw || addressActionBusy()) return
              if (!addressNavigationSupported()) {
                setAddressFeedback({ key: "use_external" })
                return
              }
              const url = readAddressInput(raw)
              if (url) requestAddressNavigation(url)
            }}
          >
            <TextField.Root
              class="browser-preview-address-field"
              size="sm"
              disabled={!addressInputSupported()}
              invalid={Boolean(addressFeedback() && addressFeedback()?.key !== "use_external")}
            >
              <TextField.Input
                ref={refs.addressInput}
                class="browser-preview-address-input"
                data-ui="browser-preview-address-input"
                type="text"
                inputmode="url"
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                disabled={!addressInputSupported()}
                readOnly={addressActionBusy()}
                aria-busy={addressActionBusy() || undefined}
                placeholder={t(addressNavigationSupported() ? "browser_preview.address.placeholder" : "browser_preview.address.external_placeholder")}
                aria-label={t("browser_preview.address.label")}
                value={addressDraft()}
                onKeyDown={(event) => {
                  if (isPlainEscapeKey(event) && (addressDirty() || addressFeedback())) {
                    event.preventDefault()
                    event.stopPropagation()
                    setAddressFeedback(undefined)
                    setAddressDirty(false)
                    setAddressDraft(displayedAddress())
                  } else if (isFormSubmitShortcut(event, false) && !addressNavigationSupported()) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  } else {
                    guardNativeFormEnter(event)
                  }
                }}
                onInput={(event) => {
                  if (addressActionBusy()) return
                  setAddressFeedback(undefined)
                  setAddressDirty(true)
                  setAddressDraft(event.currentTarget.value)
                }}
                onBlur={() => {
                  if (!addressDirty()) return
                  if (addressDraft().trim() === displayedAddress()) setAddressDirty(false)
                }}
              />
            </TextField.Root>
            <Button
              type="submit"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="browser-preview-address-submit"
              disabled={!addressNavigationReady() || !addressDraft().trim()}
              aria-disabled={addressActionBusy() || undefined}
              aria-busy={addressSubmitting() || undefined}
              title={t("browser_preview.address.navigate")}
              aria-label={t("browser_preview.address.navigate")}
            >
              <Show when={!addressSubmitting()} fallback={<span class="card__spinner" aria-hidden="true" />}>
                <Icon name="nav-forward" />
              </Show>
            </Button>
          </form>

          <div class="browser-preview-chrome-actions" data-ui="browser-preview-chrome-actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              class="browser-mode-pill"
              data-ui="browser-preview-mode-trigger"
              data-mode={dockMode()}
              data-state={modePillState()}
              aria-label={t("browser_preview.mode.label")}
              title={t("browser_preview.mode.label")}
              aria-haspopup="menu"
              aria-expanded={modeMenuOpen()}
              onClick={(event) => void openModeMenu(event.currentTarget)}
            >
              <span class="browser-mode-pill__dot" aria-hidden="true" />
              <span class="browser-mode-pill__label">{modePillLabel()}</span>
              <Icon name="chevron-down" size="compact" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              class="browser-preview-more-button"
              data-ui="browser-preview-more-trigger"
              title={t("browser_preview.more")}
              aria-label={t("browser_preview.more")}
              aria-haspopup="menu"
              aria-expanded={browserMenuOpen()}
              onClick={(event) => void openBrowserMenu(event.currentTarget)}
            >
              <Icon name="more-vertical" />
            </Button>
          </div>
        </div>
        <Show when={live.agent()}>
          {(agent) => <Button type="button" size="sm" tone="neutral" variant="outline" data-ui="browser-preview-agent-session-banner"
            title={agent().title || agent().url} onClick={() => attachAgent(agent())}>
            {t("browser_preview.live.view_agent")}
          </Button>}
        </Show>
        <Show when={bookmarks().length > 0 && (stageKind() === "empty" || stageKind() === "web-iframe")}>
          <div class="browser-live-row browser-bookmarks" data-ui="browser-preview-bookmarks-bar">
            <For each={bookmarks()}>
              {(item) => <div class="browser-live-tab">
                <button type="button" title={item.url} onClick={() => requestAddressNavigation(item.url)}>{item.title}</button>
                <button type="button" aria-label={t("browser_preview.bookmark.delete", { title: item.title })}
                  onClick={() => updateBookmarks(item.url, true)}><Icon name="close" size="compact" /></button>
              </div>}
            </For>
          </div>
        </Show>
        <Show when={isLive() && (live.state() || live.capture())}>
          <BrowserLiveChrome
            live={live}
            hasConversation={live.belongsToConversation()}
            isExtension={targetMode() === "extension"}
            realTabs={realTabs()}
            viewportBarOpen={viewportBarOpen()}
            onToggleViewportBar={() => setViewportBarOpen((open) => !open)}
            onDisconnect={() => live.disconnect()}
          />
        </Show>
        <Switch>
          <Match when={addressFeedback()?.key === "use_external"}>
            <div class="browser-preview-address-guidance" role="status">
              {t("browser_preview.address.use_external")}
            </div>
          </Match>
          <Match when={addressFeedback()}>
            {(feedback) => (
              <Feedback tone="error" details={feedback().diagnostic}>
                {t(`browser_preview.address.${feedback().key}`)}
              </Feedback>
            )}
          </Match>
        </Switch>
        <Show when={targetLoading()}>
          <div class="browser-preview-progress" data-ui="browser-preview-progress" />
        </Show>
      </div>

      <Show when={viewportBarOpen() && (stageKind() === "web-iframe" || (isLive() && live.state()))}>
        <div class="browser-preview-viewport-bar" data-ui="browser-preview-viewport-bar">
          <SegmentedControl<WebEmbedViewportPresetID | "custom">
            size="sm"
            value={viewportPreset()}
            ariaLabel={t("browser_preview.viewport.label")}
            options={WEB_EMBED_VIEWPORT_PRESETS.map((preset) => {
              const native = preset.id === "responsive" && isRealBrowser()
              return {
                value: preset.id,
                label: native ? t("browser_extension.native_viewport") : preset.shortLabel || t(preset.labelKey),
                title: native ? t("browser_extension.native_viewport_title") : t(preset.labelKey),
              }
            })}
            onChange={(value) => { if (value !== "custom") selectViewportPreset(value) }}
          />
          <div class="browser-preview-viewport-bar__tools">
            <Show when={isLive() || resolvedSize().widthPx !== null}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="browser-preview-rotate"
                aria-pressed={viewportRotated()}
                title={t("browser_preview.viewport.rotate")}
                aria-label={t("browser_preview.viewport.rotate")}
                onClick={rotateViewport}
              >
                <Icon name="rotate-right" size="compact" />
              </Button>

            </Show>
            <div class="browser-viewport-custom">
              <For each={["width", "height"] as const}>
                {(dimension) => <>
                  <Show when={dimension === "height"}><span aria-hidden="true">×</span></Show>
                  <TextField.Root size="sm" class="browser-viewport-custom__field">
                    <TextField.Input type="number" step="1" spellcheck={false} autocomplete="off" data-ui={`browser-viewport-custom-${dimension}`}
                      aria-label={t(dimension === "width" ? "browser_preview.viewport.width" : "browser_preview.viewport.height")}
                      value={shownViewport()[dimension]}
                      onKeyDown={(event) => {
                        if (isPlainEscapeKey(event)) {
                          event.preventDefault()
                          event.stopPropagation()
                          event.currentTarget.value = String(shownViewport()[dimension])
                          event.currentTarget.blur()
                          return
                        }
                        if (!isFormSubmitShortcut(event, false)) return
                        event.preventDefault()
                        event.currentTarget.blur()
                      }}
                      onBlur={(event) => commitDimension(event.currentTarget, dimension)}
                    />
                  </TextField.Root>
                </>}
              </For>
            </div>
            <Show when={!isLive()}>
              <div class="browser-preview-web-zoom" data-ui="browser-preview-web-zoom">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="browser-preview-zoom-out"
                  disabled={webZoomFactor() <= WEB_EMBED_ZOOM_MIN}
                  title={t("browser_preview.zoom.out_title")}
                  aria-label={t("browser_preview.zoom.out_title")}
                  onClick={() => adjustWebZoom(-WEB_EMBED_ZOOM_STEP)}
                >
                  <Icon name="zoom-out" size="compact" />
                </Button>
                <button
                  type="button"
                  class="browser-preview-web-zoom__value"
                  data-ui="browser-preview-zoom-reset"
                  disabled={webZoomFactor() === 1}
                  title={t("browser_preview.zoom.reset_title")}
                  aria-label={t("browser_preview.zoom.reset_title")}
                  onClick={resetWebZoom}
                >
                  {webZoomPercentLabel()}
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="browser-preview-zoom-in"
                  disabled={webZoomFactor() >= WEB_EMBED_ZOOM_MAX}
                  title={t("browser_preview.zoom.in_title")}
                  aria-label={t("browser_preview.zoom.in_title")}
                  onClick={() => adjustWebZoom(WEB_EMBED_ZOOM_STEP)}
                >
                  <Icon name="zoom-in" size="compact" />
                </Button>
              </div>
            </Show>
          </div>
        </div>
      </Show>
      <div class="browser-preview-stage" ref={refs.stageElement}>
        <Switch
          fallback={
            <div class="browser-preview-new-tab" data-status="missing" data-ui="browser-preview-new-tab">
              <Show when={isLive() || webEmbedHostMode() || activePorts().length > 0}>
                <div class="right-dock-panel-empty">
                  <span class="right-dock-panel-empty__icon" aria-hidden="true">
                    <Icon name="web-search" size="medium" />
                  </span>
                  <strong>{t("right_dock.tool.browser")}</strong>
                  <p>{t("browser_preview.web.empty_hint")}</p>
                  <div class="browser-preview-quick-urls" data-ui="browser-preview-quick-urls">
                    <For each={quickUrlEntries()}>
                      {(entry) => (
                        <button
                          type="button"
                          class="browser-preview-quick-url-chip"
                          data-ui="browser-preview-quick-url"
                          data-live-port={entry.live ? "true" : undefined}
                          data-recent={entry.recent ? "true" : undefined}
                          title={entry.url}
                          onClick={() => requestAddressNavigation(entry.url)}
                        >
                          <Show when={entry.live} fallback={<Icon name={entry.recent ? "rewind" : "web-search"} size="compact" />}>
                            <span class="local-server-dot" aria-hidden="true" />
                          </Show>
                          <span>{entry.url.replace(/^https?:\/\//, "")}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
            </div>
          }
        >
          <Match when={stageKind() === "extension"}>
            <BrowserExtensionCard
              variant="dock"
              hideHeader
              initialMethod={realSetupMethod()}
              monitor={extension}
              onConnect={connectRealBrowser}
              onConnectNative={() => connectNativeRemoteBrowser()}
              onConnectTab={(id) => connectRealBrowser(id)}
              onFallbackIsolated={fallbackToIsolated}
            />
          </Match>
          <Match when={stageKind() === "live-connecting"}>
            <div class="browser-live-state-card" data-status="loading" data-ui="browser-live-connecting" role="status" aria-live="polite">
              <span class="card__spinner" aria-hidden="true" />
              <strong>
                {isRealBrowser()
                  ? t("browser_preview.live.connecting_real", { browser: nativeBrowserName() })
                  : t("browser_preview.live.connecting_isolated")}
              </strong>
              <Show when={targetMode() === "remote_debugging"}>
                <p>{t("browser_preview.live.allow_prompt_hint", { browser: nativeBrowserName() })}</p>
              </Show>
              <div class="browser-live-state-card__actions">
                <Button type="button" size="sm" variant="outline" tone="neutral" data-ui="browser-live-cancel-btn" onClick={cancelLiveConnection}>
                  {t("common.cancel")}
                </Button>
                <Show when={isRealBrowser()}>
                  <Button type="button" size="sm" variant="ghost" tone="neutral" data-ui="browser-live-connecting-fallback-btn" onClick={fallbackToIsolated}>
                    {t("browser_extension.fallback_isolated")}
                  </Button>
                </Show>
              </div>
            </div>
          </Match>
          <Match when={stageKind() === "live-error"}>
            <div class="browser-live-state-card" data-status="failed" data-ui="browser-live-error" role="alert">
              <Icon name="status-failed" size="medium" />
              <strong>
                {t(isRealBrowser() ? "browser_preview.live.error_real_title" : "browser_preview.live.error_isolated_title")}
              </strong>
              <code class="browser-live-state-card__detail">{live.error()}</code>
              <div class="browser-live-state-card__actions">
                <Button type="button" size="sm" variant="solid" tone="accent" data-ui="browser-live-retry-btn" onClick={retryLiveConnection}>
                  <Icon name="refresh" size="compact" />
                  {t("browser_preview.live.retry_connect")}
                </Button>
                <Show when={isRealBrowser()}>
                  <Button type="button" size="sm" variant="outline" tone="neutral" data-ui="browser-live-error-fallback-isolated" onClick={fallbackToIsolated}>
                    {t("browser_extension.fallback_isolated")}
                  </Button>
                </Show>
                <Show when={targetMode() === "remote_debugging"}>
                  <Button type="button" size="sm" variant="outline" tone="neutral" data-ui="browser-live-error-fallback-plugin" onClick={fallbackToExtensionSetup}>
                    {t("browser_preview.live.use_plugin")}
                  </Button>
                </Show>
                <Button type="button" size="sm" variant="ghost" tone="neutral" data-ui="browser-live-error-dismiss" onClick={dismissLiveError}>
                  {t("browser_preview.live.back_setup")}
                </Button>
              </div>
            </div>
          </Match>
          <Match when={stageKind() === "live"}>
            <BrowserLiveCanvas live={live} />
          </Match>
          <Match when={stageKind() === "target-failed"}>
            <div class="browser-preview-empty browser-preview-target-read" data-status="failed" data-ui="browser-preview-target-failed">
              <Feedback
                class="browser-preview-target-feedback"
                tone="error"
                details={currentTarget()?.diagnostics.join("\n") ?? formatErrorDetails(props.targetRead?.failure()?.cause)}
                actions={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    tone="neutral"
                    aria-disabled={targetLoading() || undefined}
                    aria-busy={targetLoading() || undefined}
                    onBlur={(event) => {
                      if (canRetryTarget() && refs.retryFocus?.button === event.currentTarget) refs.retryFocus.owned = false
                    }}
                    onClick={(event) => void retryTarget(event.currentTarget)}
                  >
                    {t(targetLoading() ? "common.retrying" : "common.retry")}
                  </Button>
                }
              >
                {t(currentTarget() ? "browser_preview.empty.failed" : "browser_preview.target_read_failed")}
                <Show when={currentTarget()?.url}>{(url) => <code>{url()}</code>}</Show>
              </Feedback>
            </div>
          </Match>
          <Match when={stageKind() === "target-loading"}>
            <div class="browser-preview-empty" data-status="loading" role="status" aria-live="polite">
              <span class="card__spinner" />
              <p>{t("browser_preview.loading")}</p>
            </div>
          </Match>
          <Match when={stageKind() === "evidence-loading"}>
            <div class="browser-preview-empty" data-status="loading" data-ui="browser-preview-evidence-loading">
              <span class="card__spinner" aria-hidden="true" />
              <p>{t("browser_preview.empty.evidence_loading")}</p>
            </div>
          </Match>
          <Match when={stageKind() === "evidence-load-failed"}>
            <div class="browser-preview-empty" data-status="failed" data-ui="browser-preview-evidence-load-failed">
              <Icon name="status-failed" size="medium" />
              <p>{t("browser_preview.empty.evidence_failed")}</p>
              <code>{currentLatestEvidenceError()?.evidenceID}</code>
              <code>{currentLatestEvidenceError()?.message}</code>
            </div>
          </Match>
          <Match when={stageKind() === "native-error"}>
            <div class="browser-preview-empty" data-status="failed" data-ui="browser-preview-native-error">
              <Icon name="status-failed" size="medium" />
              <p>{t("browser_preview.empty.native_failed")}</p>
              <Show when={targetUrl()}>{(url) => <code>{url()}</code>}</Show>
              <code>{nativePreviewError()}</code>
            </div>
          </Match>
          <Match when={stageKind() === "web-loading"}>
            <div class="browser-preview-empty" data-status="loading" data-ui="browser-preview-web-loading" role="status" aria-live="polite">
              <span class="card__spinner" aria-hidden="true" />
              <p>{t("browser_preview.web.loading")}</p>
            </div>
          </Match>
          <Match when={stageKind() === "web-iframe"}>
            <Show when={acceptedWebProbe()}>
              {(probe) => {
                const zoomed = () => webZoomFactor() !== 1
                return (
                  <section
                    class="browser-preview-live browser-preview-web-live"
                    data-ui="browser-preview-web-iframe"
                    data-viewport-preset={viewportPreset()}
                    data-rotated={viewportRotated() ? "true" : undefined}
                  >
                    <div
                      class="browser-preview-web-frame-canvas"
                      data-constrained={resolvedSize().widthPx !== null ? "true" : undefined}
                    >
                      <div
                        class="browser-preview-web-frame-shell"
                        data-constrained={resolvedSize().widthPx !== null ? "true" : undefined}
                        style={{
                          ...(resolvedSize().widthPx !== null
                            ? { "--browser-viewport-width": `${resolvedSize().widthPx}px` }
                            : {}),
                          ...(viewportPreset() === "custom" ? { width: `${resolvedSize().widthPx}px`, height: `${resolvedSize().heightPx}px` } : {}),
                          ...(zoomed() ? { "--browser-viewport-zoom": String(webZoomFactor()) } : {}),
                        }}
                      >
                        <iframe
                          class="browser-preview-web-iframe"
                          data-zoomed={zoomed() ? "true" : undefined}
                          title={probe().title || probe().finalUrl}
                          src={probe().finalUrl}
                          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                          referrerPolicy="no-referrer-when-downgrade"
                        />
                      </div>
                    </div>
                  </section>
                )
              }}
            </Show>
          </Match>
          <Match when={stageKind() === "web-card"}>
            <Show when={acceptedWebProbe()}>
              {(probe) => {
                const isUnreachable = () => probe().blockReason === "unreachable"
                const hostLabel = () => {
                  try {
                    return new URL(probe().finalUrl).host
                  } catch {
                    return probe().finalUrl
                  }
                }
                return (
                  <div class="browser-preview-web-card-wrap" data-ui="browser-preview-web-card" data-reason={probe().blockReason ?? "blocked"}>
                    <article class="browser-preview-web-card">
                      <header class="browser-preview-web-card__header">
                        <span class="browser-preview-web-card__icon" aria-hidden="true">
                          <Icon name="web-search" size="medium" />
                        </span>
                        <div class="browser-preview-web-card__identity">
                          <strong>{probe().title || hostLabel()}</strong>
                          <span class="browser-preview-web-card__host">{hostLabel()}</span>
                        </div>
                      </header>
                      <Show when={probe().description}>
                        {(desc) => <p class="browser-preview-web-card__description">{desc()}</p>}
                      </Show>
                      <p class="browser-preview-web-card__reason">
                        {t(isUnreachable() ? "browser_preview.web.unreachable_body" : "browser_preview.web.blocked_body")}
                      </p>
                      <Show when={probe().detail}>
                        {(detail) => <code class="browser-preview-web-card__detail">{detail()}</code>}
                      </Show>
                      <div class="browser-preview-web-card__actions">
                        <Button
                          type="button"
                          variant="solid"
                          size="sm"
                          tone="accent"
                          data-ui="browser-preview-open-live"
                          onClick={() => switchEngine("live", probe().finalUrl)}
                        >
                          {t("browser_preview.live.open")}
                        </Button>
                        <Button type="button" variant="outline" size="sm" tone="neutral"
                          data-ui="browser-preview-web-open-new-tab"
                          disabled={!addressExternalOpenSupported()}
                          aria-disabled={addressActionBusy() || undefined}
                          aria-busy={addressExternalOpening() || undefined}
                          onClick={() => void openExternalUrl(probe().finalUrl)}
                        >
                          <Icon name="open-external" size="compact" />
                          <span>{t("browser_preview.web.open_new_tab")}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          aria-disabled={webCardUrlCopy.pending() || undefined}
                          aria-busy={webCardUrlCopy.pending() || undefined}
                          onClick={() => void webCardUrlCopy.copy()}
                        >
                          <Icon name={webCardUrlCopy.copied() ? "check" : "copy"} size="compact" />
                          <span>{t("browser_preview.web.copy_url")}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          onClick={() => void refetchWebProbe()}
                        >
                          <Icon name="refresh" size="compact" />
                          <span>{t("common.retry")}</span>
                        </Button>
                      </div>
                    </article>
                  </div>
                )
              }}
            </Show>
          </Match>
          <Match when={stageKind() === "unavailable"}>
            <div class="right-dock-panel-empty browser-preview-availability" data-ui="browser-preview-unavailable">
              <span class="right-dock-panel-empty__icon" aria-hidden="true">
                <Icon name="web-search" size="medium" />
              </span>
              <strong>{t("browser_preview.empty.unavailable_title")}</strong>
              <p>{t("browser_preview.empty.unavailable_body")}</p>
            </div>
          </Match>
          <Match when={stageKind() === "evidence"}>
            <Show when={evidenceForDisplay()}>
              {(evidence) => (
                <section
                  class="browser-preview-evidence"
                  data-status={currentCaptureImageError() ? "failed" : evidence().status}
                  data-ui="browser-preview-evidence"
                >
                  <div class="browser-preview-evidence-header">
                    <Icon
                      name={
                        !currentCaptureImageError() && evidence().status === "passed"
                          ? "status-completed"
                          : "status-failed"
                      }
                      size="medium"
                    />
                    <span>
                      {currentCaptureImageError()
                        ? t("browser_preview.evidence.image_failed")
                        : evidenceStatusLabel(evidence().status)}
                    </span>
                    <Show when={evidence().id}>{(id) => <code>{id()}</code>}</Show>
                  </div>
                  <p>{evidence().summary}</p>
                  <Show when={currentCaptureImage()}>
                    {(image) => (
                      <PreviewableImage
                        src={image().url}
                        resourceUrl={image().resourceUrl}
                        alt={evidence().summary}
                        triggerClass="browser-preview-evidence-shot"
                        imageClass="browser-preview-evidence-image"
                        imageDataUI="browser-preview-screenshot"
                        imageAttributes={{
                          "data-evidence-id": image().evidenceID,
                          decoding: "async",
                        }}
                      />
                    )}
                  </Show>
                  <Show when={currentCaptureImageError()}>
                    {(error) => (
                      <code data-ui="browser-preview-capture-image-error" data-status="failed">
                        {error()}
                      </code>
                    )}
                  </Show>
                  <dl class="browser-preview-evidence-facts">
                    <div>
                      <dt>{t("browser_preview.viewport.label")}</dt>
                      <dd>{viewportLabel(evidence().viewportID)}</dd>
                    </div>
                  </dl>
                  <For each={evidence().diagnostics}>{(item) => <code>{item}</code>}</For>
                </section>
              )}
            </Show>
          </Match>
          <Match when={stageKind() === "native-preview"}>
            <Show when={nativePreviewScope()}>
              <section
                class="browser-preview-live"
                data-ui="browser-preview-live"
                data-status={nativePreviewSyncing() ? "loading" : "ready"}
                data-target-id={currentTarget()?.id}
              >
                <div class="browser-preview-native-frame">
                  <div
                    ref={bindNativePreviewElement}
                    class="browser-preview-native-surface"
                    data-ui="browser-preview-native-surface"
                    data-selecting={nodeSelectionEnabled() ? "true" : undefined}
                    role="application"
                    aria-label={t("browser_preview.title")}
                  >
                    <Show when={nativePreviewSyncing()}>
                      <span class="card__spinner" aria-hidden="true" />
                    </Show>
                  </div>
                  {/* The selection highlight box and comment panel are injected
                      as DOM overlays INSIDE the native child webview (see main.rs
                      guest runtime), so the live preview stays visible while the
                      user comments. The host no longer renders its own popover. */}
                </div>
              </section>
            </Show>
          </Match>
        </Switch>
      </div>
      <Show when={stageKind() === "live" && live.devtools.open()}>
        <BrowserDevToolsDrawer tools={live.devtools} />
      </Show>
    </section>
  )
}
