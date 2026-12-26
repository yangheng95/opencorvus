import * as KobalteMenubar from "@kobalte/core/menubar"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import { onCleanup, splitProps, type ComponentProps, type JSX, type ValidComponent } from "solid-js"
import { containDismissableLayerEscape, guardModifiedMenuTriggerKey, isPlainEscapeKey } from "../../utils/keyboard"

function classes(base: string, feature?: string): string {
  return feature ? `${base} ${feature}` : base
}

function MenubarTrigger<T extends ValidComponent = "button">(
  props: PolymorphicProps<T, KobalteMenubar.MenubarTriggerProps<T>>,
): JSX.Element {
  let boundNode: HTMLElement | undefined
  const onTriggerKeyDown = (event: KeyboardEvent) => {
    guardModifiedMenuTriggerKey(event, true)
  }
  const bindNode = (node: HTMLElement | undefined) => {
    if (boundNode === node) return
    boundNode?.removeEventListener("keydown", onTriggerKeyDown)
    boundNode = node
    boundNode?.addEventListener("keydown", onTriggerKeyDown)
  }
  onCleanup(() => bindNode(undefined))
  return (
    <KobalteMenubar.Trigger<T>
      {...props}
      ref={(node) => {
        const element: unknown = node
        bindNode(element != null && typeof element === "object" && element instanceof HTMLElement ? element : undefined)
        if (typeof props.ref === "function") (props.ref as (element: typeof node) => void)(node)
      }}
    />
  )
}

function MenubarContent(props: ComponentProps<typeof KobalteMenubar.Content>): JSX.Element {
  const [local, rest] = splitProps(props, ["class", "onEscapeKeyDown", "onKeyDown"])
  return (
    <KobalteMenubar.Content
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

function MenubarItem(props: ComponentProps<typeof KobalteMenubar.Item>): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return <KobalteMenubar.Item {...rest} class={classes("oc-menu-item", local.class)} />
}

function MenubarRadioItem(props: ComponentProps<typeof KobalteMenubar.RadioItem>): JSX.Element {
  const [local, rest] = splitProps(props, ["class", "closeOnSelect"])
  return (
    <KobalteMenubar.RadioItem
      {...rest}
      closeOnSelect={local.closeOnSelect ?? true}
      class={classes("oc-menu-item", local.class)}
    />
  )
}

function MenubarSeparator(props: ComponentProps<typeof KobalteMenubar.Separator>): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return <KobalteMenubar.Separator {...rest} class={classes("oc-menu-separator", local.class)} />
}

/** Canonical accessible desktop menubar behavior composed with the shared menu recipe. */
export const Menubar = {
  Root: KobalteMenubar.Root,
  Menu: KobalteMenubar.Menu,
  Trigger: MenubarTrigger,
  Content: MenubarContent,
  Item: MenubarItem,
  Group: KobalteMenubar.Group,
  GroupLabel: KobalteMenubar.GroupLabel,
  Separator: MenubarSeparator,
  RadioGroup: KobalteMenubar.RadioGroup,
  RadioItem: MenubarRadioItem,
}
