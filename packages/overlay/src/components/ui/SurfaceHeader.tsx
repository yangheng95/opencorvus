import { Show, children, splitProps } from "solid-js"
import type { JSX } from "solid-js"
import { hasResolvedSlot, ResolvedSlot } from "./ResolvedSlot"

export const SURFACE_HEADER_VARIANTS = ["panel", "settings-group"] as const

export type SurfaceHeaderVariant = (typeof SURFACE_HEADER_VARIANTS)[number]

export interface SurfaceHeaderProps extends Omit<JSX.HTMLAttributes<HTMLElement>, "class" | "classList" | "title"> {
  variant: SurfaceHeaderVariant
  title?: JSX.Element
  actions?: JSX.Element
}

export function SurfaceHeader(props: SurfaceHeaderProps): JSX.Element {
  const [local, headerProps] = splitProps(props, ["variant", "title", "actions"])
  const title = children(() => local.title)
  const hasTitle = () => hasResolvedSlot(title())

  return (
    <header
      {...headerProps}
      class="oc-surface-header"
      data-surface={local.variant}
      data-title={hasTitle() ? "true" : "false"}
    >
      <Show when={hasTitle()}>
        <span class="oc-surface-header__title">{title()}</span>
      </Show>
      <ResolvedSlot slot={local.actions}>
        {(content) => <span class="oc-surface-header__actions">{content()}</span>}
      </ResolvedSlot>
    </header>
  )
}
