import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from "solid-js"
import type { VisibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import type { ExpertSquadMarketIndexItem, ExpertSquadMarketInstallOutcome, ExpertSquadOption } from "../services/expert-squad"
import { createExpertSquadMarketRecommendations } from "../services/expert-squad-market-recommendations"
import {
  shouldSyncComposerReferenceSquadSearch,
  type ComposerExpertSquadPackage,
  type ComposerExpertSquadSearch,
} from "../services/composer-expert-squad-catalog"
import {
  resolveComposerReferenceEmptyState,
  setComposerMentionDirectiveSelected,
  type ComposerMentionKind,
} from "../services/composer-mention"
import { fuzzySearch } from "../services/fuzzy-search"
import { matchesSearchTerms } from "../services/text-search"
import { localeTag, t } from "../utils/i18n"
import { formatErrorSummary } from "../utils/error-details"
import { isPlainEscapeKey, resolveClearableSearchEscape } from "../utils/keyboard"
import { expertSquadDescription } from "../utils/expert-squad-description"
import { missionSkillDescription } from "../utils/mission-skill-description"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { ListboxItem, ListboxRoot, ListboxSection } from "./ui/Listbox"
import { focusPopoverContainer, Popover } from "./ui/Popover"
import { SearchField } from "./ui/SearchField"
import { Badge } from "./ui/Badge"
import type { Disclosure as DisclosureState } from "../solid/disclosure"
import { ComposerReferenceFeedback } from "./ComposerReferenceFeedback"
import { ExpertSquadMarketSearchFeedback } from "./ExpertSquadMarketSearchFeedback"
import { ExpertSquadMarketInstallFeedback } from "./ExpertSquadMarketInstallFeedback"

export interface ComposerReferenceSkillOption {
  name: string
  description?: string
}

interface ComposerReferenceOption {
  key: string
  kind: ComposerMentionKind
  id: string
  label: string
  description?: string
  sourceDescription?: string
  typeLabel: string
  systemRole?: "expert_squad_generator"
  outsideSearch?: boolean
  uninstalled?: boolean
}

interface ComposerReferenceGroup {
  kind: "skills" | "expert-squads"
  label: string
  options: ComposerReferenceOption[]
}

const READ_ONLY_REFERENCE_COPY = {
  "task-request": {
    hint: "chat.references.task_request_hint",
    title: "chat.references.task_request_title",
    empty: "chat.references.task_request_empty",
  },
  "saved-mission-request": {
    hint: "chat.references.saved_request_hint",
    title: "chat.references.saved_request_title",
    empty: "chat.references.saved_request_empty",
  },
  "first-message": {
    hint: "chat.references.read_only_hint",
    title: "chat.references.first_message_title",
    empty: "chat.references.none_selected",
  },
} as const

export type ComposerReferenceOrigin = keyof typeof READ_ONLY_REFERENCE_COPY

export interface ComposerReferenceSelectorProps {
  disclosure: DisclosureState
  anchorRef: Accessor<HTMLElement | undefined>
  returnFocusRef?: Accessor<HTMLElement | undefined>
  contextLabel?: string
  text: string
  onTextChange?: (text: string) => void
  skills: readonly ComposerReferenceSkillOption[]
  missionSkills: readonly ComposerReferenceSkillOption[]
  expertSquads: readonly ExpertSquadOption[]
  expertSquadSearch: ComposerExpertSquadSearch
  referenceCatalogKey: string
  referenceCatalogScopeKey: string
  onExpertSquadQuery?: (query: string, selectedExpertSquadIDs: readonly string[]) => void
  onInstallMoreExpertSquads?: () => void
  // Searching only what is installed answers "which of mine fits" when the
  // question is usually "is there one for this". The catalog the operator has
  // not installed yet is reachable from the same box they are already typing in.
  onMarketExpertSquadQuery?: (query: string) => Promise<readonly ExpertSquadMarketIndexItem[]>
  onInstallMarketExpertSquad?: (item: ExpertSquadMarketIndexItem) => Promise<ExpertSquadMarketInstallOutcome>
  activePackage?: ComposerExpertSquadPackage | null
  referenceOrigin: ComposerReferenceOrigin
  launchReferences: VisibleComposerReferences
  readOnly: boolean
  disabled?: boolean
  catalogError?: string
  onCatalogRetry?: (query: string, selectedExpertSquadIDs: readonly string[]) => void
}

export function ComposerReferenceSelector(props: ComposerReferenceSelectorProps) {
  const { open, set: setOpen } = props.disclosure
  const [query, setQuery] = createSignal("")
  let disposed = false
  let interactedOutside = false
  let skipCloseReturnFocus = false
  let searchInputRef: HTMLInputElement | undefined
  let listboxElement: HTMLUListElement | undefined
  let popoverElement: HTMLDivElement | undefined
  onCleanup(() => {
    disposed = true
  })
  const readOnlyCopy = () => READ_ONLY_REFERENCE_COPY[props.referenceOrigin]

  const skillOptions = createMemo<ComposerReferenceOption[]>(() => [
    ...props.skills.map((skill) => ({
      key: `skill:${skill.name}`,
      kind: "skill" as const,
      id: skill.name,
      label: skill.name,
      description: skill.description,
      typeLabel: t("chat.references.skill"),
    })),
    ...props.missionSkills.map((skill) => ({
      key: `mission-skill:${skill.name}`,
      kind: "mission-skill" as const,
      id: skill.name,
      label: skill.name,
      description: missionSkillDescription(skill),
      sourceDescription: skill.description,
      typeLabel: t("mission_skill.label"),
    })),
  ])
  const squadOptions = createMemo<ComposerReferenceOption[]>(() =>
    props.expertSquads.map((squad) => ({
      key: `squad:${squad.id}`,
      kind: "squad" as const,
      id: squad.id,
      label: squad.name,
      description: expertSquadDescription(squad),
      typeLabel: t("chat.references.expert_squad"),
      systemRole: squad.system_role,
    })),
  )
  const selectedKeys = createMemo(() => {
    const references = props.launchReferences
    return new Set([
      ...references.skillNames.map((name) => `skill:${name}`),
      ...references.missionSkillNames.map((name) => `mission-skill:${name}`),
      ...references.expertSquadIDs.map((id) => `squad:${id}`),
    ])
  })
  const selectedCount = createMemo(() => selectedKeys().size)
  const selectedCountText = createMemo(() => new Intl.NumberFormat(localeTag()).format(selectedCount()))
  const filteredSkillOptions = createMemo(() => {
    const options = skillOptions()
    const text = query()
    const nameMatches = fuzzySearch(options, text, (option) => option.label)
    if (!text.trim()) return nameMatches
    const descriptionMatches = options.filter((option) =>
      option.kind === "mission-skill" &&
      !nameMatches.includes(option) &&
      matchesSearchTerms(text, [option.description, option.sourceDescription]),
    )
    return [...nameMatches, ...descriptionMatches]
  })
  const squadSearchCurrent = () => props.expertSquadSearch.query === query().trim()
  const squadSearchLoading = () => !squadSearchCurrent() || props.expertSquadSearch.status === "pending"
  const squadSearchReady = () => squadSearchCurrent() && props.expertSquadSearch.status === "ready"
  const matchingSquadIDs = () => squadSearchReady() ? props.expertSquadSearch.matchingIDs : []
  const retainedSquadIDs = createMemo<readonly string[]>(() => {
    const matching = new Set(matchingSquadIDs())
    return props.launchReferences.expertSquadIDs.filter((id) => !matching.has(id))
  }, [], {
    // Changing a selected value must not rebuild the listbox collection of matching options.
    equals: (previous, next) => previous.length === next.length && previous.every((id, index) => id === next[index]),
  })
  const filteredSquadOptions = createMemo<ComposerReferenceOption[]>(() => {
    const options = squadOptions()
    const byID = new Map(options.map((option) => [option.id, option]))
    const retained = new Set(retainedSquadIDs())
    const catalogLoaded = props.expertSquads.length > 0 && squadSearchReady()
    const missingRetained: ComposerReferenceOption[] = catalogLoaded
      ? retainedSquadIDs()
          .filter((id) => !byID.has(id))
          .map((id) => ({
            key: `squad:${id}`,
            kind: "squad" as const,
            id,
            label: id,
            description: t("chat.references.uninstalled_description"),
            typeLabel: t("chat.references.expert_squad"),
            uninstalled: true,
          }))
      : []
    return [
      ...missingRetained,
      ...matchingSquadIDs().flatMap((id) => {
        const option = byID.get(id)
        return option ? [option] : []
      }),
      ...options
        .filter((option) => retained.has(option.id))
        .map((option) => ({
          ...option,
          outsideSearch: squadSearchReady(),
        })),
    ]
  })
  const retryCatalog = () => props.onCatalogRetry?.(query(), props.launchReferences.expertSquadIDs)
  const editableGroups = createMemo<ComposerReferenceGroup[]>(() => [
    ...(filteredSkillOptions().length > 0
      ? [{ kind: "skills" as const, label: t("chat.references.skills"), options: filteredSkillOptions() }]
      : []),
    ...(filteredSquadOptions().length > 0
      ? [
          {
            kind: "expert-squads" as const,
            label: t("chat.references.expert_squads"),
            options: filteredSquadOptions(),
          },
        ]
      : []),
  ])
  const visibleReferenceOptions = createMemo(() => editableGroups().flatMap((group) => group.options))
  const selectedVisibleKeys = createMemo(() =>
    visibleReferenceOptions()
      .filter((option) => selectedKeys().has(option.key))
      .map((option) => option.key),
  )
  const readOnlyOptions = createMemo<ComposerReferenceOption[]>(() => {
    const byKey = new Map([...skillOptions(), ...squadOptions()].map((option) => [option.key, option]))
    return [...selectedKeys()].map(
      (key) =>
        byKey.get(key) ?? {
          key,
          kind: key.slice(0, key.indexOf(":")) as ComposerMentionKind,
          id: key.slice(key.indexOf(":") + 1),
          label: key.slice(key.indexOf(":") + 1),
          typeLabel: key.startsWith("squad:")
            ? t("chat.references.expert_squad")
            : key.startsWith("mission-skill:")
              ? t("mission_skill.label")
              : t("chat.references.skill"),
        },
    )
  })

  const [marketActionError, setMarketActionError] = createSignal("")
  const [marketInstallOutcome, setMarketInstallOutcome] = createSignal<ExpertSquadMarketInstallOutcome>()
  const [marketInstall, setMarketInstall] = createSignal<{
    scopeKey: string
    query: string
    item: ExpertSquadMarketIndexItem
  }>()
  const activeMarketInstall = () => {
    const attempt = marketInstall()
    return attempt?.scopeKey === props.referenceCatalogScopeKey ? attempt : undefined
  }
  const marketQuery = () => query().trim().slice(0, 500)
  createEffect(
    on(
      [() => props.referenceCatalogScopeKey, () => props.referenceCatalogKey],
      ([scopeKey], previous) => {
        if (scopeKey !== previous?.[0]) {
          setQuery("")
          setMarketInstall(undefined)
          setMarketInstallOutcome(undefined)
        }
        if (open() && !props.readOnly) props.onExpertSquadQuery?.(query(), props.launchReferences.expertSquadIDs)
      },
    ),
  )

  const marketSource = createMemo(() => {
    const search = props.onMarketExpertSquadQuery
    const text = marketQuery()
    if (!open() || props.readOnly || !search || !props.referenceCatalogKey || text.length < 2) return undefined
    return { authority: captureApiAuthority(), load: () => search(text) }
  })
  const market = createExpertSquadMarketRecommendations(marketSource, () => searchInputRef)
  const marketItems = createMemo(() => {
    const items = market.items()
    const attempt = activeMarketInstall()
    if (!attempt || attempt.query !== marketQuery() || items.includes(attempt.item)) return items
    return [attempt.item, ...items.filter((item) => item.id !== attempt.item.id)]
  })
  const marketActionBusy = () => market.loading() || !!activeMarketInstall()
  createEffect(on(marketSource, () => setMarketActionError("")))

  let opening = 0
  async function installFromMarket(item: ExpertSquadMarketIndexItem, trigger: HTMLButtonElement): Promise<void> {
    const install = props.onInstallMarketExpertSquad
    const scopeKey = props.referenceCatalogScopeKey
    if (disposed || !install || !scopeKey || marketActionBusy()) return
    const authority = captureApiAuthority()
    const occurrence = opening
    const attempt = { scopeKey, query: marketQuery(), item }
    const owns = () => !disposed && occurrence === opening && activeMarketInstall() === attempt && isApiAuthorityCurrent(authority) && open() && !props.readOnly
    const origin = document.activeElement === trigger ? trigger : undefined
    setMarketInstall(attempt)
    setMarketActionError("")
    setMarketInstallOutcome(undefined)
    try {
      const outcome = await install(item)
      if (!owns()) return
      if (outcome.kind !== "receipt") setMarketInstallOutcome(outcome)
      if (outcome.kind === "unconfirmed") return
      if (attempt.query === marketQuery() && origin && document.activeElement === origin && searchInputRef?.isConnected) {
        searchInputRef.focus()
      }
    } catch (error) {
      if (owns()) setMarketActionError(formatErrorSummary(error))
    } finally {
      if (!disposed) setMarketInstall((current) => current === attempt ? undefined : current)
    }
  }

  createEffect(
    on(
      open,
      (isOpen) => {
        opening++
        if (!isOpen) {
          setQuery("")
          setMarketActionError("")
          setMarketInstallOutcome(undefined)
          props.onExpertSquadQuery?.("", props.launchReferences.expertSquadIDs)
          return
        }
        interactedOutside = false
        skipCloseReturnFocus = false
        if (!props.readOnly && shouldSyncComposerReferenceSquadSearch(props.expertSquadSearch, query())) {
          props.onExpertSquadQuery?.(query(), props.launchReferences.expertSquadIDs)
        }
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    if (props.disabled && open()) setOpen(false)
  })

  function applyListboxSelection(keys: Set<string>): void {
    if (!props.onTextChange) return
    const focused = listboxElement?.ownerDocument.activeElement
    const focusedKey = focused && listboxElement?.contains(focused) ? focused.getAttribute("data-reference-key") : null
    let removesFocusedRetainedSquad = false
    let next = props.text
    for (const option of visibleReferenceOptions()) {
      const selected = keys.has(option.key)
      next = setComposerMentionDirectiveSelected(next, option.kind, option.id, selected)
      if (!selected && option.kind === "squad" && option.key === focusedKey) {
        removesFocusedRetainedSquad = retainedSquadIDs().includes(option.id)
      }
    }
    if (next === props.text) return
    if (removesFocusedRetainedSquad && searchInputRef?.isConnected) searchInputRef.focus()
    props.onTextChange(next)
  }

  function handleReferenceEscape(event: KeyboardEvent): boolean {
    if (event.defaultPrevented || !isPlainEscapeKey(event)) return false
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
    return true
  }

  function renderOptionCopy(option: ComposerReferenceOption) {
    return (
      <>
        <span
          class="composer-reference-option-icon"
          data-reference-kind={option.kind}
          data-system-role={option.systemRole}
          aria-hidden="true"
        >
          <Icon
            name={
              option.systemRole === "expert_squad_generator"
                ? "config-expert-squad-install"
                : option.kind === "squad"
                  ? "expert-squad"
                  : "config-skill"
            }
            size="compact"
          />
        </span>
        <span class="composer-reference-option-copy">
          <span class="composer-reference-option-heading">
            <span class="composer-reference-option-name">{option.label}</span>
            <Show when={option.uninstalled}>
              <Badge tone="bad" size="sm">{t("chat.references.uninstalled")}</Badge>
            </Show>
            <Show when={option.outsideSearch}>
              <Badge size="sm">{t("chat.references.selected_outside_search")}</Badge>
            </Show>
            <Show when={option.systemRole === "expert_squad_generator"}>
              <Badge class="composer-reference-option-system-badge" tone="accent" size="sm">
                {t("chat.references.generator")}
              </Badge>
            </Show>
            <span class="composer-reference-option-meta">
              {option.typeLabel}
              <Show when={option.id !== option.label}> · {option.id}</Show>
            </span>
          </span>
          <Show when={option.description}>
            <span class="composer-reference-option-description">{option.description}</span>
          </Show>
        </span>
      </>
    )
  }

  function renderReadOnlyOption(option: ComposerReferenceOption) {
    return (
      <div class="composer-reference-option" data-read-only="true">
        {renderOptionCopy(option)}
      </div>
    )
  }

  function openExpertSquadMarket(): void {
    skipCloseReturnFocus = true
    setOpen(false)
    props.onInstallMoreExpertSquads?.()
  }

  return (
    <Popover.Root
      open={open()}
      onOpenChange={setOpen}
      anchorRef={props.anchorRef}
      placement="top-start"
      gutter={6}
      slide={false}
      fitViewport
    >
      <Popover.Portal>
        <Popover.Content
          ref={popoverElement}
          class="composer-reference-popover"
          data-editable={props.readOnly ? undefined : "true"}
          aria-label={t(props.readOnly ? "chat.references.context_title" : "chat.references.title")}
          onOpenAutoFocus={(event) => {
            if (!props.readOnly && searchInputRef?.isConnected) {
              event.preventDefault()
              searchInputRef.focus({ preventScroll: true })
              return
            }
            focusPopoverContainer(event)
          }}
          onInteractOutside={() => {
            interactedOutside = true
          }}
          onCloseAutoFocus={(event) => {
            const shouldReturnFocus = !interactedOutside && !skipCloseReturnFocus
            interactedOutside = false
            skipCloseReturnFocus = false
            if (!shouldReturnFocus) return
            const trigger = props.returnFocusRef?.()
            if (
              !trigger?.isConnected ||
              (trigger instanceof HTMLButtonElement && trigger.disabled) ||
              trigger.getAttribute("aria-disabled") === "true"
            ) {
              return
            }
            event.preventDefault()
            trigger.focus({ preventScroll: true })
          }}
        >
          <Show when={props.readOnly}>
            <ComposerReferenceFeedback
              error={props.catalogError}
              loading={props.expertSquadSearch.status === "pending"}
              onRetry={props.onCatalogRetry ? retryCatalog : undefined}
            />
          </Show>
          <Show when={props.readOnly}>
            <div class="composer-reference-popover-heading">
              <div class="composer-reference-heading-line">
                <span class="oc-section-heading">
                  {t("chat.references.context_title")}
                </span>
                <Show when={props.contextLabel}>
                  <span class="composer-reference-context">{props.contextLabel}</span>
                </Show>
              </div>
              <span>{t(readOnlyCopy().hint)}</span>
            </div>
          </Show>
          <Show when={props.readOnly && props.activePackage}>
            {(assigned) => (
              <div class="composer-reference-popover-heading">
                <div>
                  <span class="oc-section-heading">
                    {t(
                      props.referenceOrigin === "task-request"
                        ? "chat.references.task_assignment"
                        : "chat.references.current_assignment",
                    )}
                  </span>
                  <div>{assigned().name}</div>
                  <div>
                    {assigned().revision.namespace}/{assigned().revision.id} · {assigned().revision.version}
                  </div>
                </div>
              </div>
            )}
          </Show>
          <Show when={props.readOnly && readOnlyOptions().length > 0}>
            <div class="composer-reference-popover-heading">
              <span class="oc-section-heading">
                {t(readOnlyCopy().title)}
              </span>
            </div>
          </Show>
          <Show
            when={!props.readOnly}
            fallback={
              <Show
                when={readOnlyOptions().length > 0}
                fallback={
                  <div class="composer-reference-empty">{t(readOnlyCopy().empty)}</div>
                }
              >
                <div class="composer-reference-list" data-ui="composer-reference-read-only-list">
                  <For each={readOnlyOptions()}>{renderReadOnlyOption}</For>
                </div>
              </Show>
            }
          >
            <div class="composer-reference-popover-heading">
              <div class="composer-reference-heading-line">
                <span class="oc-section-heading">{t("chat.references.title")}</span>
                <Show when={selectedCount() > 0}>
                  <Badge size="sm">{selectedCountText()}</Badge>
                </Show>
              </div>
              <span>{t("chat.references.optional_hint")}</span>
            </div>
            <div class="composer-reference-search">
                  <SearchField
                    clearable
                    autocomplete="off"
                    value={query()}
                    onValueChange={(value) => {
                      setQuery(value)
                      props.onExpertSquadQuery?.(value, props.launchReferences.expertSquadIDs)
                    }}
                    placeholder={t("chat.references.search_placeholder")}
                    size="sm"
                    inputRef={(element) => {
                      searchInputRef = element
                    }}
                    onKeyDown={(event) => {
                      if (isPlainEscapeKey(event)) {
                        if (resolveClearableSearchEscape(query()) === "clear") return
                        handleReferenceEscape(event)
                        return
                      }
                      if (
                        (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
                        event.altKey ||
                        event.ctrlKey ||
                        event.metaKey ||
                        event.shiftKey
                      ) {
                        return
                      }
                      const options = listboxElement?.querySelectorAll<HTMLElement>(
                        '[role="option"]:not([aria-disabled="true"])',
                      )
                      const target = event.key === "ArrowDown" ? options?.[0] : options?.[options.length - 1]
                      if (!target) return
                      event.preventDefault()
                      target.focus()
                    }}
                    inputDataUI="composer-reference-search-input"
                    clearDataUI="composer-reference-search-clear"
                  />
                </div>
                <ComposerReferenceFeedback
                  error={props.catalogError}
                  loading={squadSearchLoading()}
                  onRetry={props.onCatalogRetry ? retryCatalog : undefined}
                />
                <Show when={squadSearchLoading()}>
                  <div class="composer-reference-empty" role="status">
                    {t("expert_squad.loading")}
                  </div>
                </Show>
                <div class="composer-reference-results">
                  <Show when={editableGroups().length > 0}>
                    <ListboxRoot<ComposerReferenceOption, ComposerReferenceGroup>
                      ref={listboxElement}
                      scrollRef={() => popoverElement}
                      class="composer-reference-listbox"
                      id="composerReferenceListbox"
                      density="rich"
                      aria-label={t("chat.references.title")}
                      options={editableGroups()}
                      optionGroupChildren="options"
                      optionValue={(option) => option.key}
                      optionTextValue={(option) => option.label}
                      value={selectedVisibleKeys()}
                      selectionMode="multiple"
                      selectionBehavior="toggle"
                      shouldFocusWrap
                      allowDuplicateSelectionEvents
                      onChange={applyListboxSelection}
                      onKeyDown={handleReferenceEscape}
                      renderSection={(section) => (
                        <ListboxSection class="composer-reference-section" data-reference-group={section.rawValue.kind}>
                          <span class="composer-reference-section-title">{section.rawValue.label}</span>
                        </ListboxSection>
                      )}
                      renderItem={(node) => {
                        const option = node.rawValue as ComposerReferenceOption
                        return (
                          <ListboxItem
                            item={node}
                            class="composer-reference-option"
                            data-reference-key={option.key}
                            data-reference-kind={option.kind}
                            data-system-role={option.systemRole}
                          >
                            <span class="composer-reference-option-selection" aria-hidden="true">
                              <Show when={selectedKeys().has(option.key)}>
                                <Icon name="check" size="compact" />
                              </Show>
                            </span>
                            {renderOptionCopy(option)}
                          </ListboxItem>
                        )
                      }}
                    />
                  </Show>
                  <Show
                    when={
                      filteredSkillOptions().length === 0 &&
                      filteredSquadOptions().every((option) => option.outsideSearch) &&
                      marketItems().length === 0 &&
                      !market.loading() &&
                      !market.failure() &&
                      resolveComposerReferenceEmptyState({
                        loading: squadSearchLoading(),
                        matchCount: 0,
                        catalogItemCount: skillOptions().length + squadOptions().length,
                        hasError: Boolean(props.catalogError),
                      }) === "no_matches"
                    }
                  >
                    <div class="composer-reference-empty">{t("chat.references.no_matches")}</div>
                  </Show>
                  <Show when={market.loading() || market.failure() || marketActionError() || marketInstallOutcome() || marketItems().length > 0}>
                    <div class="composer-reference-market" data-ui="composer-reference-market">
                      <div class="composer-reference-market-head">
                        <span>{t("chat.references.market_results")}</span>
                        <Show when={market.loading() && !market.failure()}>
                          <Icon name="loading" size="compact" />
                        </Show>
                      </div>
                      <ExpertSquadMarketSearchFeedback failure={market.failure()} loading={market.loading()} onRetry={market.retry} />
                      <ExpertSquadMarketInstallFeedback outcome={marketInstallOutcome()} />
                      <Show when={marketActionError()}>
                        <div class="composer-reference-market-error" role="alert">{marketActionError()}</div>
                      </Show>
                      <For each={marketItems()}>
                        {(item) => (
                          <div class="composer-reference-option" data-reference-kind="market">
                            <span class="composer-reference-option-selection" aria-hidden="true" />
                            <span
                              class="composer-reference-option-icon"
                              data-reference-kind="market"
                              aria-hidden="true"
                            >
                              <Icon name="expert-squad-catalog" size="compact" />
                            </span>
                            <span class="composer-reference-option-copy">
                              <span class="composer-reference-option-heading">
                                <span class="composer-reference-option-name">{item.name}</span>
                                <span class="composer-reference-option-meta">{t("expert_squad.market")}</span>
                              </span>
                              <span class="composer-reference-option-description">{expertSquadDescription(item)}</span>
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              tone="accent"
                              aria-label={t("chat.references.market_install_named", { name: item.name })}
                              aria-disabled={marketActionBusy() || undefined}
                              aria-busy={activeMarketInstall()?.item === item || undefined}
                              onClick={(event) => void installFromMarket(item, event.currentTarget)}
                            >
                              <Show when={activeMarketInstall()?.item === item}>
                                <Icon name="loading" size="compact" />
                              </Show>
                              {t("chat.references.market_install")}
                            </Button>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Button
                    type="button"
                    variant="ghost"
                    size="md"
                    tone="neutral"
                    class="composer-reference-option"
                    data-ui="composer-reference-install-more"
                    data-reference-kind="action"
                    onClick={openExpertSquadMarket}
                  >
                    <span class="composer-reference-option-selection" aria-hidden="true" />
                    <span class="composer-reference-option-icon" data-reference-kind="action" aria-hidden="true">
                      <Icon name="config-expert-squad-install" size="compact" />
                    </span>
                    <span class="composer-reference-option-copy">
                      <span class="composer-reference-option-heading">
                        <span class="composer-reference-option-name">{t("chat.references.install_more")}</span>
                        <span class="composer-reference-option-meta">{t("expert_squad.market")}</span>
                      </span>
                      <span class="composer-reference-option-description">
                        {t("chat.references.install_more_description")}
                      </span>
                    </span>
                  </Button>
                </div>
          </Show>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
