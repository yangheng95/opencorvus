import * as KobalteListbox from "@kobalte/core/listbox"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import { Key } from "@solid-primitives/keyed"
import { Match, Switch, splitProps, type JSX } from "solid-js"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { keyedListboxCollectionNodes } from "./listbox-collection"

export type ListboxDensity = "default" | "rich"

type RootProps<Option, OptGroup> = PolymorphicProps<"ul", KobalteListbox.ListboxRootProps<Option, OptGroup, "ul">> & {
  density: ListboxDensity
}

type ItemProps = PolymorphicProps<"li", KobalteListbox.ListboxItemProps<"li">>
type SectionProps = PolymorphicProps<"li", KobalteListbox.ListboxSectionProps<"li">>

function classes(base: string, feature?: string): string {
  return feature ? `${base} ${feature}` : base
}

export function ListboxRoot<Option, OptGroup = never>(props: RootProps<Option, OptGroup>): JSX.Element {
  let listboxEl: HTMLUListElement | undefined
  const [local, rest] = splitProps(props, [
    "class",
    "density",
    "ref",
    "children",
    "renderItem",
    "renderSection",
    "virtualized",
    "scrollToItem",
    "scrollRef",
  ])
  const useGroupedRender = () =>
    Boolean(rest.optionGroupChildren && !local.virtualized && !local.children)

  const assignRef = (element: HTMLUListElement) => {
    listboxEl = element
    if (typeof local.ref === "function") local.ref(element)
  }

  const scrollToKey = (key: string) => {
    if (local.scrollToItem) {
      local.scrollToItem(key)
      return
    }
    const container = local.scrollRef?.() ?? listboxEl
    container
      ?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }

  if (useGroupedRender()) {
    return (
      <KobalteListbox.Root<Option, OptGroup>
        {...rest}
        ref={assignRef}
        scrollRef={local.scrollRef}
        virtualized
        scrollToItem={scrollToKey}
        class={classes("oc-listbox", local.class)}
        data-density={local.density}
      >
        {(collection) => (
          <Key each={keyedListboxCollectionNodes([...collection()])} by="renderKey">
            {(entry) => (
              <Switch>
                <Match when={entry().node.type === "section"}>
                  {local.renderSection?.(entry().node as Parameters<NonNullable<typeof local.renderSection>>[0])}
                </Match>
                <Match when={entry().node.type === "item"}>
                  {local.renderItem?.(entry().node as Parameters<NonNullable<typeof local.renderItem>>[0])}
                </Match>
              </Switch>
            )}
          </Key>
        )}
      </KobalteListbox.Root>
    )
  }

  return (
    <KobalteListbox.Root<Option, OptGroup>
      {...rest}
      ref={assignRef}
      scrollRef={local.scrollRef}
      virtualized={local.virtualized}
      scrollToItem={local.scrollToItem}
      renderItem={local.renderItem}
      renderSection={local.renderSection}
      class={classes("oc-listbox", local.class)}
      data-density={local.density}
    >
      {local.children}
    </KobalteListbox.Root>
  )
}

export function ListboxItem(props: ItemProps): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  const selectionKeyDefaults: { "on:keydown": JSX.EventHandler<HTMLLIElement, KeyboardEvent> } = {
    "on:keydown": (event) => {
      if (
        event.defaultPrevented ||
        event.target !== event.currentTarget ||
        props.item.disabled ||
        isImeKeyboardEvent(event) ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return
      }
      if (event.key === "Enter" || event.key === " ") event.preventDefault()
    },
  }
  return (
    <KobalteListbox.Item<"li"> {...rest} {...selectionKeyDefaults} class={classes("oc-listbox-item", local.class)} />
  )
}

export function ListboxSection(props: SectionProps): JSX.Element {
  const [local, rest] = splitProps(props, ["class"])
  return <KobalteListbox.Section<"li"> {...rest} class={classes("oc-listbox-section", local.class)} />
}

export const ListboxItemDescription = KobalteListbox.ItemDescription
