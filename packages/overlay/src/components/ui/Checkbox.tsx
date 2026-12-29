import * as KobalteCheckbox from "@kobalte/core/checkbox"
import { createUniqueId, Show, splitProps, type ComponentProps, type JSX } from "solid-js"
import { Icon } from "./Icon"
import { ResolvedSlot } from "./ResolvedSlot"

export interface CheckboxProps extends Omit<ComponentProps<typeof KobalteCheckbox.Root>, "children"> {
  inputID?: string
  description?: string
  children?: JSX.Element
}

/** Canonical checkbox for discrete multi-selection. */
export function Checkbox(props: CheckboxProps): JSX.Element {
  const [local, rest] = splitProps(props, [
    "class",
    "children",
    "inputID",
    "description",
    "aria-label",
    "aria-keyshortcuts",
    "onClick",
  ])
  const defaultInputID = `checkbox-input-${createUniqueId()}`
  const inputID = () => local.inputID ?? defaultInputID
  const className = () => (local.class ? `oc-checkbox ${local.class}` : "oc-checkbox")
  let inputElement: HTMLInputElement | undefined

  const handleRootClick: JSX.EventHandlerUnion<HTMLDivElement, MouseEvent> = (event) => {
    if (typeof local.onClick === "function") local.onClick(event)
    else if (Array.isArray(local.onClick)) local.onClick[0](local.onClick[1], event)
    if (event.defaultPrevented || rest.disabled || rest.readOnly) return
    if (!inputElement || inputElement.disabled || inputElement.readOnly) return
    const interactiveSelector =
      'label, .oc-checkbox-control, input, a, button, textarea, select, [role="button"], [role="link"]'
    const composedPath = typeof event.composedPath === "function" ? event.composedPath() : []
    if (composedPath.some((node) => node instanceof Element && node.matches(interactiveSelector))) {
      return
    }
    const target = event.target
    if (target instanceof Element && target.closest(interactiveSelector)) {
      return
    }
    inputElement.click()
    inputElement.focus()
  }

  return (
    <KobalteCheckbox.Root {...rest} class={className()} onClick={handleRootClick}>
      <KobalteCheckbox.Input
        ref={inputElement}
        id={inputID()}
        aria-label={local["aria-label"]}
        aria-keyshortcuts={local["aria-keyshortcuts"]}
      />
      <KobalteCheckbox.Control class="oc-checkbox-control">
        <KobalteCheckbox.Indicator class="oc-checkbox-indicator">
          <Icon name="check" size="compact" />
        </KobalteCheckbox.Indicator>
      </KobalteCheckbox.Control>
      <ResolvedSlot slot={local.children}>
        {(content) => <KobalteCheckbox.Label class="oc-checkbox-label">{content()}</KobalteCheckbox.Label>}
      </ResolvedSlot>
      <Show when={local.description}>
        <KobalteCheckbox.Description as="label" for={inputID()} class="oc-checkbox-description">
          {local.description}
        </KobalteCheckbox.Description>
      </Show>
    </KobalteCheckbox.Root>
  )
}
