import * as KobalteTooltip from "@kobalte/core/tooltip"
import { createEffect, createSignal, splitProps, type ComponentProps, type JSX } from "solid-js"
import { ResolvedSlot } from "./ResolvedSlot"

export type TooltipRootProps = ComponentProps<typeof KobalteTooltip.Root>
export type TooltipContentProps = ComponentProps<typeof KobalteTooltip.Content>
export type TooltipExplainerContentProps = Omit<TooltipContentProps, "children"> & {
  heading: JSX.Element
  description: JSX.Element
  /** Optional feature detail rendered below the description, inside the shared explainer rhythm. */
  detail?: JSX.Element
}

function TooltipRoot(props: TooltipRootProps): JSX.Element {
  const [local, rest] = splitProps(props, ["open", "defaultOpen", "onOpenChange", "disabled"])
  const [internalOpen, setInternalOpen] = createSignal(Boolean(local.defaultOpen))
  const isControlled = () => local.open !== undefined
  const resolvedOpen = () => (local.disabled ? false : Boolean(isControlled() ? local.open : internalOpen()))

  createEffect(() => {
    if (local.disabled && !isControlled() && internalOpen()) {
      setInternalOpen(false)
      local.onOpenChange?.(false)
    }
  })

  return (
    <KobalteTooltip.Root
      {...rest}
      disabled={local.disabled}
      open={resolvedOpen()}
      onOpenChange={(next) => {
        const effective = local.disabled ? false : next
        if (!isControlled()) setInternalOpen(effective)
        local.onOpenChange?.(effective)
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
 * becomes true. The wrapped Content always receives the shared `.oc-tooltip`
 * visual recipe; feature classes may arrange their internal copy but must not
 * recreate the popup surface chrome.
 */
export const Tooltip = {
  Root: TooltipRoot,
  Trigger: KobalteTooltip.Trigger,
  Portal: KobalteTooltip.Portal,
  Content: TooltipContent,
  ExplainerContent: TooltipExplainerContent,
}
