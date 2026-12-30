import { onCleanup, onMount, Show, type JSX } from "solid-js"
import { Badge, type BadgeTone } from "./Badge"
import { Button } from "./Button"
import { Icon, type IconName } from "./Icon"
import { Popover } from "./Popover"
import { ResolvedSlot } from "./ResolvedSlot"

export type RailNoticeTone = "accent" | "ok" | "warn" | "error"

export interface RailNoticeTrayProps {
  id?: string
  ariaLabel?: string
  children: JSX.Element
}

/**
 * Unified bottom-left floating card container for proactive left-rail notices
 * (e.g., local Provider/MCP discovery and real browser plugin installation).
 * Automatically hides via CSS when empty and compacts into a horizontal
 * floating capsule when the left sidebar is collapsed.
 */
export function RailNoticeTray(props: RailNoticeTrayProps): JSX.Element {
  let trayRef: HTMLDivElement | undefined

  onMount(() => {
    const el = trayRef
    if (!el) return
    const root = el.ownerDocument.documentElement
    const updateClearance = () => {
      const footer = el.ownerDocument.querySelector<HTMLElement>(".sidebar-footer")
      const leftShell = el.ownerDocument.getElementById("leftActivityShell")
      const collapsed = leftShell?.dataset.collapsed === "true"
      const footerRect = footer?.getBoundingClientRect()
      if (!collapsed && footerRect && footerRect.height > 0) {
        root.style.setProperty("--rail-notice-tray-bottom", `${Math.ceil(footerRect.height + 6)}px`)
      } else {
        root.style.removeProperty("--rail-notice-tray-bottom")
      }
      const rect = el.getBoundingClientRect()
      const height = rect.height
      if (height > 0) {
        const bottomGap = Math.max(6, Math.round(height * 0.08))
        const overlap =
          !collapsed && footerRect && footerRect.height > 0 && footerRect.top > rect.top
            ? Math.ceil(footerRect.top - rect.top + bottomGap)
            : Math.ceil(height + bottomGap)
        root.style.setProperty("--rail-notice-tray-clearance", `${Math.max(Math.ceil(height + bottomGap), overlap)}px`)
      } else {
        root.style.removeProperty("--rail-notice-tray-clearance")
      }
    }
    updateClearance()
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(updateClearance) : undefined
    observer?.observe(el)
    const footerEl = el.ownerDocument.querySelector<HTMLElement>(".sidebar-footer")
    if (footerEl) observer?.observe(footerEl)
    const rootMutation =
      typeof MutationObserver === "function"
        ? new MutationObserver(updateClearance)
        : undefined
    rootMutation?.observe(root, { attributes: true, attributeFilter: ["style"] })
    const leftShellEl = el.ownerDocument.getElementById("leftActivityShell")
    if (leftShellEl) rootMutation?.observe(leftShellEl, { attributes: true, attributeFilter: ["data-collapsed"] })
    window.addEventListener("resize", updateClearance)
    onCleanup(() => {
      observer?.disconnect()
      rootMutation?.disconnect()
      window.removeEventListener("resize", updateClearance)
      root.style.removeProperty("--rail-notice-tray-clearance")
      root.style.removeProperty("--rail-notice-tray-bottom")
    })
  })

  return (
    <div
      ref={trayRef}
      id={props.id}
      class="rail-notice-tray"
      role="group"
      aria-label={props.ariaLabel}
    >
      {props.children}
    </div>
  )
}

export interface RailNoticeItemProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  tone: RailNoticeTone
  icon: IconName
  label: string
  badge?: string | number
  triggerAriaLabel: string
  triggerTitle?: string
  dismissAriaLabel: string
  dismissTitle?: string
  onDismiss: () => void
  regionAriaLabel: string
  popoverAriaLabel: string
  popoverTitle: string
  popoverIcon?: IconName
  popoverBadge?: {
    label: string | number
    tone?: BadgeTone
  }
  popoverActions?: JSX.Element
  hostDataUi?: string
  triggerDataUi?: string
  dismissDataUi?: string
  popoverDataUi?: string
  children: JSX.Element
}

