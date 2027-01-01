import { Disclosure } from "./ui/Disclosure"
import { createEffect, createMemo, For, Match, on, onCleanup, Show, Switch } from "solid-js"
import { feedbackText, t } from "../utils/i18n"
import { webCardReasonMessageKey, type ComparisonImageRole } from "../services/browser-preview"
import { formatErrorDetails } from "../utils/error-details"
import { BrowserLiveCanvas } from "./BrowserDockLive"
import { BrowserExtensionCard } from "./BrowserExtensionCard"
import { Icon } from "./ui/Icon"
import { PreviewableImage } from "./ImagePreview"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { SegmentedControl } from "./ui/SegmentedControl"
import { type BrowserPreviewPanelController } from "./BrowserPreviewPanel.controller"
import { evidenceStatusLabel, viewportLabel } from "./BrowserPreviewPanel.format"
import { type BrowserPreviewPanelProps } from "./BrowserPreviewPanel.contract"

export function renderBrowserStage(model: BrowserPreviewPanelController, props: BrowserPreviewPanelProps) {
  const {
    browser: {
      nativePreviewError, nativePreviewSyncing, nodeSelectionEnabled, isLive, currentTarget, targetLoading,
      canRetryTarget, retryTarget, targetUrl, addressExternalOpening, targetMode, nativeBrowserName, extension,
      isRealBrowser, realSetupMethod, live, viewportPreset, viewportRotated, resolvedSize, switchEngine, selectDockMode,
      connectRealBrowser, connectNativeRemoteBrowser, cancelLiveConnection, retryLiveConnection, fallbackToIsolated,
      fallbackToExtensionSetup, dismissLiveError, webZoomFactor, activePorts, quickUrlEntries,
    },
    preview: {
      webEmbedHostMode, refetchWebProbe, acceptedWebProbe, webCardUrlCopy, currentLatestEvidenceError,
      nativePreviewScope, evidenceForDisplay, stageKind, evidencePicker, loadedImage, imageError, imageLoading,
    },
    navigation: {
      bindNativePreviewElement, addressExternalOpenSupported, addressActionBusy, addressNavigationAvailable,
      requestAddressNavigation, openExternalUrl, handleWebEmbedIframeLoad,
    },
    refs,
  } = model
  const comparison = () => {
    const item = evidencePicker.selected()
    return item?.operationKind === "reference-comparison" ? item : undefined
  }
  const imageLabels = createMemo<Record<ComparisonImageRole, string>>(() => ({
    source: t("browser_preview.evidence.baseline"),
    implementation: t("browser_preview.evidence.candidate"),
    "side-by-side": t("browser_preview.evidence.side_by_side"),
    diff: t("browser_preview.evidence.diff"),
  }))
  let stageNode: HTMLDivElement | undefined
  let retryFocusOwned = false
  let retryFocusEpoch = 0
  let releaseTimer: ReturnType<typeof setTimeout> | undefined
  const clearReleaseTimer = () => {
    if (releaseTimer !== undefined) {
      clearTimeout(releaseTimer)
      releaseTimer = undefined
    }
  }
  onCleanup(clearReleaseTimer)
  let webCardRetryFocusOwned = false
  let webCardRetryEpoch = 0
  const handleWebCardRetryClick = () => {
    webCardRetryFocusOwned = true
    webCardRetryEpoch += 1
    void refetchWebProbe()
  }
  const handleLiveRetryClick = () => {
    clearReleaseTimer()
    retryFocusOwned = true
    retryFocusEpoch += 1
    retryLiveConnection()
  }
  const handleStageFocusOut = (event: FocusEvent) => {
    if (!retryFocusOwned && !webCardRetryFocusOwned) return
    const next = event.relatedTarget
    if (next instanceof Node && stageNode?.contains(next)) return
    if (next instanceof HTMLElement && next !== document.body && next !== document.documentElement) {
      clearReleaseTimer()
      retryFocusOwned = false
      webCardRetryFocusOwned = false
    }
  }
  createEffect(
    on(
      () => [stageKind(), acceptedWebProbe()] as const,
      ([kind, probe]) => {
        if (!webCardRetryFocusOwned) return
        const epoch = webCardRetryEpoch
        if (kind === "web-loading") return
        if (kind === "web-card" && probe) {
          queueMicrotask(() => {
            if (!webCardRetryFocusOwned || webCardRetryEpoch !== epoch || stageKind() !== "web-card") return
            webCardRetryFocusOwned = false
            const active = document.activeElement
            if (
              active &&
              active !== document.body &&
              active !== document.documentElement &&
              active.isConnected &&
              !stageNode?.contains(active)
            ) {
              return
            }
            const retryBtn = stageNode?.querySelector<HTMLButtonElement>('[data-ui="browser-web-card-retry-btn"]')
            if (retryBtn?.isConnected) retryBtn.focus({ preventScroll: true })
          })
          return
        }
        webCardRetryFocusOwned = false
      },
    ),
  )
  createEffect(
    on(
      stageKind,
      (kind) => {
        if (!retryFocusOwned) return
        const epoch = retryFocusEpoch
        if (kind === "live-connecting") {
          clearReleaseTimer()
          queueMicrotask(() => {
            if (!retryFocusOwned || retryFocusEpoch !== epoch || stageKind() !== "live-connecting") return
            const active = document.activeElement
            if (
              active &&
              active !== document.body &&
              active !== document.documentElement &&
              active.isConnected &&
              !stageNode?.contains(active)
            ) {
              retryFocusOwned = false
              return
            }
            const cancelBtn = stageNode?.querySelector<HTMLButtonElement>('[data-ui="browser-live-cancel-btn"]')
            if (cancelBtn?.isConnected) cancelBtn.focus({ preventScroll: true })
          })
          return
        }
        if (kind === "live-error") {
          clearReleaseTimer()
          queueMicrotask(() => {
            if (!retryFocusOwned || retryFocusEpoch !== epoch || stageKind() !== "live-error") return
            retryFocusOwned = false
            const active = document.activeElement
            if (
              active &&
              active !== document.body &&
              active !== document.documentElement &&
              active.isConnected &&
              !stageNode?.contains(active)
            ) {
              return
            }
            const retryBtn = stageNode?.querySelector<HTMLButtonElement>('[data-ui="browser-live-retry-btn"]')
            if (retryBtn?.isConnected) retryBtn.focus({ preventScroll: true })
          })
          return
        }
        if (kind === "live") {
          clearReleaseTimer()
          retryFocusOwned = false
          return
        }
        // `BrowserDockLive.navigate` clears `openingMode` in `finally` one
        // promise turn before `enqueue`'s `catch` writes `error`, transiently
        // visiting `"empty"` / `"extension"`. Defer releasing ownership past
        // the current microtask queue so an immediate failure transition back
        // to `"live-error"` restores focus to the Retry button, while genuine
        // disconnects still release ownership cleanly.
        clearReleaseTimer()
        releaseTimer = setTimeout(() => {
          releaseTimer = undefined
          if (!retryFocusOwned || retryFocusEpoch !== epoch) return
          const settled = stageKind()
          if (settled !== "live-connecting" && settled !== "live-error") {
            retryFocusOwned = false
          }
        }, 0)
      },
      { defer: true },
    ),
  )
  return (
    <div
      class="browser-preview-stage"
      ref={(el) => {
        stageNode = el
        refs.stageElement = el
      }}
      onFocusOut={handleStageFocusOut}
    >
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
                        disabled={!addressNavigationAvailable()}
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
        <Match when={stageKind() === "live-error" && live.failureKind() === "mission-draft"}>
          <div class="browser-live-state-card" role="status">
            <p>{live.failureSummary()}</p>
            <div class="browser-live-state-card__actions">
              <Button type="button" size="sm" variant="solid" tone="accent"
                onClick={() => selectDockMode("embed", model.browser.addressDraft())}>
                {t(webEmbedHostMode() ? "browser_preview.mode.embed_short" : "browser_preview.engine.native")}
              </Button>
              <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={dismissLiveError}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        </Match>
        <Match when={stageKind() === "live-error"}>
          <div class="browser-live-state-card" data-status="failed" data-ui="browser-live-error" role="alert">
            <Icon name="status-failed" size="medium" />
            <strong>
              {t(isRealBrowser() ? "browser_preview.live.error_real_title" : "browser_preview.live.error_isolated_title")}
            </strong>
            <Show when={live.error()}>
              {(detail) => (
                <Disclosure.Root>
                  <Disclosure.Trigger>{t("common.details")}</Disclosure.Trigger>
                  <Disclosure.Content>
                    <code class="browser-live-state-card__detail" style={{ display: "block", "white-space": "pre-wrap" }}>
                      {detail()}
                    </code>
                  </Disclosure.Content>
                </Disclosure.Root>
              )}
            </Show>
            <div class="browser-live-state-card__actions">
              <Button type="button" size="sm" variant="solid" tone="accent" data-ui="browser-live-retry-btn" onClick={handleLiveRetryClick}>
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
            <code>{currentLatestEvidenceError()?.scope.choice.evidenceID}</code>
            <code>{feedbackText(currentLatestEvidenceError()?.message)}</code>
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
                        "--browser-viewport-width": resolvedSize().widthPx === null ? undefined : `${resolvedSize().widthPx}px`,
                        "--browser-viewport-height": resolvedSize().heightPx === null ? undefined : `${resolvedSize().heightPx}px`,
                        "--browser-viewport-zoom": String(webZoomFactor()),
                      }}
                    >
                      <iframe
                        class="browser-preview-web-iframe"
                        data-zoomed={zoomed() ? "true" : undefined}
                        title={probe().title || probe().finalUrl}
                        src={probe().finalUrl}
                        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                        referrerPolicy="no-referrer-when-downgrade"
                        onLoad={(event) => handleWebEmbedIframeLoad(event.currentTarget)}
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
              const selfOrigin = () => probe().blockReason === "self-origin"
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
                        <strong>{probe().title?.trim() || hostLabel()}</strong>
                        <Show when={Boolean(probe().title?.trim() && probe().title!.trim() !== hostLabel())}>
                          <span class="browser-preview-web-card__host">{hostLabel()}</span>
                        </Show>
                      </div>
                    </header>
                    <Show when={probe().description}>
                      {(desc) => <p class="browser-preview-web-card__description">{desc()}</p>}
                    </Show>
                    <p class="browser-preview-web-card__reason">
                      {t(webCardReasonMessageKey(probe().blockReason, webEmbedHostMode()))}
                    </p>
                    <Show
                      when={
                        probe().detail &&
                        !(
                          selfOrigin() &&
                          /^refusing to probe the opencorvus server origin\.?$/i.test(probe().detail!.trim())
                        )
                      }
                    >
                      {(detail) => (
                        <Disclosure.Root>
                          <Disclosure.Trigger>{t("common.details")}</Disclosure.Trigger>
                          <Disclosure.Content>
                            <code class="browser-preview-web-card__detail">{probe().detail}</code>
                          </Disclosure.Content>
                        </Disclosure.Root>
                      )}
                    </Show>
                    <div class="browser-preview-web-card__actions">
                      <Show when={!selfOrigin()}>
                        <Button
                          type="button"
                          variant="solid"
                          size="sm"
                          tone="accent"
                          data-ui="browser-preview-open-live"
                          onClick={() => selectDockMode("isolated", probe().finalUrl)}
                        >
                          {t("browser_preview.live.open")}
                        </Button>
                      </Show>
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
                      <Show when={!selfOrigin()}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          data-ui="browser-web-card-retry-btn"
                          onClick={handleWebCardRetryClick}
                        >
                          <Icon name="refresh" size="compact" />
                          <span>{t("common.retry")}</span>
                        </Button>
                      </Show>
                    </div>
                  </article>
                </div>
              )
            }}
          </Show>
        </Match>
        <Match when={stageKind() === "evidence"}>
          <Show when={evidenceForDisplay()}>
            {(evidence) => (
              <section
                class="browser-preview-evidence"
                data-status={evidence().status}
                data-ui="browser-preview-evidence"
              >
                <div class="browser-preview-evidence-header">
                  <Icon
                    name={evidence().status === "passed" ? "status-completed" : "status-failed"}
                    size="medium"
                  />
                  <span>{evidenceStatusLabel(evidence().status)}</span>
                  <code>{evidence().id}</code>
                </div>
                <Show when={comparison()}>
                  {(item) => <>
                    <p>{t("browser_preview.evidence.scope", {
                      revision: item().targetRevision, state: item().stateID, region: item().regionID,
                    })}</p>
                    <SegmentedControl<ComparisonImageRole>
                      size="sm"
                      ariaLabel={t("browser_preview.evidence.image_role")}
                      value={evidencePicker.imageRole()}
                      options={(["source", "implementation", "side-by-side", "diff"] as const).map((value) =>
                        ({ value, label: imageLabels()[value] }))}
                      onChange={evidencePicker.setImageRole}
                    />
                  </>}
                </Show>
                <Show when={imageLoading()}><p role="status">{t("common.loading")}</p></Show>
                <Show when={loadedImage()}>
                  {(image) => (
                    <PreviewableImage
                      src={image().url}
                      resourceUrl={image().resourceUrl}
                      alt={comparison() ? `${imageLabels()[evidencePicker.imageRole()]} · ${evidence().summary}` : evidence().summary}
                      triggerClass="browser-preview-evidence-shot"
                      imageClass="browser-preview-evidence-image"
                      imageDataUI="browser-preview-screenshot"
                      imageAttributes={{
                        "data-evidence-id": image().request.evidenceID,
                        "data-image-role": image().request.role,
                        decoding: "async",
                      }}
                    />
                  )}
                </Show>
                <Show when={imageError()}>
                  {(error) => (
                    <Feedback tone="error" details={error().message}>
                      {comparison()
                        ? t("browser_preview.evidence.image_unavailable", { role: imageLabels()[evidencePicker.imageRole()] })
                        : t("browser_preview.evidence.image_failed")}
                    </Feedback>
                  )}
                </Show>
                <p>{evidence().summary}</p>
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
  )
}
