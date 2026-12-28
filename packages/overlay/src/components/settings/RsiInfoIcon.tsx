import { createMemo, For, Show, type ComponentProps } from "solid-js"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import type { LucideIconName } from "../ui/Icon.lucide"
import { focusPopoverContainer, Popover } from "../ui/Popover"

export interface RsiInfoEntry {
  label: string
  value: string
  mono?: boolean
}

interface RsiInfoIconProps {
  label: string
  heading?: string
  entries: readonly RsiInfoEntry[]
  note?: string
  icon?: LucideIconName
  placement?: ComponentProps<typeof Popover.Root>["placement"]
  dataUi?: string
  class?: string
}

export function RsiInfoIcon(props: RsiInfoIconProps) {
  const entries = createMemo(() => props.entries.filter((entry) => entry.value.trim().length > 0))
  const hasContent = createMemo(() => entries().length > 0 || Boolean(props.note?.trim()))

  return (
    <Show when={hasContent()}>
      <Popover.Root placement={props.placement ?? "top-end"} gutter={6} fitViewport>
        <Popover.Trigger
          as={Button}
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          class={props.class ? `rsi-info-icon ${props.class}` : "rsi-info-icon"}
          data-ui={props.dataUi}
          aria-label={props.label}
          onClick={(event: MouseEvent) => event.stopPropagation()}
        >
          <Icon name={props.icon ?? "info-circle"} size="compact" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            class="rsi-kv-tooltip"
            data-ui={props.dataUi ? `${props.dataUi}-details` : "rsi-kv-details"}
            aria-label={props.heading ?? props.label}
            onOpenAutoFocus={focusPopoverContainer}
            style={{ "max-block-size": "var(--kb-popper-content-available-height)", "overflow-y": "auto" }}
          >
            <Show when={props.heading}>
              {(heading) => <strong class="rsi-kv-tooltip__heading">{heading()}</strong>}
            </Show>
            <Show when={entries().length > 0}>
              <dl class="rsi-kv-tooltip__rows">
                <For each={entries()}>
                  {(entry) => (
                    <div class="rsi-kv-tooltip__row">
                      <dt>{entry.label}</dt>
                      <dd data-mono={entry.mono ? "true" : undefined}>{entry.value}</dd>
                    </div>
                  )}
                </For>
              </dl>
            </Show>
            <Show when={props.note}>
              {(note) => <p class="rsi-kv-tooltip__note">{note()}</p>}
            </Show>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </Show>
  )
}