function resolveTrayAnchorRect(anchor?: HTMLElement) {
  const target = anchor?.closest<HTMLElement>(".rail-notice-tray") ?? anchor
  const rect = target?.getBoundingClientRect()
  if (!rect) return undefined
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

/**
 * Canonical single-row trigger + unified upward Popover shell shared by every
 * bottom-left left-rail reminder. Anchors its Popover to the owning
 * `.rail-notice-tray` so opening one notice never covers a sibling notice row.
 */
export function RailNoticeItem(props: RailNoticeItemProps): JSX.Element {
  return (
    <div
      class="rail-notice-item"
      data-ui={props.hostDataUi}
      data-tone={props.tone}
      data-open={props.open ? "true" : "false"}
      role="region"
      aria-label={props.regionAriaLabel}
    >
      <Popover.Root
        open={props.open}
        onOpenChange={props.onOpenChange}
        placement="top-start"
        gutter={8}
        fitViewport
        getAnchorRect={resolveTrayAnchorRect}
      >
        <Popover.Trigger
          as="button"
          type="button"
          class="rail-notice-item__trigger"
          data-ui={props.triggerDataUi}
          data-tone={props.tone}
          title={props.triggerTitle ?? props.triggerAriaLabel}
          aria-label={props.triggerAriaLabel}
        >
          <span class="rail-notice-item__icon" aria-hidden="true">
            <Icon name={props.icon} size="compact" />
          </span>
          <span class="rail-notice-item__dot" aria-hidden="true" />
          <span class="rail-notice-item__label">{props.label}</span>
          <Show when={props.badge !== undefined && props.badge !== ""}>
            <span class="rail-notice-item__badge" data-tone={props.tone}>
              {props.badge}
            </span>
          </Show>
        </Popover.Trigger>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          class="rail-notice-item__dismiss"
          data-chrome="icon-action"
          data-ui={props.dismissDataUi}
          aria-label={props.dismissAriaLabel}
          title={props.dismissTitle ?? props.dismissAriaLabel}
          onClick={(event) => {
            const button = event.currentTarget
            const doc = button.ownerDocument
            const item = button.closest<HTMLElement>(".rail-notice-item")
            const tray = button.closest<HTMLElement>(".rail-notice-tray")
            const hadFocus = doc.activeElement === button || Boolean(item && doc.activeElement && item.contains(doc.activeElement))
            props.onDismiss()
            if (!hadFocus) return
            queueMicrotask(() => {
              if (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement.isConnected) return
              const isFocusableControl = (el: HTMLElement | null): el is HTMLElement => {
                if (!el || !el.isConnected) return false
                if (el.closest('[inert], [aria-hidden="true"], [hidden]')) return false
                const rect = el.getBoundingClientRect()
                return rect.width > 0 && rect.height > 0
              }
              const nextTrigger = tray?.querySelector<HTMLElement>(".rail-notice-item__trigger:not(:disabled)") ?? null
              if (isFocusableControl(nextTrigger)) {
                nextTrigger.focus()
                return
              }
              const leftShell = doc.getElementById("leftActivityShell")
              const railCollapsed =
                leftShell?.dataset.collapsed === "true" ||
                leftShell?.hasAttribute("inert") ||
                leftShell?.getAttribute("aria-hidden") === "true"
              const fallbackSelectors = railCollapsed
                ? [
                    '[data-ui="titlebar-sidebar-toggle"]:not(:disabled)',
                    '[data-ui="work-ledger-settings"]:not(:disabled)',
                    '[data-ui="work-ledger-new-chat"]:not(:disabled)',
                  ]
                : [
                    '[data-ui="work-ledger-settings"]:not(:disabled)',
                    '[data-ui="work-ledger-new-chat"]:not(:disabled)',
                    '[data-ui="nav-settings"]:not(:disabled)',
                    '[data-ui="new-chat"]:not(:disabled)',
                    ".work-ledger button:not(:disabled)",
                    ".rail-nav button:not(:disabled)",
                    '[data-ui="titlebar-sidebar-toggle"]:not(:disabled)',
                  ]
              for (const selector of fallbackSelectors) {
                for (const candidate of doc.querySelectorAll<HTMLElement>(selector)) {
                  if (isFocusableControl(candidate)) {
                    candidate.focus({ preventScroll: true })
                    return
                  }
                }
              }
            })
          }}
        >
          <Icon name="close" size="compact" />
        </Button>

        <Popover.Portal>
          <Popover.Content
            class="rail-notice-popover"
            data-ui={props.popoverDataUi}
            aria-label={props.popoverAriaLabel}
          >
            <div class="rail-notice-popover__header">
              <div class="rail-notice-popover__heading">
                <Icon name={props.popoverIcon ?? props.icon} size="standard" />
                <strong class="rail-notice-popover__title">{props.popoverTitle}</strong>
                <Show when={props.popoverBadge}>
                  {(badge) => (
                    <Badge tone={badge().tone ?? "neutral"}>{badge().label}</Badge>
                  )}
                </Show>
              </div>
              <ResolvedSlot slot={props.popoverActions}>
                {(content) => <div class="rail-notice-popover__actions">{content()}</div>}
              </ResolvedSlot>
            </div>
            <div class="rail-notice-popover__body">{props.children}</div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
