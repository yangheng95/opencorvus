import { createRenderer, RendererFailure } from "./RendererFailure"
import Reveal, { type RevealApi } from "reveal.js"
import "reveal.js/reveal.css"
import "reveal.js/theme/serif.css"
import "./PresentationArtifact.css"
import { createEffect, createSignal, For, Show, onCleanup, onMount } from "solid-js"
import type { InteractiveArtifact, InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { localeTag, t } from "../../utils/i18n"
import { createAnimationFrameScheduler, type AnimationFrameScheduler } from "../../utils/animation-frame"
import { FilePart } from "../FilePart"
import { StaticTextPart } from "../TextPart"
import { ArtifactFrame } from "./ArtifactFrame"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import { observeAppliedTheme } from "../../services/theme"
import { artifactPresentationPosition, setArtifactPresentationPosition } from "../../store/conversation-ui"
import { formatErrorDetails } from "../../utils/error-details"
import {
  isPresentationKeyboardActive,
  shouldRestorePresentationJumpFocus,
  togglePresentationFullscreen,
} from "../../utils/presentation-fullscreen"
import { hasBlockingModalLayer, observeReadingViewport } from "../../utils/top-layer"
import { isImeKeyboardEvent, isPlainEscapeKey } from "../../utils/keyboard"

type PresentationPayload = Extract<InteractiveArtifactPayload, { renderer: "presentation@1" }>

const PRESENTATION_DIMENSIONS: Record<PresentationPayload["aspectRatio"], { width: number; height: number }> = {
  "16:9": { width: 960, height: 540 },
  "4:3": { width: 960, height: 720 },
  "1:1": { width: 720, height: 720 },
}

// Reveal's public shortcut registry uses these native key identities. Keep the
// descriptions in our locale catalog and leave navigation with the same deck.
const PRESENTATION_SHORTCUTS = [
  ["N  ,  SPACE", "next"],
  ["P  ,  Shift SPACE", "previous"],
  ["&#8592;  ,  H", "left"],
  ["&#8594;  ,  L", "right"],
  ["&#8593;  ,  K", "up"],
  ["&#8595;  ,  J", "down"],
  ["Alt + &#8592;/&#8593/&#8594;/&#8595;", "skip_fragments"],
  ["Shift + &#8592;/&#8593/&#8594;/&#8595;", "first_last"],
  ["B  ,  .", "pause"],
  ["F", "fullscreen"],
  ["G", "jump"],
  ["ESC, O", "overview"],
] as const

export function PresentationArtifact(props: {
  stateKey: string
  payload: PresentationPayload
  downloads?: InteractiveArtifact["downloads"]
}) {
  const renderer = createRenderer()
  let host: HTMLDivElement | undefined
  let deck: RevealApi | undefined
  let observer: ResizeObserver | undefined
  let labelObserver: MutationObserver | undefined
  let contentObserver: MutationObserver | undefined
  let stopThemeObserver: (() => void) | undefined
  let stopViewportObserver: (() => void) | undefined
  let stopOverviewEscape: (() => void) | undefined
  let contentSync: AnimationFrameScheduler | undefined
  let layoutFrame: number | undefined
  let readingOwner: { id: string; authority: ApiAuthority } | undefined
  let activeControl: HTMLButtonElement | undefined
  let disposed = false
  const initialized = () => renderer.state().status === "ready"
  const [notesVisible, setNotesVisible] = createSignal(false)
  const [fullscreenError, setFullscreenError] = createSignal<{ cause: unknown }>()
  const resetNotesScroll = () => {
    setFullscreenError(undefined)
    host?.querySelector<HTMLElement>(":scope > .speaker-notes")?.scrollTo({ top: 0, left: 0 })
  }
  const handleFullscreenToggle = async () => {
    if (disposed || !host || !initialized()) return
    const fullscreenTarget = host.closest<HTMLElement>(".msg-artifact__body") ?? host
    const result = await togglePresentationFullscreen(fullscreenTarget, host.ownerDocument)
    if (disposed) return
    if (!result.ok && "cause" in result) {
      setFullscreenError({ cause: result.cause })
      return
    }
    setFullscreenError(undefined)
    if (host.isConnected && !deckBlocked()) host.focus({ preventScroll: true })
  }
  const trackControlFocusIn = (event: FocusEvent) => {
    if (!host) return
    const target = event.target
    if (target instanceof HTMLButtonElement && host.contains(target) && Boolean(target.closest(".controls"))) {
      activeControl = target
      return
    }
    activeControl = undefined
  }
  const trackControlFocusOut = (event: FocusEvent) => {
    if (!host) return
    const next = event.relatedTarget
    if (next instanceof Node && !host.contains(next)) {
      activeControl = undefined
    }
  }
  const deckBlocked = () => !host || hasBlockingModalLayer(
    host.ownerDocument, host.closest("[data-artifact-workspace]:popover-open") ?? host,
  )
  const restoreDisabledControlFocus = () => {
    if (disposed || !host || !activeControl || deckBlocked()) return
    const doc = host.ownerDocument
    const active = doc.activeElement
    const disabled =
      activeControl.disabled ||
      activeControl.getAttribute("aria-disabled") === "true" ||
      !activeControl.isConnected
    if (disabled) {
      activeControl = undefined
      if (!active || active === doc.body || active === host || host.contains(active)) {
        host.focus({ preventScroll: true })
      }
      return
    }
    if (active && active !== doc.body && active !== activeControl) {
      activeControl = undefined
    }
  }
  const syncSlideInteraction = () => {
    if (!deck || !host) return
    const current = deck.getCurrentSlide()
    const overview = deck.isOverview()
    for (const slide of deck.getSlides()) {
      const inactive = !overview && slide !== current
      if (inactive && slide.contains(host.ownerDocument.activeElement) && !deckBlocked()) host.focus({ preventScroll: true })
      slide.inert = inactive
    }
    restoreDisabledControlFocus()
    if (activeControl) queueMicrotask(restoreDisabledControlFocus)
  }

  const toggleNotes = () => {
    if (!initialized() || !deck) return
    deck.configure({ showNotes: !notesVisible() })
    setNotesVisible(Boolean(deck.getConfig().showNotes))
    localizeDeck()
  }

  let jumpOwnedFocus = false

  const syncHelpOverlayFocus = () => {
    if (!host) return
    const helpOverlay = host.querySelector<HTMLElement>(":scope > .r-overlay-help")
    const helpOpen = Boolean(helpOverlay)
    for (const child of Array.from(host.children)) {
      if (!(child instanceof HTMLElement)) continue
      if (child === helpOverlay) {
        child.inert = false
        continue
      }
      child.inert = helpOpen
    }
    if (helpOverlay) {
      helpOverlay.dataset.workspaceSubmodal = "true"
      const scroller =
        helpOverlay.querySelector<HTMLElement>(".r-overlay-content") ??
        helpOverlay.querySelector<HTMLElement>(".viewport") ??
        helpOverlay.querySelector<HTMLElement>(".r-overlay-viewport")
      const closeBtn = helpOverlay.querySelector<HTMLElement>(".r-overlay-close")
      if (closeBtn) closeBtn.dataset.workspaceSubmodalClose = "true"
      const heading = helpOverlay.querySelector<HTMLElement>("h1, h2, h3, .r-overlay-header")
      if (scroller) {
        scroller.setAttribute("tabindex", "0")
        if (!scroller.hasAttribute("role")) scroller.setAttribute("role", "region")
        if (heading) {
          if (!heading.id) heading.id = `presentation-help-heading-${Math.random().toString(36).slice(2, 8)}`
          scroller.setAttribute("aria-labelledby", heading.id)
        }
      }
      if (helpOverlay.dataset.helpFocusBound !== "true") {
        helpOverlay.dataset.helpFocusBound = "true"
        helpOverlay.addEventListener("keydown", (event) => {
          if (event.defaultPrevented || isImeKeyboardEvent(event) || deckBlocked()) return
          if (isPlainEscapeKey(event)) {
            event.preventDefault()
            event.stopPropagation()
            closeBtn?.click()
            return
          }
          if (
            scroller &&
            (event.key === "ArrowDown" ||
              event.key === "ArrowUp" ||
              event.key === "PageDown" ||
              event.key === "PageUp" ||
              event.key === "Home" ||
              event.key === "End")
          ) {
            event.preventDefault()
            event.stopPropagation()
            const pageStep = Math.max(80, scroller.clientHeight - 48)
            if (event.key === "ArrowDown") scroller.scrollTop += 48
            else if (event.key === "ArrowUp") scroller.scrollTop -= 48
            else if (event.key === "PageDown") scroller.scrollTop += pageStep
            else if (event.key === "PageUp") scroller.scrollTop -= pageStep
            else if (event.key === "Home") scroller.scrollTop = 0
            else if (event.key === "End") scroller.scrollTop = scroller.scrollHeight
            return
          }
          if (event.key !== "Tab") return
          const focusables = [scroller, closeBtn].filter((node): node is HTMLElement => Boolean(node))
          if (focusables.length === 0) return
          event.preventDefault()
          event.stopPropagation()
          const currentIndex = focusables.indexOf(host?.ownerDocument.activeElement as HTMLElement)
          const delta = event.shiftKey ? -1 : 1
          const nextIndex = currentIndex === -1 ? 0 : (currentIndex + delta + focusables.length) % focusables.length
          focusables[nextIndex]!.focus({ preventScroll: true })
        })
      }
      if (!deckBlocked() && !helpOverlay.contains(host.ownerDocument.activeElement)) {
        const focusTarget = scroller ?? closeBtn ?? helpOverlay
        if (!focusTarget.hasAttribute("tabindex") && focusTarget !== closeBtn) focusTarget.setAttribute("tabindex", "-1")
        focusTarget.focus({ preventScroll: true })
      }
    } else if (host.dataset.helpWasOpen === "true" && !deckBlocked()) {
      host.focus({ preventScroll: true })
    }
    host.dataset.helpWasOpen = helpOpen ? "true" : "false"

    const jumpOverlay = host.querySelector<HTMLElement>(":scope > .jump-to-slide")
    const jumpOpen = Boolean(jumpOverlay)
    if (jumpOverlay) {
      if (jumpOverlay.dataset.jumpFocusBound !== "true") {
        jumpOverlay.dataset.jumpFocusBound = "true"
        jumpOverlay.addEventListener("focusin", () => {
          jumpOwnedFocus = true
        })
        jumpOverlay.addEventListener("focusout", (event) => {
          const next = event.relatedTarget
          if (next instanceof Node && !jumpOverlay.contains(next)) {
            jumpOwnedFocus = false
          }
        })
      }
      if (jumpOverlay.contains(host.ownerDocument.activeElement)) {
        jumpOwnedFocus = true
      }
    } else {
      const active = host.ownerDocument.activeElement
      if (
        shouldRestorePresentationJumpFocus({
          jumpWasOpen: host.dataset.jumpWasOpen === "true",
          jumpOpen: false,
          jumpOwnedFocus,
          deckBlocked: deckBlocked(),
          hostConnected: host.isConnected,
          activeElementIsBodyOrNull: active === host.ownerDocument.body || active === null,
        })
      ) {
        host.focus({ preventScroll: true })
      }
      jumpOwnedFocus = false
    }
    host.dataset.jumpWasOpen = jumpOpen ? "true" : "false"
  }

  const localizeDeck = () => {
    const current = deck
    const element = host
    if (!initialized() || !current || !element) return
    const label = (selector: string, value: string) => {
      for (const node of element.querySelectorAll(selector)) node.setAttribute("aria-label", value)
    }
    const text = (selector: string, value: string) => {
      for (const node of element.querySelectorAll(selector)) {
        if (node.textContent !== value) node.textContent = value
      }
    }
    const rtl = current.getConfig().rtl
    label(":scope > .controls .navigate-left", t(rtl ? "artifact.presentation.next" : "artifact.presentation.previous"))
    label(
      ":scope > .controls .navigate-right",
      t(rtl ? "artifact.presentation.previous" : "artifact.presentation.next"),
    )
    label(":scope > .controls .navigate-up", t("artifact.presentation.up"))
    label(":scope > .controls .navigate-down", t("artifact.presentation.down"))
    text(":scope > .pause-overlay .resume-button", t("artifact.presentation.resume"))
    for (const notes of element.querySelectorAll(":scope > .speaker-notes")) {
      const name = t("artifact.presentation.notes")
      notes.setAttribute("role", "region")
      notes.setAttribute("aria-label", name)
      notes.setAttribute("data-label", name)
    }
    text(":scope > .speaker-notes .notes-placeholder", t("artifact.presentation.notes_empty"))
    for (const input of element.querySelectorAll<HTMLInputElement>(":scope > .jump-to-slide .jump-to-slide-input")) {
      const name = t("artifact.presentation.jump")
      input.placeholder = name
      input.setAttribute("aria-label", name)
    }

    const expandedWorkspace = Boolean(element.closest("[data-artifact-workspace]:popover-open"))
    const descriptions = new Map<string, string>()
    const nativeKey = element.ownerDocument.createElement("span")
    for (const [key, action] of PRESENTATION_SHORTCUTS) {
      const description = t(`artifact.presentation.${action}`)
      current.registerKeyboardShortcut(key, description)
      nativeKey.innerHTML = key
      descriptions.set(nativeKey.textContent ?? "", description)
    }
    text(":scope > .r-overlay-help .title", t("artifact.presentation.help"))
    text(":scope > .r-overlay-help th:first-child", t("artifact.presentation.help_key"))
    text(":scope > .r-overlay-help th:nth-child(2)", t("artifact.presentation.help_action"))
    label(":scope > .r-overlay-help .r-overlay-close", t("artifact.presentation.help_close"))
    for (const row of element.querySelectorAll<HTMLTableRowElement>(":scope > .r-overlay-help tr")) {
      const keyCell = row.cells.item(0)
      const rawKey = keyCell?.textContent ?? ""
      const description = descriptions.get(rawKey)
      const action = row.cells.item(1)
      if (description && action && action.textContent !== description) action.textContent = description
      if (expandedWorkspace && keyCell && rawKey === "ESC, O") {
        keyCell.textContent = "O"
      }
    }
    const number = new Intl.NumberFormat(localeTag())
    label(
      ":scope > .slide-number a",
      t("artifact.presentation.position", {
        current: number.format(current.getSlidePastCount() + 1),
        total: number.format(current.getTotalSlides()),
      }),
    )
  }

  createEffect(() => {
    localeTag()
    localizeDeck()
  })

  async function initialize() {
    if (!host) throw new Error(t("artifact.presentation.load_failed"))
    const owner = { id: props.stateKey, authority: captureApiAuthority() }
    const position = artifactPresentationPosition(owner.id, owner.authority)
    let initialNotesScrollTop = position?.notesScrollTop
    const dimensions = PRESENTATION_DIMENSIONS[props.payload.aspectRatio]
    let lastConfigKey: string | undefined
    const applyResponsiveDeckSize = (targetDeck: RevealApi | undefined) => {
      if (!host) return
      const width = host.clientWidth
      const narrow = width > 0 && width < 520
      const compact = width > 0 && width < 360
      const logicalWidth = narrow
        ? Math.max(320, Math.min(560, Math.round((width * 1.4) / 20) * 20))
        : dimensions.width
      const logicalHeight = narrow
        ? Math.round((logicalWidth * dimensions.height) / dimensions.width)
        : dimensions.height
      const margin = compact ? 0.02 : narrow ? 0.03 : 0.06
      const configKey = `${narrow ? "n" : "w"}:${compact ? "c" : "r"}:${logicalWidth}x${logicalHeight}:${margin}`
      if (configKey === lastConfigKey) return
      lastConfigKey = configKey
      host.dataset.narrow = narrow ? "true" : "false"
      host.dataset.compact = compact ? "true" : "false"
      if (!targetDeck) return
      targetDeck.configure({ width: logicalWidth, height: logicalHeight, margin })
    }
    const scheduleLayout = () => {
      if (!initialized() || layoutFrame !== undefined) return
      layoutFrame = requestAnimationFrame(() => {
        layoutFrame = undefined
        applyResponsiveDeckSize(deck)
        deck?.layout()
        if (initialNotesScrollTop !== undefined) {
          host?.querySelector<HTMLElement>(":scope > .speaker-notes")?.scrollTo({ top: initialNotesScrollTop, left: 0 })
          initialNotesScrollTop = undefined
        }
      })
    }
    const isDeckFocusActive = () =>
      isPresentationKeyboardActive({
        revealFocused: currentDeck.isFocused(),
        hostConnected: Boolean(host?.isConnected),
        activeInsideHost: Boolean(
          host && host.ownerDocument.activeElement instanceof Node && host.contains(host.ownerDocument.activeElement),
        ),
      })
    const currentDeck = new Reveal(host, {
      embedded: true,
      // Narrow workspace panes keep slide navigation and Solid-owned content.
      // Reveal's automatic scroll view reparents and restores slides as HTML.
      scrollActivationWidth: 0,
      showNotes: position?.notesVisible ?? false,
      // Reveal owns visibility even when its inactive slides carry hidden.
      display: "grid !important",
      hash: false,
      controls: true,
      controlsBackArrows: "visible",
      controlsTutorial: false,
      progress: true,
      slideNumber: "c/t",
      keyboard: true,
      keyboardCondition: (event: KeyboardEvent) => {
        if (event.defaultPrevented || isImeKeyboardEvent(event) || deckBlocked() || !isDeckFocusActive()) return false
        if (event.key === "Escape" && !isPlainEscapeKey(event)) return false
        if (
          event.key === "Escape" &&
          !currentDeck.isOverview() &&
          !host?.querySelector(":scope > .r-overlay") &&
          Boolean(host?.closest("[data-artifact-workspace]:popover-open"))
        ) {
          return false
        }
        // Focusable Markdown tables retain the browser's own scrolling keys.
        const target = event.target
        return !(
          target instanceof Element &&
          target.closest("table[tabindex]") &&
          ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", " "].includes(
            event.key,
          )
        )
      },
      center: false,
      overview: true,
      touch: true,
      transition: "fade",
      backgroundTransition: "fade",
      width: dimensions.width,
      height: dimensions.height,
      margin: 0.06,
    })
    deck = currentDeck
    currentDeck.addKeyBinding(70, () => {
      void handleFullscreenToggle()
    })
    const syncContent = createAnimationFrameScheduler(() => {
      if (deck !== currentDeck || !initialized() || !host?.isConnected) return
      currentDeck.syncSlideAccessibility()
    })
    contentSync = syncContent
    currentDeck.on("slidechanged", resetNotesScroll)
    currentDeck.on("slidechanged", syncSlideInteraction)
    currentDeck.on("overviewshown", syncSlideInteraction)
    currentDeck.on("overviewhidden", syncSlideInteraction)
    host.addEventListener("focusin", trackControlFocusIn, true)
    host.addEventListener("focusout", trackControlFocusOut, true)
    const doc = host.ownerDocument
    const onOverviewEscapeCapture = (event: KeyboardEvent) => {
      if (disposed || !host || !deck || event.defaultPrevented || !isPlainEscapeKey(event) || deckBlocked()) return
      if (!deck.isOverview()) return
      if (host.querySelector(":scope > .r-overlay")) return
      const insideWorkspace = Boolean(host.closest("[data-artifact-workspace]:popover-open"))
      if (!insideWorkspace && !isDeckFocusActive()) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      deck.toggleOverview(false)
      if (!deckBlocked()) host.focus({ preventScroll: true })
    }
    doc.addEventListener("keydown", onOverviewEscapeCapture, true)
    stopOverviewEscape = () => doc.removeEventListener("keydown", onOverviewEscapeCapture, true)
    stopViewportObserver = observeReadingViewport(host, () => localizeDeck())
    observer = new ResizeObserver(scheduleLayout)
    observer.observe(host)
    let syncedTheme = host.ownerDocument.documentElement.dataset.theme || "light"
    await currentDeck.initialize()
    {
      if (deck !== currentDeck || !host) return
      readingOwner = owner
      if (position) currentDeck.slide(position.indices.h, position.indices.v, position.indices.f)
      setNotesVisible(Boolean(currentDeck.getConfig().showNotes))
      renderer.ready()
      host.dataset.ready = "true"
      syncSlideInteraction()
      localizeDeck()
      stopThemeObserver = observeAppliedTheme((nextTheme) => {
        if (deck !== currentDeck || !initialized() || !host?.isConnected) return
        if (nextTheme === syncedTheme) return
        syncedTheme = nextTheme
        const notesScrollTop = host.querySelector<HTMLElement>(":scope > .speaker-notes")?.scrollTop ?? 0
        currentDeck.sync()
        syncSlideInteraction()
        localizeDeck()
        if (notesScrollTop > 0) {
          host.querySelector<HTMLElement>(":scope > .speaker-notes")?.scrollTo({ top: notesScrollTop, left: 0 })
        }
      })
      contentObserver = new MutationObserver((records) => {
        const slide = currentDeck.getCurrentSlide()
        if (slide && records.some((record) => slide.contains(record.target))) syncContent.schedule()
      })
      contentObserver.observe(currentDeck.getSlidesElement(), { childList: true, subtree: true, characterData: true })
      syncContent.schedule()
      // Native jump/help panels are appended here; slide navigation replaces
      // only the number link. Descendant text/attribute writes are not watched.
      labelObserver = new MutationObserver(() => {
        localizeDeck()
        syncHelpOverlayFocus()
      })
      labelObserver.observe(host, { childList: true })
      const counter = host.querySelector(":scope > .slide-number")
      if (counter) labelObserver.observe(counter, { childList: true })
      syncHelpOverlayFocus()
      scheduleLayout()
    }
  }

  onMount(() => {
    void initialize().catch(renderer.fail)
  })

  onCleanup(() => {
    try {
      if (deck && readingOwner) {
        setArtifactPresentationPosition(
          readingOwner.id,
          {
            indices: deck.getIndices(),
            notesVisible: Boolean(deck.getConfig().showNotes),
            notesScrollTop: host?.querySelector<HTMLElement>(":scope > .speaker-notes")?.scrollTop ?? 0,
          },
          readingOwner.authority,
        )
      }
    } finally {
      disposed = true
      activeControl = undefined
      jumpOwnedFocus = false
      host?.removeEventListener("focusin", trackControlFocusIn, true)
      host?.removeEventListener("focusout", trackControlFocusOut, true)
      contentObserver?.disconnect()
      contentObserver = undefined
      stopOverviewEscape?.()
      stopOverviewEscape = undefined
      stopViewportObserver?.()
      stopViewportObserver = undefined
      stopThemeObserver?.()
      stopThemeObserver = undefined
      contentSync?.cancel()
      contentSync = undefined
      labelObserver?.disconnect()
      labelObserver = undefined
      observer?.disconnect()
      observer = undefined
      if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame)
      layoutFrame = undefined
      deck?.off("slidechanged", resetNotesScroll)
      deck?.off("slidechanged", syncSlideInteraction)
      deck?.off("overviewshown", syncSlideInteraction)
      deck?.off("overviewhidden", syncSlideInteraction)
      deck?.destroy()
      deck = undefined
    }
  })

  return (
    <ArtifactFrame
      payload={props.payload}
      title={props.payload.title}
      kind="Presentation"
      downloads={props.downloads}
      headerActions={
        <Show when={props.payload.slides.some((slide) => slide.notes?.trim())}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            disabled={!initialized()}
            aria-pressed={notesVisible()}
            onClick={toggleNotes}
          >
            {t("artifact.presentation.notes")}
          </Button>
        </Show>
      }
    >
      <RendererFailure state={renderer.state()} title={t("artifact.presentation.load_failed")} />
      <Show when={fullscreenError()}>
        {(failure) => (
          <Feedback
            class="msg-artifact-presentation__feedback"
            data-ui="presentation-fullscreen-error"
            tone="warning"
            title={t("artifact.presentation.fullscreen")}
            details={formatErrorDetails(failure().cause)}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="presentation-fullscreen-error-dismiss"
                onClick={() => {
                  setFullscreenError(undefined)
                  if (host?.isConnected && !deckBlocked()) host.focus({ preventScroll: true })
                }}
              >
                {t("common.close")}
              </Button>
            }
          >
            {t("artifact.actions.failure_details")}
          </Feedback>
        )}
      </Show>
      <div
        hidden={renderer.failed()}
        class="reveal msg-artifact-presentation"
        data-aspect-ratio={props.payload.aspectRatio}
        data-workspace-initial-focus=""
        role="region"
        aria-roledescription={t("artifact.presentation.deck")}
        aria-label={props.payload.title}
        tabIndex={0}
        ref={(element) => {
          host = element
        }}
      >
        <div class="slides">
          <For each={props.payload.slides}>
            {(slide) => (
              <section
                class="msg-artifact-presentation__slide"
                data-slide-id={slide.id}
                data-rendered-slide={slide.image ? "true" : undefined}
                aria-roledescription={t("artifact.presentation.slide")}
                aria-label={slide.title}
              >
                <Show
                  when={slide.image}
                  fallback={
                    <>
                      <h4>{slide.title}</h4>
                      <div class="msg-artifact-presentation__content">
                        <StaticTextPart text={slide.markdown} />
                      </div>
                    </>
                  }
                >
                  {(image) => (
                    <FilePart
                      part={{
                        type: "file",
                        url: image().url,
                        mime: image().mime,
                        filename: image().filename,
                        alt: slide.imageAlt,
                      }}
                    />
                  )}
                </Show>
                <Show when={slide.notes}>{(notes) => <aside class="notes">{notes()}</aside>}</Show>
              </section>
            )}
          </For>
        </div>
      </div>
    </ArtifactFrame>
  )
}
