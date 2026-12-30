import { createEffect, createMemo, onCleanup, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"
import {
  resolveComposerReferenceEmptyState,
  type ComposerMentionCategory,
  type ComposerMentionKind,
  type ComposerMentionOption,
} from "../services/composer-mention"
import { t } from "../utils/i18n"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { ListboxItem, ListboxRoot, ListboxSection } from "./ui/Listbox"
import { ComposerReferenceFeedback } from "./ComposerReferenceFeedback"

export interface ComposerMentionMenuProps {
  categories: readonly ComposerMentionCategory[]
  options: ComposerMentionOption[]
  catalogCount?: number
  selectedKey: string
  error?: string
  loading?: boolean
  loadingMoreExpertSquads?: boolean
  loadMoreExpertSquads?: () => void
  onRetry?: () => void
  onHighlight: (option: ComposerMentionOption) => void
  onSelect: (option: ComposerMentionOption) => void
}

interface ComposerMentionGroup {
  kind: ComposerMentionKind
  label: string
  description: string
  options: ComposerMentionOption[]
}

function categoryLabel(categories: readonly ComposerMentionCategory[], kind: ComposerMentionKind): string {
  return categories.find((category) => category.kind === kind)?.label ?? kind
}

export function ComposerMentionMenu(props: ComposerMentionMenuProps) {
  let anchorMarker!: HTMLSpanElement
  let menuElement!: HTMLDivElement
  let listboxElement: HTMLUListElement | undefined
  let revealSelectedFrame: number | undefined
  const groups = createMemo<ComposerMentionGroup[]>(() => {
    const firstAppearance = new Map<ComposerMentionKind, number>()
    props.options.forEach((option, index) => {
      if (!firstAppearance.has(option.kind)) firstAppearance.set(option.kind, index)
    })
    return props.categories
      .map((category, index) => ({
        category,
        index,
        firstIndex: firstAppearance.get(category.kind),
        options: props.options.filter((option) => option.kind === category.kind),
      }))
      .filter((entry): entry is typeof entry & { firstIndex: number } =>
        entry.options.length > 0 && entry.firstIndex !== undefined,
      )
      .sort((left, right) => left.firstIndex - right.firstIndex || left.index - right.index)
      .map(({ category, options }) => ({
        kind: category.kind,
        label: category.label,
        description: category.description,
        options,
      }))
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
    const listbox = menuElement.querySelector<HTMLElement>(".composer-mention-listbox")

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
    const panelRect = panel.getBoundingClientRect()
    const listboxRect = listbox?.getBoundingClientRect()
    const menuChromeHeight = listboxRect ? Math.max(0, panelRect.height - listboxRect.height) : panelRect.height
    const stickyHeaderHeight =
      listbox?.querySelector<HTMLElement>(".composer-mention-group")?.getBoundingClientRect().height ?? 0
    const firstOptionHeight =
      listbox?.querySelector<HTMLElement>(".composer-mention-option")?.getBoundingClientRect().height ?? 0
    const minUsableListboxHeight = listbox
      ? Math.ceil(stickyHeaderHeight + Math.max(firstOptionHeight, 48 * scale) + 8)
      : 0
    const spaceAbove = Math.max(0, Math.floor(verticalRect.top - gap - topInset))
    const spaceBelow = Math.max(0, Math.floor(window.innerHeight - verticalRect.bottom - gap - margin))
    const openBelow = spaceAbove < menuChromeHeight + minUsableListboxHeight && spaceBelow > spaceAbove

    menuElement.style.position = "fixed"
    menuElement.style.left = `${Math.round(left)}px`
    menuElement.style.width = `${Math.round(width)}px`
    menuElement.style.zIndex = "var(--ui-z-popover)"
    if (openBelow) {
      menuElement.style.top = `${Math.round(verticalRect.bottom + gap)}px`
      menuElement.style.bottom = "auto"
    } else {
      menuElement.style.top = "auto"
      menuElement.style.bottom = `${Math.max(margin, Math.round(window.innerHeight - verticalRect.top + gap))}px`
    }

    const availableMenuHeight = openBelow ? spaceBelow : spaceAbove
    const availableListboxHeight = Math.max(0, Math.floor(availableMenuHeight - (listboxRect ? menuChromeHeight : 0)))
    if (stickyHeaderHeight > 0) {
      menuElement.style.setProperty("--composer-mention-sticky-heading-height", `${Math.ceil(stickyHeaderHeight)}px`)
    }
    menuElement.style.setProperty("--composer-mention-shift-y", "0px")
    menuElement.style.setProperty("--composer-mention-menu-available-height", `${availableMenuHeight}px`)
    menuElement.style.setProperty("--composer-mention-listbox-available-height", `${availableListboxHeight}px`)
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
          class="composer-mention-menu"
          data-ui="composer-mention-menu"
          onPointerDown={(event) => event.preventDefault()}
        >
      <div class="oc-menu composer-mention-panel">
        <div class="composer-mention-menu-header oc-section-heading">
          <span>{t("chat.mention.title", { missionSkill: t("mission_skill.label") })}</span>
          <Show when={groups().length > 0}>
            <span class="composer-mention-menu-hint">{t("chat.mention.keyboard_hint")}</span>
          </Show>
        </div>
        <ComposerReferenceFeedback error={props.error} loading={props.loading} onRetry={props.onRetry} />
        <Show when={props.loading && groups().length > 0}>
          <div class="composer-mention-empty" role="status">
            {t("expert_squad.loading")}
          </div>
        </Show>
        <Show
          when={groups().length > 0}
          fallback={
            <Show
              when={
                resolveComposerReferenceEmptyState({
                  loading: Boolean(props.loading),
                  matchCount: groups().length,
                  catalogItemCount: props.catalogCount ?? props.options.length,
                  hasError: Boolean(props.error),
                }) !== "error_only"
              }
            >
              <div class="composer-mention-empty" data-ui="composer-mention-empty" role="status">
                {props.loading
                  ? t("expert_squad.loading")
                  : t("chat.mention.empty", { missionSkill: t("mission_skill.label") })}
              </div>
            </Show>
          }
        >
          <ListboxRoot<ComposerMentionOption, ComposerMentionGroup>
            ref={listboxElement}
            id="composerMentionListbox"
            class="composer-mention-listbox"
            density="rich"
            data-ui="composer-mention-listbox"
            aria-label={t("chat.mention.aria_label", { missionSkill: t("mission_skill.label") })}
            options={groups()}
            optionGroupChildren="options"
            value={props.selectedKey ? [props.selectedKey] : []}
            optionValue={(option) => option.key}
            optionTextValue={(option) => option.searchText}
            optionDisabled={(option) => option.disabled}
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
                data-ui="composer-mention-group"
                data-mention-kind={section.rawValue.kind}
                title={section.rawValue.description}
              >
                <span>{section.rawValue.label}</span>
              </ListboxSection>
            )}
            renderItem={(node) => {
              const option = node.rawValue as ComposerMentionOption
              return (
                <ListboxItem
                  item={node}
                  id={`composerMentionOption-${encodeURIComponent(option.key)}`}
                  class="composer-mention-option"
                  data-ui="composer-mention-option"
                  data-mention-kind={option.kind}
                  data-mention-key={option.key}
                  onPointerEnter={() => props.onHighlight(option)}
                >
                  <span class="composer-mention-option-icon" aria-hidden="true">
                    <Icon name={option.kind === "squad" ? "expert-squad" : "config-skill"} size="medium" />
                  </span>
                  <span class="composer-mention-option-copy">
                    <span class="composer-mention-option-label">{option.label}</span>
                    <Show when={option.description}>
                      <span class="composer-mention-option-description">{option.description}</span>
                    </Show>
                  </span>
                  <span class="composer-mention-option-kind">{categoryLabel(props.categories, option.kind)}</span>
                </ListboxItem>
              )
            }}
          />
        </Show>
        <Show when={props.loadMoreExpertSquads}>
          <Button type="button" variant="ghost" size="sm" tone="neutral"
            disabled={props.loadingMoreExpertSquads} aria-busy={props.loadingMoreExpertSquads}
            onClick={() => props.loadMoreExpertSquads?.()}>
            {t("expert_squad.load_more")}
          </Button>
        </Show>
      </div>
    </div>
      </Portal>
    </>
  )
}
