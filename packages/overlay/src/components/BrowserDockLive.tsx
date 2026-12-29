import { Key } from "@solid-primitives/keyed"
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { type BrowserOperatorInputAction } from "../services/browser"
import type { BrowserExtensionTabItem } from "../utils/browser-extension"
import { mapLiveCanvasPointToViewport, mapViewportRectToCanvas } from "../utils/browser-viewport"
import { localeTag, t } from "../utils/i18n"
import { isImeKeyboardEvent, isPlainEscapeKey } from "../utils/keyboard"
import { BrowserExtensionTabContent } from "./BrowserExtensionCard"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { displayedFrameDocument } from "../services/right-dock-controller"
import type { createDockBrowser } from "./BrowserDockLive.session"

export { createDockBrowser, type BrowserTargetMode } from "./BrowserDockLive.session"

type Dock = ReturnType<typeof createDockBrowser>

function dockStatus(live: Dock) {
  return live.error() ? "error" : live.frame() || live.ready() ? "connected" : "connecting"
}

const frameStatusLabel = {
  error: "browser.live.unavailable",
  connected: "browser_preview.live.connected",
  connecting: "browser.live.connecting",
} as const

function modifiers(event: MouseEvent | KeyboardEvent) {
  return (["Alt", "Control", "Meta", "Shift"] as const).filter((key) => event.getModifierState(key))
}

