import * as KobaltePopover from "@kobalte/core/popover"
import { splitProps, type ComponentProps, type JSX } from "solid-js"

export type PopoverContentProps = ComponentProps<typeof KobaltePopover.Content>

function PopoverContent(props: PopoverContentProps): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return (
    <KobaltePopover.Content
      {...rest}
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
