import { For, onMount } from "solid-js"
import { t } from "../utils/i18n"
import { isPlainEscapeKey } from "../utils/keyboard"
import type { MarkdownNavigation } from "./TextPart"
import { Button } from "./ui/Button"
import { createSearchResultNavigation } from "./ui/SearchField"

export function MarkdownOutline(props: {
  id: string
  name: string
  navigation: MarkdownNavigation
  activeFragment?: string
  onSelect: (fragment: string) => void
  onClose: () => void
}) {
  let navElement: HTMLElement | undefined
  const outlineNavigation = createSearchResultNavigation(
    () => Array.from(navElement?.querySelectorAll<HTMLButtonElement>('[data-ui="markdown-outline-item"]:enabled') ?? []),
    {
      homeEnd: true,
      pageViewport: () => navElement,
      pageRow: (action) => action.closest<HTMLElement>("li"),
    },
  )

  onMount(() => {
    queueMicrotask(() => {
      if (!navElement?.isConnected) return
      const target =
        navElement.querySelector<HTMLButtonElement>('[data-ui="markdown-outline-item"][data-active="true"]:enabled') ??
        navElement.querySelector<HTMLButtonElement>('[data-ui="markdown-outline-item"]:enabled')
      target?.focus({ preventScroll: true })
    })
  })

  return (
    <nav
      ref={navElement}
      id={props.id}
      class="markdown-outline"
      data-ui="markdown-outline"
      aria-label={t("file_editor.contents_named", { name: props.name })}
      onKeyDown={(event) => {
        if (event.defaultPrevented || !isPlainEscapeKey(event)) return
        event.preventDefault()
        event.stopPropagation()
        props.onClose()
      }}
    >
      <ol>
        <For each={props.navigation.sections}>
          {(section) => {
            const isActive = () => Boolean(props.activeFragment && props.activeFragment === section.fragment)
            return (
              <li data-depth={section.depth}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  class="markdown-outline-link"
                  data-ui="markdown-outline-item"
                  data-active={isActive() ? "true" : undefined}
                  aria-current={isActive() ? "location" : undefined}
                  aria-keyshortcuts="ArrowUp ArrowDown Home End PageUp PageDown Escape"
                  onKeyDown={outlineNavigation.handleResultKeyDown}
                  onClick={() => props.onSelect(encodeURIComponent(section.fragment))}
                >
                  {section.label.trim() ? section.label : t("artifact.file.outline_untitled")}
                </Button>
              </li>
            )
          }}
        </For>
      </ol>
    </nav>
  )
}
