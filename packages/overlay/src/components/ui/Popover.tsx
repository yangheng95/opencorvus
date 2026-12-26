import * as KobaltePopover from "@kobalte/core/popover"
import { splitProps, type ComponentProps, type JSX } from "solid-js"
import { containDismissableLayerEscape, isPlainEscapeKey } from "../../utils/keyboard"

export type PopoverContentProps = ComponentProps<typeof KobaltePopover.Content>

function PopoverContent(props: PopoverContentProps): JSX.Element {
  const [local, rest] = splitProps(props, ["class", "onEscapeKeyDown", "onKeyDown"])
  return (
    <KobaltePopover.Content
      {...rest}
      onKeyDown={(event) => {
        if (typeof local.onKeyDown === "function") local.onKeyDown(event)
        else if (Array.isArray(local.onKeyDown)) local.onKeyDown[0](local.onKeyDown[1], event)
        containDismissableLayerEscape(event)
      }}
      onEscapeKeyDown={(event) => {
        if (!isPlainEscapeKey(event)) {
          event.preventDefault()
          return
        }
        local.onEscapeKeyDown?.(event)
      }}
      class={local.class ? `oc-popover ${local.class}` : "oc-popover"}
    />
  )
}

/** Focus the popover container itself (tabIndex=-1, outline:none) instead of the
 *  first inner tabbable control so pointer-opened non-modal popovers clear stale
 *  focus from sibling triggers while keeping Tab and Escape scoped to the dialog. */
export function focusPopoverContainer(event: Event): void {
  event.preventDefault()
  const target =
    event.currentTarget instanceof HTMLElement
      ? event.currentTarget
      : event.target instanceof HTMLElement
        ? event.target
        : null
  target?.focus({ preventScroll: true })
}

/** Canonical accessible non-modal disclosure surface. */
export const Popover = {
  Root: KobaltePopover.Root,
  Anchor: KobaltePopover.Anchor,
  Trigger: KobaltePopover.Trigger,
  Portal: KobaltePopover.Portal,
  Content: PopoverContent,
}
