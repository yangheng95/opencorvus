import { createEffect, createMemo, onCleanup, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"
import type { ComposerSlashOption, ComposerSlashOptionSource } from "../services/composer-command"
import { t } from "../utils/i18n"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { ListboxItem, ListboxRoot, ListboxSection } from "./ui/Listbox"

export interface ComposerCommandMenuProps {
  options: ComposerSlashOption[]
  selectedKey: string
  enterRunsSelected?: boolean
  loading?: boolean
  error?: string
  onRetry?: () => void
  onHighlight: (option: ComposerSlashOption) => void
  onSelect: (option: ComposerSlashOption) => void
}

interface ComposerCommandGroup {
  source: ComposerSlashOptionSource
  label: string
  options: ComposerSlashOption[]
}

function sourceGroupLabel(source: ComposerSlashOptionSource): string {
  switch (source) {
    case "local":
      return t("chat.command.group_local")
    case "mcp":
      return t("chat.command.group_mcp")
    default:
      return t("chat.command.group_custom")
  }
}

function sourceBadgeLabel(source: ComposerSlashOptionSource): string {
  switch (source) {
    case "local":
      return t("chat.command.badge_local")
    case "mcp":
      return t("chat.command.badge_mcp")
    default:
      return t("chat.command.badge_custom")
  }
}

export function ComposerCommandMenu(props: ComposerCommandMenuProps) {
  let anchorMarker!: HTMLSpanElement
  let menuElement!: HTMLDivElement
  let listboxElement: HTMLUListElement | undefined
  let revealSelectedFrame: number | undefined

  const groups = createMemo<ComposerCommandGroup[]>(() => {
    const order: ComposerSlashOptionSource[] = ["command", "mcp", "local"]
    return order
      .map((source) => ({
        source,
        label: sourceGroupLabel(source),
        options: props.options.filter((option) => option.source === source),
      }))
      .filter((group) => group.options.length > 0)
  })

  createEffect(() => {
    if (!props.selectedKey) return
    if (revealSelectedFrame !== undefined) window.cancelAnimationFrame(revealSelectedFrame)
    revealSelectedFrame = window.requestAnimationFrame(() => {
      revealSelectedFrame = undefined
      if (!listboxElement?.isConnected) return
      listboxElement
        .querySelector<HTMLElement>(".composer-mention-option[data-selected]")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" })
    })
  })

  onCleanup(() => {
    if (revealSelectedFrame !== undefined) window.cancelAnimationFrame(revealSelectedFrame)
  })

  const availableHeightOnFrame = createAnimationFrameScheduler(() => {
    if (!menuElement?.isConnected || !anchorMarker?.isConnected) return
    const anchor = anchorMarker.parentElement
    const panel = menuElement.querySelector<HTMLElement>(".composer-mention-panel")
    if (!anchor || !panel) return

    const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale")) || 1
    const anchorRect = anchor.getBoundingClientRect()
    const verticalAnchor = anchor.closest<HTMLElement>(".chat-input-shell, #chatForm, .side-chat-form") ?? anchor
    const verticalRect = verticalAnchor.getBoundingClientRect()
    const gap = Math.round(8 * scale)
    const margin = Math.round(12 * scale)
    const titlebarBottom = document.querySelector<HTMLElement>(".titlebar")?.getBoundingClientRect().bottom ?? 0
    const topInset = Math.max(margin, Math.ceil(titlebarBottom) + gap)
    const width = Math.min(420 * scale, Math.max(260 * scale, anchorRect.width), Math.max(200, window.innerWidth - 16))
    const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - width - 8))
    const spaceAbove = Math.max(0, Math.floor(verticalRect.top - gap - topInset))
    const spaceBelow = Math.max(0, Math.floor(window.innerHeight - verticalRect.bottom - gap - margin))
    const openBelow = spaceAbove < Math.ceil(120 * scale) && spaceBelow > spaceAbove

    menuElement.style.position = "fixed"
    menuElement.style.left = `${Math.round(left)}px`
    menuElement.style.width = `${Math.round(width)}px`
    menuElement.style.minWidth = "0px"
    menuElement.style.zIndex = "var(--ui-z-popover)"
    if (openBelow) {
      menuElement.style.top = `${Math.round(verticalRect.bottom + gap)}px`
      menuElement.style.bottom = "auto"
    } else {
      menuElement.style.top = "auto"
      menuElement.style.bottom = `${Math.max(margin, Math.round(window.innerHeight - verticalRect.top + gap))}px`
    }

    const availableMenuHeight = openBelow ? spaceBelow : spaceAbove
    menuElement.style.setProperty("--composer-mention-menu-available-height", `${availableMenuHeight}px`)

    const listbox = menuElement.querySelector<HTMLElement>(".composer-mention-listbox")
    if (!listbox) {
      delete menuElement.dataset.compact
      menuElement.style.setProperty("--composer-mention-listbox-available-height", `${availableMenuHeight}px`)
      return
    }
    const panelRect = panel.getBoundingClientRect()
    const listboxRect = listbox?.getBoundingClientRect()
    const menuChromeHeight = listboxRect ? Math.max(0, panelRect.height - listboxRect.height) : 0
    const availableListboxHeight = Math.max(0, Math.floor(availableMenuHeight - menuChromeHeight))
    const compact = Boolean(listbox) && availableListboxHeight < Math.ceil(72 * scale)
    if (compact) menuElement.dataset.compact = "true"
    else delete menuElement.dataset.compact
    menuElement.style.setProperty("--composer-mention-listbox-available-height", `${availableListboxHeight}px`)
    if (props.selectedKey && listbox) {
      window.requestAnimationFrame(() => {
        if (!listboxElement?.isConnected) return
        listboxElement
          .querySelector<HTMLElement>(".composer-mention-option[data-selected]")
          ?.scrollIntoView({ block: "nearest", inline: "nearest" })
      })
    }
  })

  onMount(() => {
    const panel = menuElement?.querySelector<HTMLElement>(".composer-mention-panel")
    const anchor = anchorMarker?.parentElement
    if (!panel || !anchor) return

    const observer = new ResizeObserver(availableHeightOnFrame.schedule)
    observer.observe(anchor)
    observer.observe(panel)
    window.addEventListener("resize", availableHeightOnFrame.schedule)
    window.addEventListener("scroll", availableHeightOnFrame.schedule, true)
    availableHeightOnFrame.schedule()

    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener("resize", availableHeightOnFrame.schedule)
      window.removeEventListener("scroll", availableHeightOnFrame.schedule, true)
      availableHeightOnFrame.cancel()
    })
  })

  return (
    <>
      <span ref={anchorMarker} hidden aria-hidden="true" />
      <Portal>
        <div
          ref={menuElement}
          class="composer-mention-menu composer-slash-menu"
          data-ui="composer-slash-menu"
          onPointerDown={(event) => event.preventDefault()}
        >
      <div class="oc-menu composer-mention-panel">
        <div class="composer-mention-menu-header oc-section-heading">
          <span>{t("chat.command.title")}</span>
          <Show when={groups().length > 0}>
            <span class="composer-mention-menu-hint">
              {t(props.enterRunsSelected ? "chat.command.keyboard_hint" : "chat.mention.keyboard_hint")}
            </span>
          </Show>
        </div>
        <Show when={props.error}>
          {(message) => (
            <div class="composer-slash-menu-feedback" role="alert">
              <span>{message()}</span>
              <Show when={props.onRetry}>
                <Button type="button" variant="ghost" size="mini" tone="neutral" onClick={() => props.onRetry?.()}>
                  {t("common.retry")}
                </Button>
              </Show>
            </div>
          )}
        </Show>
        <Show when={props.loading && groups().length > 0}>
          <div class="composer-mention-empty" role="status">
            {t("chat.command.loading")}
          </div>
        </Show>
        <Show
          when={groups().length > 0}
          fallback={
            <div class="composer-mention-empty" data-ui="composer-slash-empty" role="status">
              {props.loading ? t("chat.command.loading") : t("chat.command.empty")}
            </div>
          }
        >
          <ListboxRoot<ComposerSlashOption, ComposerCommandGroup>
            ref={listboxElement}
            id="composerSlashListbox"
            class="composer-mention-listbox"
            density="rich"
            data-ui="composer-slash-listbox"
            aria-label={t("chat.command.aria_label")}
            options={groups()}
            optionGroupChildren="options"
            value={props.selectedKey ? [props.selectedKey] : []}
            optionValue={(option) => option.key}
            optionTextValue={(option) => option.searchText}
            disallowEmptySelection
            allowDuplicateSelectionEvents
            shouldFocusWrap
            onChange={(keys) => {
              const key = [...keys][0]
              const option = props.options.find((candidate) => candidate.key === key)
              if (option) props.onSelect(option)
            }}
            renderSection={(section) => (
              <ListboxSection
                class="composer-mention-group"
                data-ui="composer-slash-group"
                data-command-source={section.rawValue.source}
              >
                <span>{section.rawValue.label}</span>
              </ListboxSection>
            )}
            renderItem={(node) => {
              const option = node.rawValue as ComposerSlashOption
              return (
                <ListboxItem
                  item={node}
                  id={`composerSlashOption-${encodeURIComponent(option.key)}`}
                  class="composer-mention-option"
                  data-ui="composer-slash-option"
                  data-command-name={option.name}
                  data-command-source={option.source}
                  onPointerEnter={() => props.onHighlight(option)}
                >
                  <span class="composer-mention-option-icon" aria-hidden="true">
                    <Icon
                      name={option.source === "mcp" ? "config-skill" : option.source === "local" ? "terminal-powershell" : "terminal"}
                      size="medium"
                    />
                  </span>
                  <span class="composer-mention-option-copy">
                    <span class="composer-slash-option-heading">
                      <span class="composer-mention-option-label">/{option.name}</span>
                      <Show when={option.argumentHint}>
                        {(hint) => <span class="composer-slash-option-args">{hint()}</span>}
                      </Show>
                    </span>
                    <Show when={option.description}>
                      {(text) => <span class="composer-mention-option-description">{text()}</span>}
                    </Show>
                  </span>
                  <span class="composer-mention-option-kind">{sourceBadgeLabel(option.source)}</span>
                </ListboxItem>
              )
            }}
          />
        </Show>
      </div>
    </div>
      </Portal>
    </>
  )
}