export function BrowserLiveCanvas(props: { live: Dock }) {
  const live = props.live
  const tools = live.devtools
  let image: HTMLImageElement | undefined
  const [imageRect, setImageRect] = createSignal<DOMRectReadOnly>()
  const hasFrame = createMemo(() => Boolean(live.frame()))
  createEffect(() => {
    if (!hasFrame() || !image) return
    const observer = new ResizeObserver(([entry]) => setImageRect(entry.contentRect))
    observer.observe(image)
    onCleanup(() => observer.disconnect())
  })
  const highlight = createMemo(() => {
    const frame = live.frame()
    const bounds = imageRect()
    const element = tools.element()
    const attachedNav = tools.elementNavigation()
    if (!bounds || !element || !frame || frame.tabId !== live.state()?.tabId || frame.url !== live.current()?.url ||
        (frame.navigation !== undefined && attachedNav !== undefined && frame.navigation !== attachedNav) ||
        !tools.open() || tools.tab() !== "elements") return
    const box = mapViewportRectToCanvas({ rect: element.rect, imageRect: bounds, viewportWidth: frame.width, viewportHeight: frame.height })
    if (box.width > 0 && box.height > 0) {
      const labelAllowance = 24
      const placement =
        box.top >= labelAllowance
          ? "above"
          : bounds.height - (box.top + box.height) >= labelAllowance
            ? "below"
            : "inside"
      return { ...box, selector: element.selector, placement }
    }
  })
  let pendingClick: Extract<BrowserOperatorInputAction, { kind: "click" }> | undefined
  let clickTimer: ReturnType<typeof setTimeout> | undefined
  let wheelTimer: ReturnType<typeof setTimeout> | undefined
  let wheel: Extract<BrowserOperatorInputAction, { kind: "wheel" }> | undefined
  let move: { x: number; y: number } | undefined
  let moving = false
  let down: { x: number; y: number } | undefined
  let dragging = false
  let pointerEpoch = 0
  type DocumentOwner = ReturnType<typeof live.frameDocument>
  let displayed: DocumentOwner
  let loadedFrame: ReturnType<typeof live.frame>
  let press: DocumentOwner
  let pointerOwner: DocumentOwner
  function sendPointer(action: BrowserOperatorInputAction) {
    const owner = pointerOwner
    if (owner && owner === live.frameDocument()) return live.input(action, owner.tabId, owner)
  }
  function clearPointer() {
    pointerEpoch++
    clearTimeout(clickTimer)
    clearTimeout(wheelTimer)
    pendingClick = clickTimer = wheelTimer = wheel = move = down = undefined
    pointerOwner = press = undefined
    dragging = moving = false
  }
  createEffect(() => {
    live.frameDocument()
    tools.inspectMode()
    onCleanup(clearPointer)
  })

  function displayedDocument() {
    if (!image) return
    const owner = displayedFrameDocument(live.frameDocument(), displayed, live.frame(), loadedFrame)
    if (owner) displayed = owner
    return owner
  }

  function point(event: MouseEvent) {
    const frame = live.frame()
    const owner = displayedDocument()
    if (!image || !frame || !owner) return
    pointerOwner = owner
    return mapLiveCanvasPointToViewport({
      clientX: event.clientX, clientY: event.clientY, imageRect: image.getBoundingClientRect(),
      viewportWidth: frame.width, viewportHeight: frame.height,
    })
  }
  function flushClick() {
    clearTimeout(clickTimer)
    if (pendingClick) void sendPointer(pendingClick)
    pendingClick = undefined
  }
  function click(event: MouseEvent) {
    const at = point(event)
    if (!at) return
    if (tools.inspectMode()) {
      void tools.inspect(at)
      return
    }
    if (event.detail === 2 && pendingClick) {
      clearTimeout(clickTimer)
      pendingClick = undefined
      void sendPointer({ kind: "dblclick", ...at })
      return
    }
    flushClick()
    pendingClick = { kind: "click", ...at, modifiers: modifiers(event) }
    clickTimer = setTimeout(flushClick, 240)
  }
  async function flushWheel() {
    const epoch = pointerEpoch
    const action = wheel
    wheel = undefined
    if (action) await sendPointer(action)
    if (pointerEpoch !== epoch) return
    wheelTimer = wheel ? setTimeout(flushWheel, 50) : undefined
  }
  function scroll(event: WheelEvent) {
    event.preventDefault()
    if (tools.inspectMode()) return
    const at = point(event)
    if (!at) return
    flushClick()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? live.frame()!.height : 1
    wheel = { ...at, kind: "wheel", deltaX: (wheel?.deltaX ?? 0) + event.deltaX * unit,
      deltaY: (wheel?.deltaY ?? 0) + event.deltaY * unit }
    wheelTimer ??= setTimeout(flushWheel, 50)
  }
  const inputDocument = createMemo(() =>
    live.state()?.ownership === "human" && !live.switchingOwnership() && !tools.inspectMode()
      ? live.frameDocument()
      : undefined,
  )
  let editor: HTMLTextAreaElement | undefined
  let composing: DocumentOwner
  function cancelComposition() {
    composing = undefined
    if (editor) editor.value = ""
  }
  function keydown(event: KeyboardEvent) {
    if (event.key === "Tab" || composing || isImeKeyboardEvent(event) || ["Control", "Meta", "Shift", "Alt", "Dead", "Process"].includes(event.key)) return
    const inspecting = tools.inspectMode()
    const owner = displayedDocument()
    if (!owner && !(inspecting && isPlainEscapeKey(event))) return
    event.preventDefault()
    event.stopPropagation()
    if (inspecting) {
      if (isPlainEscapeKey(event)) tools.togglePicker()
      return
    }
    if (!owner) return
    flushClick()
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== " ") {
      void live.input({ kind: "type", text: event.key }, owner.tabId, owner)
    } else {
      void live.input(
        { kind: "key", key: event.key === " " ? "Space" : event.key, modifiers: modifiers(event) },
        owner.tabId, owner,
      )
    }
  }
  async function sendMove() {
    const epoch = pointerEpoch
    moving = true
    try {
      while (move && pointerEpoch === epoch) {
        const at = move
        move = undefined
        await sendPointer({ kind: "move", ...at })
      }
    } finally {
      if (epoch === pointerEpoch) moving = false
    }
  }
  return (
    <div class="browser-live-canvas" data-ui="browser-live-canvas" tabIndex={0}
      data-inspecting={tools.inspectMode()}
      role="application" aria-label={t("browser_preview.live.canvas")}
      on:wheel={scroll} on:keydown={keydown}
      on:focus={() => editor?.focus({ preventScroll: true })}
      onPointerDown={(event) => {
        event.preventDefault()
        const focusTarget = editor ?? event.currentTarget
        focusTarget.focus({ preventScroll: true })
        const at = point(event)
        press = at ? pointerOwner : undefined
        if (!at || tools.inspectMode()) return
        if (event.button === 0) {
          down = at
          dragging = false
          event.currentTarget.setPointerCapture(event.pointerId)
        }
      }}
      onPointerMove={(event) => {
        if (tools.inspectMode()) return
        const at = point(event)
        if (!at || pendingClick) return
        if (down && !dragging && Math.hypot(at.x - down.x, at.y - down.y) > 4) {
          dragging = true
          void sendPointer({ kind: "mousedown", ...down })
        }
        if (!dragging && (down || live.state()?.ownership !== "human")) return
        move = at
        if (!moving) void sendMove()
      }}
      onPointerUp={(event) => {
        if (tools.inspectMode()) return
        const at = point(event)
        down = move = undefined
        if (at && dragging) void sendPointer({ kind: "mouseup", ...at })
        else if (at && event.button === 1 && press === pointerOwner) {
          void sendPointer({ kind: "click", button: "middle", ...at, modifiers: modifiers(event) })
        }
      }}
      onPointerCancel={() => {
        if (dragging && down) void sendPointer({ kind: "mouseup", ...down })
        clearPointer()
      }}
      onClick={(event) => {
        if (!dragging && press && press === live.frameDocument()) click(event)
        press = undefined
        dragging = false
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        if (tools.inspectMode()) return
        const at = point(event)
        if (at) void sendPointer({ kind: "click", button: "right", ...at, modifiers: modifiers(event) })
      }}
    >
      <Show when={inputDocument()} keyed>{(owner) => {
        let input: HTMLTextAreaElement
        window.addEventListener("blur", cancelComposition)
        onCleanup(() => {
          window.removeEventListener("blur", cancelComposition)
          if (editor === input) {
            cancelComposition()
            editor = undefined
          }
        })
        return (
          <textarea
            ref={(element) => {
              input = editor = element
              queueMicrotask(() => {
                if (element.isConnected && element.parentElement === element.ownerDocument.activeElement) {
                  element.focus({ preventScroll: true })
                }
              })
            }}
            aria-label={t("browser_preview.live.canvas")}
            tabIndex={-1}
            autocomplete="off"
            spellcheck={false}
            style={{ position: "absolute", left: "0", bottom: "0", width: "1px", height: "1px", opacity: 0, "pointer-events": "none" }}
            on:blur={cancelComposition}
            on:compositionstart={() => {
              if (editor === input && input.ownerDocument.activeElement === input && owner === displayedDocument()) {
                composing = owner
              }
            }}
            on:compositionend={(event) => {
              if (editor !== input || composing !== owner) return
              cancelComposition()
              if (!event.data || input.ownerDocument.activeElement !== input ||
                  owner !== inputDocument() || owner !== displayedDocument()) return
              flushClick()
              void live.input({ kind: "type", text: event.data }, owner.tabId, owner)
            }}
            onInput={(event) => {
              if (!composing) event.currentTarget.value = ""
            }}
          />
        )
      }}</Show>
      <Show when={live.frame()} fallback={
        <span>{t(frameStatusLabel[dockStatus(live)])}</span>
      }>
        {(frame) => <img ref={image} data-ui="browser-live-frame" draggable={false}
          onLoad={() => {
            loadedFrame = frame()
            displayed = live.frameDocument()
          }}
          alt={t("browser.live.frame_alt", { url: frame().url })}
          src={`data:${frame().mimeType};base64,${frame().dataBase64}`} />}
      </Show>
      <Show when={highlight()}>{(box) => (
        <div class="browser-inspect-box" data-ui="browser-live-inspect-highlight" aria-hidden="true"
          style={{ left: `${box().left}px`, top: `${box().top}px`, width: `${box().width}px`, height: `${box().height}px` }}>
          <span data-placement={box().placement}>{box().selector}</span>
        </div>
      )}</Show>
    </div>
  )
}

