import * as KobalteDropdownMenu from "@kobalte/core/dropdown-menu"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import { onCleanup, splitProps, type ComponentProps, type JSX, type ValidComponent } from "solid-js"
import { containDismissableLayerEscape, guardModifiedMenuTriggerKey, isPlainEscapeKey } from "../../utils/keyboard"

function classes(base: string, feature?: string): string {
  return feature ? `${base} ${feature}` : base
}

function MenuRoot(props: ComponentProps<typeof KobalteDropdownMenu.Root>): JSX.Element {
  const [local, rest] = splitProps(props, ["autoUpdateAnimationFrame"])
  return (
    <KobalteDropdownMenu.Root
      {...rest}
      autoUpdateAnimationFrame={local.autoUpdateAnimationFrame ?? typeof requestAnimationFrame === "function"}
    />
  )
}

function MenuTrigger<T extends ValidComponent = "button">(
  props: PolymorphicProps<T, KobalteDropdownMenu.DropdownMenuTriggerProps<T>>,
): JSX.Element {
  let boundNode: HTMLElement | undefined
  const onTriggerKeyDown = (event: KeyboardEvent) => {
    guardModifiedMenuTriggerKey(event, false)
  }
  const bindNode = (node: HTMLElement | undefined) => {
    if (boundNode === node) return
    boundNode?.removeEventListener("keydown", onTriggerKeyDown)
    boundNode = node
    boundNode?.addEventListener("keydown", onTriggerKeyDown)
  }
  onCleanup(() => bindNode(undefined))
  return (
    <KobalteDropdownMenu.Trigger<T>
      {...props}
      ref={(node) => {
        const element: unknown = node
        bindNode(element != null && typeof element === "object" && element instanceof HTMLElement ? element : undefined)
        if (typeof props.ref === "function") (props.ref as (element: typeof node) => void)(node)
      }}
    />
  )
}

function MenuContent(props: ComponentProps<typeof KobalteDropdownMenu.Content>): JSX.Element {
  const [local, rest] = splitProps(props, ["class", "onEscapeKeyDown", "onKeyDown"])
  return (
    <KobalteDropdownMenu.Content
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
      class={classes("oc-menu", local.class)}
    />
  )
}

function MenuSubContent(props: ComponentProps<typeof KobalteDropdownMenu.SubContent>): JSX.Element {
  const [local, rest] = splitProps(props, ["class", "onEscapeKeyDown", "onKeyDown"])
  return (
    <KobalteDropdownMenu.SubContent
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
      class={classes("oc-menu", local.class)}
    />
  )
}

function MenuItem(props: ComponentProps<typeof KobalteDropdownMenu.Item>): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return <KobalteDropdownMenu.Item {...rest} class={classes("oc-menu-item", local.class)} />
}

function MenuCheckboxItem(props: ComponentProps<typeof KobalteDropdownMenu.CheckboxItem>): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return <KobalteDropdownMenu.CheckboxItem {...rest} class={classes("oc-menu-item", local.class)} />
}

function MenuRadioItem(props: ComponentProps<typeof KobalteDropdownMenu.RadioItem>): JSX.Element {
  const [local, rest] = splitProps(props, ["class", "closeOnSelect"])
  return (
    <KobalteDropdownMenu.RadioItem
      {...rest}
      closeOnSelect={local.closeOnSelect ?? true}
      class={classes("oc-menu-item", local.class)}
    />
  )
}

function MenuSubTrigger(props: ComponentProps<typeof KobalteDropdownMenu.SubTrigger>): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return <KobalteDropdownMenu.SubTrigger {...rest} class={classes("oc-menu-item", local.class)} />
}

function MenuSeparator(props: ComponentProps<typeof KobalteDropdownMenu.Separator>): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return <KobalteDropdownMenu.Separator {...rest} class={classes("oc-menu-separator", local.class)} />
}

/** Canonical accessible command-menu parts and visual recipes. */
export const DropdownMenu = {
  Root: MenuRoot,
  Trigger: MenuTrigger,
  Portal: KobalteDropdownMenu.Portal,
  Content: MenuContent,
  Item: MenuItem,
  Separator: MenuSeparator,
  Sub: KobalteDropdownMenu.Sub,
  SubTrigger: MenuSubTrigger,
  SubContent: MenuSubContent,
  CheckboxItem: MenuCheckboxItem,
  RadioGroup: KobalteDropdownMenu.RadioGroup,
  RadioItem: MenuRadioItem,
}
