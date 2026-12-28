import * as KobalteTooltip from "@kobalte/core/tooltip"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import {
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  splitProps,
  useContext,
  type ComponentProps,
  type JSX,
  type ValidComponent,
} from "solid-js"
import { ResolvedSlot } from "./ResolvedSlot"

export type TooltipRootProps = ComponentProps<typeof KobalteTooltip.Root>
type TooltipContentProps = ComponentProps<typeof KobalteTooltip.Content>
type TooltipExplainerContentProps = Omit<TooltipContentProps, "children"> & {
  heading: JSX.Element
  description: JSX.Element
  /** Optional feature detail rendered below the description, inside the shared explainer rhythm. */
  detail?: JSX.Element
}

const FOREGROUND_OVERLAY_SELECTOR =
  '.titlebar-menubar-panel[data-expanded], .oc-menu[role="menu"][data-expanded], [role="menu"][data-expanded], .dialog, [role="alertdialog"]'

const activeTooltips = new Set<{ trigger: () => HTMLElement | null; close: () => void }>()

const TooltipTriggerContext = createContext<{ setTrigger: (el: HTMLElement | null) => void }>()

/** Close open descriptive tooltips whose triggers live outside an active foreground menu or dialog. */
export function dismissBackgroundTooltips(activeLayer?: Element | null): void {
  for (const entry of [...activeTooltips]) {
    const trigger = entry.trigger()
    if (!activeLayer || !trigger || !activeLayer.contains(trigger)) {
      entry.close()
    }
  }
}

function isBlockedByForegroundLayer(trigger: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false
  for (const layer of document.querySelectorAll(FOREGROUND_OVERLAY_SELECTOR)) {
    if (!trigger || !layer.contains(trigger)) return true
  }
  return false
}

function TooltipRoot(props: TooltipRootProps): JSX.Element {
  const [local, rest] = splitProps(props, ["open", "defaultOpen", "onOpenChange", "disabled", "children"])
  const [internalOpen, setInternalOpen] = createSignal(Boolean(local.defaultOpen))
  let triggerEl: HTMLElement | null = null
  const isControlled = () => local.open !== undefined
  const resolvedOpen = () => (local.disabled ? false : Boolean(isControlled() ? local.open : internalOpen()))

  const closeNow = () => {
    if (!isControlled()) setInternalOpen(false)
    local.onOpenChange?.(false)
  }

  createEffect(() => {
    if (local.disabled && !isControlled() && internalOpen()) {
      setInternalOpen(false)
      local.onOpenChange?.(false)
    }
  })

  createEffect(() => {
    if (!resolvedOpen() || typeof document === "undefined") return
    const registration = { trigger: () => triggerEl, close: closeNow }
    activeTooltips.add(registration)
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const foreground = target?.closest('[role="menu"], [role="dialog"], [role="alertdialog"]')
      if (foreground && (!triggerEl || !foreground.contains(triggerEl))) {
        closeNow()
      }
    }
    document.addEventListener("focusin", onFocusIn, true)
    onCleanup(() => {
      activeTooltips.delete(registration)
      document.removeEventListener("focusin", onFocusIn, true)
    })
  })

  return (
    <TooltipTriggerContext.Provider value={{ setTrigger: (el) => { triggerEl = el } }}>
      <KobalteTooltip.Root
        {...rest}
        disabled={local.disabled}
        open={resolvedOpen()}
        onOpenChange={(next) => {
          const effective = local.disabled || (next && isBlockedByForegroundLayer(triggerEl)) ? false : next
          if (!isControlled()) setInternalOpen(effective)
          local.onOpenChange?.(effective)
        }}
      >
        {local.children}
      </KobalteTooltip.Root>
    </TooltipTriggerContext.Provider>
  )
}

function TooltipTrigger<T extends ValidComponent = "button">(
  props: PolymorphicProps<T, KobalteTooltip.TooltipTriggerProps<T>>,
): JSX.Element {
  const ctx = useContext(TooltipTriggerContext)
  const [local, rest] = splitProps(props as { ref?: unknown }, ["ref"])
  return (
    <KobalteTooltip.Trigger
      {...(rest as PolymorphicProps<T, KobalteTooltip.TooltipTriggerProps<T>>)}
      ref={(el: HTMLElement) => {
        ctx?.setTrigger(el)
        if (typeof local.ref === "function") (local.ref as (node: HTMLElement) => void)(el)
      }}
    />
  )
}

function TooltipContent(props: TooltipContentProps): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return <KobalteTooltip.Content {...rest} class={local.class ? `oc-tooltip ${local.class}` : "oc-tooltip"} />
}

function TooltipExplainerContent(props: TooltipExplainerContentProps): JSX.Element {
  const [local, rest] = splitProps(props, ["heading", "description", "detail", "class"])
  return (
    <TooltipContent {...rest} class={local.class ? `oc-tooltip-explainer ${local.class}` : "oc-tooltip-explainer"}>
      <strong class="oc-tooltip-explainer__heading">{local.heading}</strong>
      <span class="oc-tooltip-explainer__description">{local.description}</span>
      <ResolvedSlot slot={local.detail}>
        {(content) => <div class="oc-tooltip-explainer__detail">{content()}</div>}
      </ResolvedSlot>
    </TooltipContent>
  )
}

/**
 * Canonical accessible tooltip parts.
 *
 * Kobalte owns delay, placement, trigger and dismissal semantics, while
 * `TooltipRoot` deterministically closes an open tooltip whenever `disabled`
 * becomes true or a foreground menu/dialog opens outside its trigger. The wrapped
 * Content always receives the shared `.oc-tooltip` visual recipe; feature classes
 * may arrange their internal copy but must not recreate the popup surface chrome.
 */
export const Tooltip = {
  Root: TooltipRoot,
  Trigger: TooltipTrigger,
  Portal: KobalteTooltip.Portal,
  Content: TooltipContent,
  ExplainerContent: TooltipExplainerContent,
}
