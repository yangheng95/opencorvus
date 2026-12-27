import { createEffect, createUniqueId, splitProps, type JSX } from "solid-js"
import { useArmedConfirm } from "../../solid/armed-confirm"
import { isPlainEscapeKey } from "../../utils/keyboard"
import { Button, type ButtonProps } from "./Button"

export interface ArmedConfirmButtonProps
  extends Omit<
    ButtonProps,
    "aria-describedby" | "aria-label" | "aria-pressed" | "children" | "onBlur" | "onClick" | "title"
  > {
  label: string
  armedDescription: string
  confirmWindowMs?: number
  onConfirm: () => void
  onArmedChange?: (armed: boolean) => void
  children: JSX.Element
  confirmChildren: JSX.Element
}

export function ArmedConfirmButton(props: ArmedConfirmButtonProps): JSX.Element {
  const [local, buttonProps] = splitProps(props, [
    "label",
    "armedDescription",
    "confirmWindowMs",
    "onConfirm",
    "onArmedChange",
    "onKeyDown",
    "children",
    "confirmChildren",
  ])
  const confirm = useArmedConfirm(local.confirmWindowMs)
  const instanceID = createUniqueId()
  const descriptionID = () => `${instanceID}-armed-confirm-status`
  createEffect(() => {
    local.onArmedChange?.(confirm.armed())
  })

  return (
    <Button
      {...buttonProps}
      title={local.label}
      aria-label={local.label}
      aria-pressed={confirm.armed() ? "true" : "false"}
      aria-describedby={confirm.armed() ? descriptionID() : undefined}
      data-confirm={confirm.armed() ? "true" : undefined}
      onClick={(event) => {
        event.stopPropagation()
        confirm.confirm(local.onConfirm)
      }}
      onKeyDown={(event) => {
        if (confirm.armed() && !event.defaultPrevented && isPlainEscapeKey(event)) {
          event.preventDefault()
          event.stopPropagation()
          confirm.disarm()
          return
        }
        if (typeof local.onKeyDown === "function") {
          local.onKeyDown(event)
        } else if (Array.isArray(local.onKeyDown)) {
          local.onKeyDown[0](local.onKeyDown[1], event)
        }
      }}
      onBlur={confirm.disarm}
    >
      <span class="oc-armed-confirm-slot" data-confirm-slot="default" aria-hidden={confirm.armed() ? "true" : undefined}>
        {local.children}
      </span>
      <span class="oc-armed-confirm-slot" data-confirm-slot="confirm" aria-hidden={confirm.armed() ? undefined : "true"}>
        {local.confirmChildren}
      </span>
      <span id={descriptionID()} class="oc-armed-confirm-status" role="status" aria-live="polite">
        {confirm.armed() ? local.armedDescription : ""}
      </span>
    </Button>
  )
}
