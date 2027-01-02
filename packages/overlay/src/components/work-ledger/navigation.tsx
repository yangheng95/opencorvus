import { Tooltip } from "../ui/Tooltip"
import { DropdownMenu } from "../ui/DropdownMenu"
import { createEffect, createSignal, onCleanup, type ComponentProps, type JSX } from "solid-js"
import { Icon, type IconName } from "../ui/Icon"
import { Button } from "../ui/Button"
import { ResolvedSlot } from "../ui/ResolvedSlot"

function isSettingsSidebarControl(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("#configSidebar")
}

export function WorkLedgerNavigationAction(props: {
  "data-ui": string
  icon: IconName
  label: string
  description: string
  trailing?: JSX.Element
  tooltipDetail?: JSX.Element
  onTooltipOpenChange?: (open: boolean) => void
  disabled?: boolean
  active?: boolean
  onClick: () => void
}) {
  const [hintOpen, setHintOpen] = createSignal(false)
  const [hintSuppressed, setHintSuppressed] = createSignal(false)
  let suppressNextFocus = false
  const tooltipOpen = () => hintOpen() && !hintSuppressed()
  createEffect(() => props.onTooltipOpenChange?.(tooltipOpen()))

  createEffect(() => {
    if (!hintOpen()) return
    const onFocusIn = (event: FocusEvent) => {
      if (isSettingsSidebarControl(event.target)) setHintOpen(false)
    }
    document.addEventListener("focusin", onFocusIn, true)
    onCleanup(() => document.removeEventListener("focusin", onFocusIn, true))
  })

  return (
    <Tooltip.Root
      open={tooltipOpen()}
      disabled={hintSuppressed()}
      onOpenChange={(open) =>
        setHintOpen(open && !hintSuppressed() && !suppressNextFocus && !isSettingsSidebarControl(document.activeElement))
      }
      openDelay={450}
      closeDelay={60}
      placement="right"
      gutter={10}
      fitViewport
    >
      <Tooltip.Trigger
        as={Button}
        type="button"
        variant="ghost"
        size="sm"
        tone="neutral"
        class="sidebar-codex-action oc-navigation-row"
        data-ui={props["data-ui"]}
        data-active={props.active ? "true" : undefined}
        aria-current={props.active ? "page" : undefined}
        aria-label={props.label}
        disabled={props.disabled}
        onPointerMove={() => {
          if (!suppressNextFocus && !hintSuppressed()) return
          suppressNextFocus = false
          setHintSuppressed(false)
        }}
        onPointerDown={() => {
          suppressNextFocus = true
          setHintSuppressed(true)
          setHintOpen(false)
        }}
        onPointerLeave={() => {
          setHintSuppressed(false)
        }}
        onFocus={() => {
          if (!suppressNextFocus) return
          suppressNextFocus = false
          setHintSuppressed(true)
          setHintOpen(false)
        }}
        onBlur={() => {
          if (!suppressNextFocus) setHintSuppressed(false)
          setHintOpen(false)
        }}
        onClick={() => {
          suppressNextFocus = true
          setHintSuppressed(true)
          setHintOpen(false)
          props.onClick()
        }}
      >
        <Icon name={props.icon} size="medium" />
        <span class="sidebar-codex-action-label">{props.label}</span>
        <ResolvedSlot slot={props.trailing}>
          {(content) => <span class="sidebar-codex-action-trailing">{content()}</span>}
        </ResolvedSlot>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.ExplainerContent
          class="work-ledger-navigation-tooltip"
          data-ui={`${props["data-ui"]}-tooltip`}
          heading={props.label}
          description={props.description}
          detail={props.tooltipDetail}
        />
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export function WorkLedgerMenuButtonItem(props: ComponentProps<typeof DropdownMenu.Item>) {
  return <DropdownMenu.Item {...props} as="button" />
}