export function BrowserLiveChrome(props: {
  live: Dock
  hasConversation: boolean
  isExtension?: boolean
  realTabs?: BrowserExtensionTabItem[]
  viewportBarOpen?: boolean
  onToggleViewportBar?: () => void
  onDisconnect?: () => void
  onFinalClose?: () => void
}) {
  const live = props.live
  const tools = live.devtools
  const status = () => dockStatus(live)
  let tabsRowRef: HTMLDivElement | undefined
  const handleCloseTab = (tabId: string, origin: HTMLButtonElement) => {
    const ownedFocus =
      document.activeElement === origin ||
      Boolean(tabsRowRef?.contains(document.activeElement) && origin.closest('[data-ui="browser-live-tab"]')?.contains(document.activeElement))
    const finalClose = ownedFocus ? props.onFinalClose : undefined
    void live.closeTab(tabId, finalClose).then(() => {
      if (!ownedFocus) return
      queueMicrotask(() => {
        if (!tabsRowRef?.isConnected) return
        const active = document.activeElement
        if (active && active !== document.body && active !== document.documentElement) return
        const target =
          tabsRowRef.querySelector<HTMLButtonElement>('[data-ui="browser-live-tab"][data-active="true"] > button:first-child:not(:disabled)') ??
          tabsRowRef.querySelector<HTMLButtonElement>('[data-ui="browser-live-tab"] > button:first-child:not(:disabled)') ??
          tabsRowRef.querySelector<HTMLButtonElement>('[data-ui="browser-live-new-tab"]:not(:disabled)')
        target?.focus({ preventScroll: true })
      })
    })
  }
  return (
    <>
      <Show when={live.state()}>
        {(state) => (
          <>
            <div ref={tabsRowRef} class="browser-live-row browser-live-tabs" data-ui="browser-live-tabs">
              <Key each={state().tabs} by="tabId">
                {(tab) => (
                  <div class="browser-live-tab" data-ui="browser-live-tab" data-active={tab().active}>
                    <button type="button" title={tab().url} aria-pressed={tab().active} onClick={() => void live.select(tab().tabId)}>
                      {tab().title || (tab().url === "about:blank" ? t("right_dock.tab.new") : tab().url.replace(/^https?:\/\//, "").split("/")[0])}
                    </button>
                    <button type="button" data-ui="browser-live-tab-close"
                      title={t("browser_preview.live.close_tab", { title: tab().title || tab().url })}
                      aria-label={t("browser_preview.live.close_tab", { title: tab().title || tab().url })}
                      onClick={(event) => handleCloseTab(tab().tabId, event.currentTarget)}><Icon name="close" size="compact" /></button>
                  </div>
                )}
              </Key>
              <Button type="button" tone="neutral" variant="ghost" size="icon" data-ui="browser-live-new-tab"
                title={t("right_dock.tab.new")} aria-label={t("right_dock.tab.new")} onClick={() => void live.newTab()}>
                <Icon name="plus" size="compact" />
              </Button>
              <Show when={props.isExtension}>
                <DropdownMenu.Root placement="bottom-end" gutter={6} fitViewport
                  onOpenChange={(open) => { if (open) live.refreshRealTabs?.() }}>
                  <DropdownMenu.Trigger as={Button} type="button" tone="neutral" variant="ghost" size="icon"
                    data-ui="browser-live-attach-tab-trigger" aria-haspopup="menu"
                    title={t("browser_extension.attach_tab")} aria-label={t("browser_extension.attach_tab")}>
                    <Icon name="channel-link" size="compact" />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content class="browser-live-attach-menu" data-ui="browser-live-attach-tab-menu"
                      aria-label={t("browser_extension.attach_tab")}>
                      <Key each={props.realTabs ?? []} by="id" fallback={
                        <span class="browser-live-attach-empty" role="status">{t("browser_extension.attach_tab_empty")}</span>
                      }>
                        {(tab) => (
                          <DropdownMenu.Item data-ui="browser-live-attach-tab-option" data-browser-tab-id={tab().id}
                            textValue={tab().title} onSelect={() => void live.attachRealTab(tab().id)}>
                            <BrowserExtensionTabContent tab={tab()} />
                          </DropdownMenu.Item>
                        )}
                      </Key>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </Show>
            </div>
            <div class="browser-live-row browser-live-status" data-state={status()}>
              <span role="status">{t(`browser_preview.live.${status()}`)}</span>
              <span class="browser-preview-viewport-bar__badge">{t(state().ownership === "agent" ? "browser_preview.live.agent" : "browser_preview.live.human")}</span>
              <Show when={props.hasConversation}>
                <Button
                  type="button"
                  tone="neutral"
                  size="sm"
                  variant="ghost"
                  data-ui="browser-live-ownership-toggle"
                  aria-disabled={live.switchingOwnership() || undefined}
                  aria-busy={live.switchingOwnership() || undefined}
                  onClick={() => {
                    if (!live.switchingOwnership()) void live.ownership()
                  }}
                >
                  {t(state().ownership === "agent" ? "browser.live.takeover" : "browser.live.return")}
                </Button>
              </Show>
              <Button type="button" tone="neutral" size="icon" variant="ghost" data-ui="browser-live-inspect-toggle"
                aria-pressed={tools.inspectMode()} title={t("browser_devtools.pick")} aria-label={t("browser_devtools.pick")}
                onClick={tools.togglePicker}><Icon name="inspect" size="compact" /></Button>
              <Button type="button" tone="neutral" size="mini" variant="ghost" data-ui="browser-preview-devtools-toggle"
                aria-pressed={tools.open()} aria-label={t("browser_devtools.toggle")} title={t("browser_devtools.toggle")}
                onClick={tools.toggle}>
                <Icon name="terminal" size="compact" />{t("browser_devtools.title")}
                <Show when={tools.issues().totalErrors > 0}>
                  <span class="browser-devtools-badge" data-ui="browser-devtools-error-badge"
                    aria-label={t("browser_devtools.errors_count", { count: tools.issues().totalErrors.toLocaleString(localeTag()) })}>
                    {tools.issues().totalErrors.toLocaleString(localeTag())}
                  </span>
                </Show>
              </Button>
              <Show
                when={props.onToggleViewportBar}
                fallback={
                  <span class="browser-preview-viewport-bar__badge">
                    {state().viewport.width.toLocaleString(localeTag())} × {state().viewport.height.toLocaleString(localeTag())}
                  </span>
                }
              >
                {(toggleViewportBar) => (
                  <Button
                    type="button"
                    tone="neutral"
                    size="mini"
                    variant="ghost"
                    class="browser-live-viewport-btn"
                    data-ui="browser-live-viewport-toggle"
                    aria-pressed={props.viewportBarOpen}
                    title={t("browser_preview.viewport.toggle")}
                    onClick={() => toggleViewportBar()()}
                  >
                    {state().viewport.width.toLocaleString(localeTag())} × {state().viewport.height.toLocaleString(localeTag())}
                  </Button>
                )}
              </Show>
              <Show when={props.onDisconnect}>
                {(disconnect) => (
                  <Button
                    type="button"
                    tone="neutral"
                    size="icon"
                    variant="ghost"
                    data-ui="browser-live-disconnect-btn"
                    title={t("browser_extension.disconnect")}
                    aria-label={t("browser_extension.disconnect")}
                    onClick={() => disconnect()()}
                  >
                    <Icon name="close" size="compact" />
                  </Button>
                )}
              </Show>
            </div>
          </>
        )}
      </Show>
      <Show when={live.state() && live.error()}>
        <Feedback
          class="browser-live-row browser-live-feedback"
          data-ui="browser-live-feedback"
          tone="error"
          details={live.failureDetail()}
          actions={
            <Button
              type="button"
              tone="neutral"
              size="sm"
              variant="outline"
              data-ui="browser-live-retry"
              onClick={(event) => {
                const trigger = event.currentTarget
                const hostPanel = trigger.closest<HTMLElement>(".browser-preview-panel")
                const hadFocus = document.activeElement === trigger
                const kind = live.failureKind()
                if (hadFocus && hostPanel) {
                  const preferred =
                    kind === "reload"
                      ? hostPanel.querySelector<HTMLElement>('[data-ui="browser-preview-reload"]:not(:disabled)')
                      : hostPanel.querySelector<HTMLElement>('[data-ui="browser-preview-address-input"]:not(:disabled)')
                  const fallback =
                    preferred ??
                    hostPanel.querySelector<HTMLElement>('[data-ui="browser-preview-reload"]:not(:disabled)') ??
                    hostPanel.querySelector<HTMLElement>('[data-ui="browser-preview-address-input"]:not(:disabled)')
                  if (fallback?.isConnected && fallback.getClientRects().length > 0) {
                    fallback.focus({ preventScroll: true })
                  }
                }
                void live.recover()
              }}
            >
              {t("common.retry")}
            </Button>
          }
        >
          {live.failureSummary()}
        </Feedback>
      </Show>
      <Show when={live.capture()}>
        {(shot) => {
          const originTitle = () => shot().title.trim() || shot().url
          const originUrl = () => shot().url.trim()
          const showSeparateUrl = () => Boolean(shot().title.trim() && originUrl() && shot().title.trim() !== originUrl())
          const stalePage = () => {
            const active = live.current()
            return Boolean(active && (active.tabId !== shot().tabId || active.url !== shot().url))
          }
          return (
            <div
              class="browser-live-row browser-live-shot"
              data-ui="browser-preview-screenshot-bar"
              data-stale-page={stalePage() ? "true" : undefined}
            >
              <img alt={originTitle()} src={`data:image/png;base64,${shot().dataBase64}`} />
              <div class="browser-live-shot__meta" data-ui="browser-preview-screenshot-origin" title={originUrl() || originTitle()}>
                <span class="browser-live-shot__title">{originTitle()}</span>
                <Show when={showSeparateUrl()}>
                  <span class="browser-live-shot__url">{originUrl()}</span>
                </Show>
              </div>
              <div class="browser-live-shot__actions">
                <Button type="button" tone="neutral" variant="outline" size="sm" onClick={() => live.sendCapture(shot())}>
                  {t("browser_preview.live.send")}
                </Button>
                <a class="browser-live-shot__link" download={shot().filename} href={`data:image/png;base64,${shot().dataBase64}`}>
                  {t("browser_preview.live.download")}
                </a>
                <Button type="button" tone="neutral" variant="ghost" size="icon" title={t("common.dismiss")} aria-label={t("common.dismiss")} onClick={live.clearCapture}>
                  <Icon name="close" size="compact" />
                </Button>
              </div>
            </div>
          )
        }}
      </Show>
    </>
  )
}
