// ── AutoGrowTextarea ──
//
// Behaviour-only primitive: a <textarea> that grows with its content up to
// `maxLines` visible lines, then scrolls (overflow-y: auto). Extracted from
// ChatComposer's `autoResizeTextarea` so the chat composer, the goal dialog,
// and the mission launcher share ONE auto-grow implementation (rule 8 — no
// dual source) instead of each re-deriving the message-box input.
//
// Text-entry chrome comes from the canonical TextField textarea slot; callers
// may add layout-only feature classes such as the Composer's height contract.
// The auto-grow effect tracks `value`, so callers must pass a reactive value.
// DOM assignment happens only when it differs from the native textarea;
// native input, including IME composition, already updated the DOM first.

import { createEffect, onCleanup, onMount, splitProps, type JSX } from "solid-js"
import {
  autoGrowHeight,
  composerMountAvailableHeight,
  DEFAULT_MAX_VISIBLE_LINES,
} from "./AutoGrowTextareaMetrics"
import { TextField } from "./TextField"

export interface AutoGrowTextareaProps extends Omit<JSX.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "ref"> {
  /** Authoritative value. Must be reactive for external writes and auto-grow. */
  value: string
  /** Visible-line ceiling before the textarea starts scrolling. */
  maxLines?: number
  /** Ref forwarder so callers can read/clear the element imperatively. */
  ref?: (el: HTMLTextAreaElement) => void
  /** Canonical TextField surface recipe; composer removes nested field chrome. */
  surface?: "default" | "composer"
}

