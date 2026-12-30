import { createNativeTransitions } from "./BrowserPreviewPanel.commands"
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { computeBrowserPreviewFitMode } from "./BrowserPreviewPanel.controls"
import { t } from "../utils/i18n"
import { zoomIntent } from "../services/theme"
import { guardNativeFormEnter, isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import { BrowserLiveChrome } from "./BrowserDockLive"
import { BrowserDevToolsDrawer } from "./BrowserDevToolsDrawer"
import {
  WEB_EMBED_VIEWPORT_PRESETS, WEB_EMBED_ZOOM_MAX, WEB_EMBED_ZOOM_MIN, WEB_EMBED_ZOOM_STEP,
  type WebEmbedViewportPresetID,
} from "../utils/browser-viewport"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { SegmentedControl } from "./ui/SegmentedControl"
import { SelectField } from "./ui/SelectField"
import { TextField } from "./ui/TextField"
import { Feedback } from "./ui/Feedback"
import { createBrowserPreviewPanelController, type BrowserPreviewPanelController } from "./BrowserPreviewPanel.controller"
import { type BrowserPreviewPanelProps } from "./BrowserPreviewPanel.contract"
import { renderBrowserStage } from "./BrowserPreviewPanel.stage"
import { evidenceStatusLabel, viewportLabel } from "./BrowserPreviewPanel.format"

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
  const model: BrowserPreviewPanelController = createBrowserPreviewPanelController(props, props.transitions)
  const {
    browser: {
      nativePreviewCleanupError, panelActive, isLive, targetLoading, addressDraft, setAddressDraft, addressDirty,
      setAddressDirty, addressSubmitting, setAddressFeedback, addressFeedback, browserMenuOpen, modeMenuOpen,
      browserMenuError, targetMode, dockMode, extensionReady, isRealBrowser, realTabs, viewportBarOpen,
      setViewportBarOpen, live, bookmarks, updateBookmarks, viewportPreset, viewportRotated, resolvedSize,
      shownViewport, commitDimension, rotateViewport, attachAgent, disconnectLive, webZoomFactor, selectViewportPreset,
      adjustWebZoom, resetWebZoom,
    },
    preview: {
      webZoomPercentLabel, webEmbedHostMode, activeWebPreviewUrl, stageKind, evidencePicker,
    },
    navigation: {
      unsent, setUnsent, applyGuestNodeComment, nativePreviewNavigationReady, clearNodeSelection, canNavigateBack,
      canNavigateForward, navigatePreview, embedFrameDiverged, displayedAddress, chromeUrlCopy,
      addressNavigationSupported, addressExternalOpenSupported, addressActionBusy, addressInputSupported,
      addressNavigationAvailable, requestAddressNavigation, openExternalUrl, openModeMenu, openBrowserMenu,
    },
    refs,
  } = model

  const evidenceOptions = createMemo(() => evidencePicker.choices().map((item) => {
    const viewport = viewportLabel(item.viewportID)
    const value = item.selectionKey
    if (item.operationKind === "preview-capture") return { value, label: t("browser_preview.evidence.capture", { viewport }) }
    return {
      value,
      label: t("browser_preview.evidence.comparison", { viewport, state: item.stateID, region: item.regionID }),
      description: t("browser_preview.evidence.revision", {
        revision: item.targetRevision, status: evidenceStatusLabel(item.status),
      }),
    }
  }))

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
  const handleDisconnect = () => {
    const ownedFocus = Boolean(
      refs.panelElement &&
      document.activeElement instanceof Node &&
      refs.panelElement.contains(document.activeElement),
    )
    disconnectLive()
    if (ownedFocus) recoverAddressFocus()
  }
  const recoverAddressFocus = () => {
    queueMicrotask(() => {
      if (!panelActive() || live.state() || live.opening()) return
      const active = document.activeElement
      if (active && active !== document.body && active !== document.documentElement) return
      const input = refs.addressInput
      if (input?.isConnected && !input.disabled) input.focus({ preventScroll: true })
    })
  }

  const removeBookmarkWithFocusRecovery = (url: string, index: number, trigger: HTMLButtonElement) => {
    const hadFocus = document.activeElement === trigger
    updateBookmarks(url, true)
    if (!hadFocus) return
    queueMicrotask(() => {
      const active = document.activeElement
      const lostFocus =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        !active.isConnected
      if (!lostFocus) return
      const remaining = refs.panelElement?.querySelectorAll<HTMLButtonElement>(
        '[data-ui="browser-preview-bookmarks-bar"] .browser-live-tab > button:first-child:not(:disabled)',
      )
      if (remaining && remaining.length > 0) {
        const nextIndex = Math.min(index, remaining.length - 1)
        const target = remaining[nextIndex]
        if (target?.isConnected) {
          target.focus({ preventScroll: true })
          return
        }
      }
      recoverAddressFocus()
    })
  }

  const focusSiblingWebZoomControl = (trigger: HTMLButtonElement) => {
    const container = trigger.closest<HTMLElement>('[data-ui="browser-preview-web-zoom"]')
    queueMicrotask(() => {
      if (!trigger.disabled) return
      const active = document.activeElement
      if (
        active &&
        active !== document.body &&
        active !== document.documentElement &&
        active !== trigger &&
        active.isConnected
      ) {
        return
      }
      const fallback =
        container?.querySelector<HTMLElement>('[data-ui="browser-preview-zoom-in"]:not(:disabled)') ??
        container?.querySelector<HTMLElement>('[data-ui="browser-preview-zoom-out"]:not(:disabled)')
      if (fallback?.isConnected && fallback.getClientRects().length > 0) {
        fallback.focus({ preventScroll: true })
      }
    })
  }

  const [panelHeight, setPanelHeight] = createSignal(0)
  const [panelNode, setPanelNode] = createSignal<HTMLElement | undefined>()
  createEffect(() => {
    const node = panelNode()
    if (!node) {
      setPanelHeight(0)
      return
    }
    const measure = () => setPanelHeight(Math.round(node.clientHeight))
    measure()
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure)
    observer?.observe(node)
    onCleanup(() => observer?.disconnect())
  })
  const fitLayout = createMemo(() =>
    computeBrowserPreviewFitMode({
      panelHeightPx: panelHeight(),
      hasEvidenceSelection: Boolean(evidencePicker.selected()),
      fixedWidthPx: resolvedSize().widthPx,
      stageKind: stageKind(),
      hasLiveState: Boolean(live.state()),
    }),
  )

  return (
    <section
      ref={(el) => {
        refs.panelElement = el
        setPanelNode(el)
      }}
      class="browser-preview-panel"
      aria-label={t("browser_preview.title")}
      data-active={String(panelActive())}
      data-fit-mode={fitLayout().fitMode ? "true" : undefined}
      data-compact-chrome={fitLayout().compactChrome ? "true" : undefined}
      onKeyDown={(event) => {
        if (!panelActive() || isLive() || !webEmbedHostMode() || stageKind() !== "web-iframe") return
        const intent = zoomIntent(event)
        if (!intent) return
        event.preventDefault()
        event.stopPropagation()
        if (intent === "reset") {
          const active = document.activeElement
          resetWebZoom()
          if (active instanceof HTMLButtonElement && active.getAttribute("data-ui") === "browser-preview-zoom-reset") {
            focusSiblingWebZoomControl(active)
          }
        } else {
          adjustWebZoom(intent === "in" ? WEB_EMBED_ZOOM_STEP : -WEB_EMBED_ZOOM_STEP)
        }
      }}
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
        <Show when={evidenceOptions().length}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            tone="neutral"
            aria-expanded={Boolean(evidencePicker.selected())}
            onClick={() => evidencePicker.selectEvidence(evidencePicker.selected() ? undefined : evidenceOptions()[0].value)}
          >
            <Icon name={evidencePicker.selected() ? "nav-back" : "file-image"} size="compact" />
            {evidencePicker.selected() ? t("browser_preview.evidence.back")
              : t("browser_preview.evidence.view", { count: evidenceOptions().length })}
          </Button>
        </Show>
        <Show when={evidencePicker.selected()}>
          {(item) => (
            <SelectField
              options={evidenceOptions()}
              value={item().selectionKey}
              ariaLabel={t("browser_preview.evidence.choose")}
              onChange={evidencePicker.selectEvidence}
            />
          )}
        </Show>
        <Show when={!evidencePicker.selected()}>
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
              onClick={(event) => {
                const trigger = event.currentTarget
                const hadFocus = document.activeElement === trigger
                const chrome = trigger.closest<HTMLElement>('[data-ui="browser-preview-chrome"]')
                navigatePreview("back")
                if (!hadFocus) return
                queueMicrotask(() => {
                  if (!trigger.disabled) return
                  const active = document.activeElement
                  if (active && active !== document.body && active !== trigger && active.isConnected) return
                  const fallback =
                    chrome?.querySelector<HTMLElement>('[data-ui="browser-preview-forward"]:enabled') ??
                    chrome?.querySelector<HTMLElement>('[data-ui="browser-preview-address-form"] input:not(:disabled)')
                  if (fallback?.isConnected && fallback.getClientRects().length > 0) {
                    fallback.focus({ preventScroll: true })
                  }
                })
              }}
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
              onClick={(event) => {
                const trigger = event.currentTarget
                const hadFocus = document.activeElement === trigger
                const chrome = trigger.closest<HTMLElement>('[data-ui="browser-preview-chrome"]')
                navigatePreview("forward")
                if (!hadFocus) return
                queueMicrotask(() => {
                  if (!trigger.disabled) return
                  const active = document.activeElement
                  if (active && active !== document.body && active !== trigger && active.isConnected) return
                  const fallback =
                    chrome?.querySelector<HTMLElement>('[data-ui="browser-preview-back"]:enabled') ??
                    chrome?.querySelector<HTMLElement>('[data-ui="browser-preview-address-form"] input:not(:disabled)')
                  if (fallback?.isConnected && fallback.getClientRects().length > 0) {
                    fallback.focus({ preventScroll: true })
                  }
                })
              }}
            >
              <Icon name="nav-forward" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="browser-preview-reload"
              title={t(
                webEmbedHostMode() && embedFrameDiverged()
                  ? "browser_preview.navigation.reload_start_title"
                  : "browser_preview.navigation.reload_title",
              )}
              aria-label={t(
                webEmbedHostMode() && embedFrameDiverged()
                  ? "browser_preview.navigation.reload_start_title"
                  : "browser_preview.navigation.reload_title",
              )}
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
              requestAddressNavigation(addressDraft())
            }}
          >
            <TextField.Root
              class="browser-preview-address-field"
              size="sm"
              disabled={!addressInputSupported()}
              invalid={Boolean(
                addressFeedback() &&
                addressFeedback()?.key !== "use_external" &&
                addressFeedback()?.key !== "not_connected",
              )}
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
                  } else if (isFormSubmitShortcut(event, false) && !addressNavigationAvailable()) {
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
              disabled={!addressNavigationAvailable() || !addressDraft().trim()}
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
              {(item, index) => <div class="browser-live-tab">
                <button type="button" title={item.url} disabled={!addressNavigationAvailable()} onClick={() => requestAddressNavigation(item.url)}>{item.title}</button>
                <button type="button" aria-label={t("browser_preview.bookmark.delete", { title: item.title })}
                  onClick={(event) => removeBookmarkWithFocusRecovery(item.url, index(), event.currentTarget)}><Icon name="close" size="compact" /></button>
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
            onDisconnect={handleDisconnect}
            onFinalClose={recoverAddressFocus}
          />
        </Show>
        <Show when={webEmbedHostMode() && embedFrameDiverged() && stageKind() === "web-iframe"}>
          <div
            class="browser-preview-address-guidance"
            data-ui="browser-preview-embed-diverged"
            role="status"
            title={t("browser_preview.embed.navigated_in_frame")}
          >
            {t("browser_preview.embed.navigated_in_frame")}
          </div>
        </Show>
        <Switch>
          <Match when={addressFeedback()?.key === "use_external"}>
            <div
              class="browser-preview-address-guidance browser-preview-address-guidance--action"
              data-ui="browser-preview-use-external-guidance"
              role="status"
            >
              <span class="browser-preview-address-guidance__text">{t("browser_preview.address.use_external")}</span>
              <Show when={addressExternalOpenSupported() && (addressDraft().trim() || displayedAddress())}>
                {(url) => (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    data-ui="browser-preview-guidance-open-external"
                    onClick={() => void openExternalUrl(url())}
                  >
                    {t("browser_preview.web.open_new_tab")}
                  </Button>
                )}
              </Show>
            </div>
          </Match>
          <Match when={addressFeedback()?.key === "not_connected"}>
            <div class="browser-preview-address-guidance" role="status">
              {t("browser_preview.address.not_connected")}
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
        </Show>
        <Show when={targetLoading()}>
          <div class="browser-preview-progress" data-ui="browser-preview-progress" />
        </Show>
      </div>

      <Show when={!evidencePicker.selected() && viewportBarOpen() && (stageKind() === "web-iframe" || (isLive() && live.state()))}>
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
                  onClick={(event) => {
                    const trigger = event.currentTarget
                    const hadFocus = document.activeElement === trigger
                    resetWebZoom()
                    if (hadFocus) focusSiblingWebZoomControl(trigger)
                  }}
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
      {renderBrowserStage(model, props)}
      <Show when={stageKind() === "live" && live.devtools.open()}>
        <BrowserDevToolsDrawer tools={live.devtools} />
      </Show>
    </section>
  )
}
