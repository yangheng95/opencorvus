import * as Select from "@kobalte/core/select"
import { createEffect, createSignal, Show, type JSX } from "solid-js"
import { Icon } from "./Icon"
import { Tooltip } from "./Tooltip"
import { useTextFieldControlProps } from "./TextField"
import { guardModifiedMenuTriggerKey, containDismissableLayerEscape, isImeKeyboardEvent, isPlainEscapeKey } from "../../utils/keyboard"
import { topLayerPortalMount } from "../../utils/top-layer"

type SelectDataAttributes = Record<string, string | undefined>
type SelectControlVariant = "control" | "composer"

export interface SelectControlProps<T extends object> {
  options: T[]
  value: T | null
  onChange: (next: T | null) => void
  renderValue: (selected: T | null) => JSX.Element
  renderOptionLabel: (option: T) => JSX.Element
  optionValue?: keyof T | ((option: T) => string | number)
  optionTextValue?: keyof T | ((option: T) => string)
  renderOptionDescription?: (option: T) => JSX.Element | undefined
  renderOptionTooltip?: (option: T) => JSX.Element | undefined
  optionData?: (option: T) => SelectDataAttributes
  class?: string
  variant?: SelectControlVariant
  id?: string
  triggerID?: string
  triggerTitle?: string
  triggerDataUI?: string
  triggerTestID?: string
  triggerRef?: (el: HTMLButtonElement) => void
  ariaLabel?: string
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  invalid?: boolean
  errorMessageID?: string
  disabled?: boolean
  readOnly?: boolean
  ariaBusy?: boolean
  disallowEmptySelection?: boolean
  gutter?: number
  sameWidth?: boolean
}

function withClass(base: string, extra?: string): string {
  return extra ? `${base} ${extra}` : base
}

export function SelectControl<T extends object>(props: SelectControlProps<T>): JSX.Element {
  let trigger: HTMLButtonElement | undefined
  const [open, setOpen] = createSignal(false)
  const variant = () => props.variant ?? "control"
  const textFieldControl = useTextFieldControlProps()
  const ariaDescribedBy = () => props.ariaDescribedBy ?? textFieldControl.describedBy()
  const invalid = () => props.invalid ?? textFieldControl.invalid()
  const errorMessageID = () => props.errorMessageID ?? textFieldControl.errorMessageID()
  const shouldWrapOptionCopy = () => !!props.renderOptionDescription

  createEffect(() => {
    if (props.readOnly && open()) setOpen(false)
  })

  function SelectControlItem(itemProps: Select.SelectRootItemComponentProps<T>): JSX.Element {
    const selectionContext = Select.useSelectContext()
    const option = () => itemProps.item.rawValue
    const description = () => props.renderOptionDescription?.(option())
    const tooltip = () => props.renderOptionTooltip?.(option())
    const optionData = () => props.optionData?.(option()) ?? {}
    const optionCopy = () => (
      <>
        <Select.ItemLabel class="oc-select-option-label">{props.renderOptionLabel(option())}</Select.ItemLabel>
        <Show when={description()}>{(value) => <small>{value()}</small>}</Show>
      </>
    )
    const dismissSelection = (event?: KeyboardEvent) => {
      if (selectionContext.isDisabled() || itemProps.item.disabled) return
      event?.preventDefault()
      selectionContext.close()
    }
    return (
      <Select.Item
        item={itemProps.item}
        class="oc-select-option"
        data-variant={variant()}
        {...optionData()}
        onClick={(event) => {
          if (!event.defaultPrevented && event.button === 0) dismissSelection()
        }}
        onKeyDown={(event) => {
          if (
            !event.defaultPrevented &&
            !isImeKeyboardEvent(event) &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            (event.key === "Enter" || event.key === " ")
          ) {
            dismissSelection(event)
          }
        }}
      >
        <Show
          when={tooltip()}
          fallback={
            <Show when={shouldWrapOptionCopy()} fallback={optionCopy()}>
              <span class="oc-select-option-copy">{optionCopy()}</span>
            </Show>
          }
        >
          {(tooltipCopy) => (
            <Tooltip.Root openDelay={180} closeDelay={80} placement="left" gutter={8}>
              <Tooltip.Trigger as="span" class="oc-select-option-copy">
                {optionCopy()}
              </Tooltip.Trigger>
              <Tooltip.Portal mount={topLayerPortalMount(trigger)}>
                <Tooltip.Content class="oc-select-option-tooltip">{tooltipCopy()}</Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          )}
        </Show>
        <Select.ItemIndicator class="oc-select-indicator">
          <Icon name="check" size="compact" />
        </Select.ItemIndicator>
      </Select.Item>
    )
  }

  return (
    <Select.Root<T>
      id={props.id}
      class={withClass("oc-select", props.class)}
      options={props.options}
      optionValue={props.optionValue}
      optionTextValue={props.optionTextValue}
      value={props.value}
      open={!props.readOnly && open()}
      onOpenChange={(next) => {
        if (props.readOnly) {
          setOpen(false)
          return
        }
        setOpen(next)
      }}
      onChange={(next) => {
        if (!props.readOnly) props.onChange(next)
      }}
      allowDuplicateSelectionEvents={false}
      placeholder={props.renderValue(null)}
      itemComponent={SelectControlItem}
      disabled={props.disabled}
      readOnly={props.readOnly}
      disallowEmptySelection={props.disallowEmptySelection}
      gutter={props.gutter ?? 4}
      sameWidth={props.sameWidth ?? true}
    >
      <Select.Trigger
        id={props.triggerID}
        class="oc-select-trigger"
        data-variant={variant()}
        title={props.triggerTitle}
        data-ui={props.triggerDataUI}
        data-testid={props.triggerTestID}
        aria-label={props.ariaLabel}
        aria-labelledby={props.ariaLabelledBy}
        aria-describedby={ariaDescribedBy()}
        aria-invalid={invalid() ? "true" : undefined}
        aria-errormessage={invalid() ? errorMessageID() : undefined}
        aria-disabled={props.readOnly || undefined}
        aria-busy={props.ariaBusy || undefined}
        on:keydown={(event) => {
          if (guardModifiedMenuTriggerKey(event, true)) return
          if (event.key === "Escape" && !isPlainEscapeKey(event)) event.stopPropagation()
        }}
        ref={(element) => {
          trigger = element
          props.triggerRef?.(element)
        }}
      >
        <Select.Value<T> class="oc-select-value">{() => props.renderValue(props.value)}</Select.Value>
        <Select.Icon class="oc-select-icon">
          <Icon name="chevron-down" size="compact" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal mount={topLayerPortalMount(trigger)}>
        <Select.Content
          class="oc-select-content"
          data-variant={variant()}
          data-same-width={props.sameWidth !== false ? "true" : undefined}
          onKeyDown={(event) => {
            containDismissableLayerEscape(event)
          }}
          on:keydown={(event) => {
            if (event.key === "Escape" && !isPlainEscapeKey(event)) event.stopPropagation()
          }}
        >
          <Select.Listbox class="oc-select-listbox" data-variant={variant()} />
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  )
}