export function AutoGrowTextarea(props: AutoGrowTextareaProps) {
  const [local, rest] = splitProps(props, ["value", "maxLines", "ref", "class", "surface"])
  let el: HTMLTextAreaElement | undefined
  let disposed = false
  let width: number | undefined
  let containerHeight: number | undefined
  let scrollShellHeight: number | undefined
  let attachmentsHeight: number | undefined
  let mountPaddingBottom: number | undefined
  let observer: ResizeObserver | undefined
  let stackMutationObserver: MutationObserver | undefined
  let scaleMutationObserver: MutationObserver | undefined
  let trayMutationObserver: MutationObserver | undefined
  let observedScale: string | undefined

  function resolveComposerMountMaxHeight(target: HTMLTextAreaElement, oneLineMinHeight: number): number | undefined {
    const composerMount = target.closest<HTMLElement>("#solidChatComposer")
    if (!composerMount) return undefined
    const mountStyle = getComputedStyle(composerMount)
    if (mountStyle.maxBlockSize === "none") return undefined
    let mountCapPx: number | undefined
    if (mountStyle.maxBlockSize.endsWith("px")) {
      mountCapPx = parseFloat(mountStyle.maxBlockSize)
    } else {
      const scrollShell = composerMount.closest<HTMLElement>(".conversation-scroll-shell")
      const shellHeight = scrollShell?.getBoundingClientRect().height ?? 0
      if (shellHeight > 0) {
        const uiScale = parseFloat(getComputedStyle(composerMount).getPropertyValue("--ui-scale")) || 1
        mountCapPx = Math.min(shellHeight * 0.62, shellHeight - 140 * uiScale)
      }
    }
    if (mountCapPx === undefined || !Number.isFinite(mountCapPx) || mountCapPx <= 0) return undefined

    const stack = target.closest<HTMLElement>(".chat-composer-stack")
    if (!stack) return undefined
    const wrap = target.closest<HTMLElement>(".chat-textarea-wrap") ?? target
    const memoryBanner = composerMount.querySelector<HTMLElement>(":scope > .memory-banner-host")
    const bannerStyle = memoryBanner ? getComputedStyle(memoryBanner) : undefined
    const bannerHeight = memoryBanner
      ? memoryBanner.getBoundingClientRect().height +
        (parseFloat(bannerStyle?.marginTop ?? "0") || 0) +
        (parseFloat(bannerStyle?.marginBottom ?? "0") || 0)
      : 0
    const stackStyle = getComputedStyle(stack)
    const stackMargin = (parseFloat(stackStyle.marginTop) || 0) + (parseFloat(stackStyle.marginBottom) || 0)
    const wrapHeight = wrap.getBoundingClientRect().height
    const nonTextareaChrome = Math.max(0, stack.scrollHeight - wrapHeight)
    return composerMountAvailableHeight({
      mountCapPx,
      mountPadTop: parseFloat(mountStyle.paddingTop) || 0,
      mountPadBottom: parseFloat(mountStyle.paddingBottom) || 0,
      mountBorderTop: parseFloat(mountStyle.borderTopWidth) || 0,
      mountBorderBottom: parseFloat(mountStyle.borderBottomWidth) || 0,
      bannerHeight,
      stackMargin,
      nonTextareaChrome,
      oneLineMinHeight,
    })
  }

  function resize(revealEditingEnd = false) {
    if (disposed || !el?.isConnected || el.getBoundingClientRect().width <= 0) return
    const scrollTop = el.scrollTop
    const editingEnd = revealEditingEnd && el.ownerDocument.activeElement === el &&
      el.selectionStart === el.value.length && el.selectionEnd === el.value.length
    // Collapse height and min-height to 0px during measurement so neither an
    // older inline height nor a flex container's stretched min-height inflates
    // scrollHeight beyond natural text height.
    el.style.minHeight = "0px"
    el.style.height = "0px"
    const cs = getComputedStyle(el)
    const lineHeight = parseFloat(cs.lineHeight) || 20
    const padTop = parseFloat(cs.paddingTop) || 0
    const padBottom = parseFloat(cs.paddingBottom) || 0
    const borderTop = parseFloat(cs.borderTopWidth) || 0
    const borderBottom = parseFloat(cs.borderBottomWidth) || 0
    const borderBox = cs.boxSizing === "border-box"
    const oneLineMinHeight = Math.ceil(borderBox ? lineHeight + padTop + padBottom + borderTop + borderBottom : lineHeight)
    const cssMaxHeight = cs.maxHeight.endsWith("px") ? parseFloat(cs.maxHeight) : undefined
    const composerMaxHeight = resolveComposerMountMaxHeight(el, oneLineMinHeight)
    const effectiveMaxHeight =
      cssMaxHeight !== undefined && composerMaxHeight !== undefined
        ? Math.min(cssMaxHeight, composerMaxHeight)
        : (composerMaxHeight ?? cssMaxHeight)
    const height = autoGrowHeight({
      scrollHeight: el.scrollHeight,
      lineHeight,
      padTop,
      padBottom,
      borderTop,
      borderBottom,
      borderBox,
      maxLines: local.maxLines ?? DEFAULT_MAX_VISIBLE_LINES,
      maxHeight: effectiveMaxHeight,
    })
    el.style.minHeight = ""
    el.style.height = `${height}px`
    // Measuring must preserve a reader's viewport. Value changes also keep an
    // actual end caret visible when an edit grows beyond the line cap.
    el.scrollTop = editingEnd ? el.scrollHeight : scrollTop
    if (editingEnd) {
      const cardScroll = el.closest<HTMLElement>(".interaction-card__content")
      if (cardScroll && cardScroll.scrollHeight > cardScroll.clientHeight) {
        const hostRect = cardScroll.getBoundingClientRect()
        const fieldRect = el.getBoundingClientRect()
        const clearance = 8
        if (fieldRect.bottom + clearance > hostRect.bottom) {
          cardScroll.scrollTop += Math.ceil(fieldRect.bottom + clearance - hostRect.bottom)
        }
      }
    }
  }

  // queueMicrotask defers the measure until after Solid flushes the new value
  // into the DOM, so scrollHeight is read against the updated content.
  createEffect(() => {
    const value = local.value
    // With an empty field the placeholder determines natural wrapping.
    if (!value) void rest.placeholder
    if (el && el.value !== value) el.value = value
    queueMicrotask(() => resize(Boolean(value)))
  })

  onMount(() => {
    const heightHost = el?.closest<HTMLElement>(".side-chat-panel")
    const composerMount = el?.closest<HTMLElement>("#solidChatComposer")
    const scrollShell = composerMount?.closest<HTMLElement>(".conversation-scroll-shell")
    const composerStack = el?.closest<HTMLElement>(".chat-composer-stack")
    let observedAttachments: HTMLElement | undefined
    const syncAttachmentsObserver = () => {
      const next = composerStack?.querySelector<HTMLElement>(":scope > .chat-attachments") ?? undefined
      if (next === observedAttachments) return
      if (observedAttachments) observer?.unobserve(observedAttachments)
      observedAttachments = next
      attachmentsHeight = undefined
      if (observedAttachments) observer?.observe(observedAttachments)
    }
    observer = new ResizeObserver((entries) => {
      let shouldResize = false
      for (const entry of entries) {
        if (entry.target === el) {
          // Mounts and hidden panes can precede their usable layout. Width changes
          // invalidate wrapping; our own height writes must not trigger another resize.
          const nextWidth = entry.contentRect.width
          if (nextWidth !== width) {
            width = nextWidth
            shouldResize = true
          }
        } else if (entry.target === heightHost) {
          const nextHeight = entry.contentRect.height
          if (nextHeight !== containerHeight) {
            containerHeight = nextHeight
            shouldResize = true
          }
        } else if (entry.target === scrollShell) {
          const nextHeight = entry.contentRect.height
          if (nextHeight !== scrollShellHeight) {
            scrollShellHeight = nextHeight
            shouldResize = true
          }
        } else if (entry.target === observedAttachments) {
          const nextHeight = entry.contentRect.height
          if (nextHeight !== attachmentsHeight) {
            attachmentsHeight = nextHeight
            shouldResize = true
          }
        }
      }
      if (shouldResize) resize()
    })
    observer.observe(el!)
    if (heightHost) observer.observe(heightHost)
    if (scrollShell) observer.observe(scrollShell)
    syncAttachmentsObserver()
    if (composerStack) {
      stackMutationObserver = new MutationObserver(() => {
        syncAttachmentsObserver()
        resize()
      })
      stackMutationObserver.observe(composerStack, { childList: true })
    }
    const root = el?.ownerDocument.documentElement
    const trayHost = el?.ownerDocument.getElementById("providerDiscoveryBubbleHost") ?? undefined
    const leftShell = el?.ownerDocument.getElementById("leftActivityShell") ?? undefined
    const syncMountInset = () => {
      if (!composerMount) return
      const nextPadBottom = parseFloat(getComputedStyle(composerMount).paddingBottom) || 0
      if (nextPadBottom === mountPaddingBottom) return
      mountPaddingBottom = nextPadBottom
      resize()
    }
    if (composerMount) {
      mountPaddingBottom = parseFloat(getComputedStyle(composerMount).paddingBottom) || 0
    }
    if (root && composerMount) {
      observedScale = root.style.getPropertyValue("--ui-scale")
      scaleMutationObserver = new MutationObserver(() => {
        const nextScale = root.style.getPropertyValue("--ui-scale")
        if (nextScale !== observedScale) {
          observedScale = nextScale
          resize()
          return
        }
        syncMountInset()
      })
      scaleMutationObserver.observe(root, { attributes: true, attributeFilter: ["style"] })
    }
    if (composerMount && (trayHost || leftShell)) {
      trayMutationObserver = new MutationObserver(() => {
        syncMountInset()
      })
      if (trayHost) trayMutationObserver.observe(trayHost, { childList: true, subtree: true })
      if (leftShell) trayMutationObserver.observe(leftShell, { attributes: true, attributeFilter: ["data-collapsed"] })
    }
    queueMicrotask(resize)
  })

  onCleanup(() => {
    disposed = true
    observer?.disconnect()
    stackMutationObserver?.disconnect()
    scaleMutationObserver?.disconnect()
    trayMutationObserver?.disconnect()
  })

  return (
    <TextField.TextArea
      {...rest}
      data-autogrow=""
      surface={local.surface}
      class={local.class}
      ref={(node) => {
        el = node
        local.ref?.(node)
      }}
    />
  )
}
