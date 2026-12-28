import { createMemo, createSignal } from "solid-js"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import {
  inspectExpertSquad,
  searchExpertSquads,
  type ExpertSquadInspection,
  type ExpertSquadMarketIndexItem,
  type ExpertSquadOption,
} from "../services/expert-squad"
import { mergeExpertSquadPage } from "../services/composer-expert-squad-catalog"
import { formatNumber, localeTag, t } from "../utils/i18n"
import { randomUUID } from "../utils/random-id"
import { createSearchResultNavigation } from "./ui/SearchField"

export type MissionTypeSelection = ProductPillar | ""
type SquadSearchResult = { options: ExpertSquadOption[]; matchingIDs: readonly string[]; nextCursor?: string }
type SquadReadFailure = { operation: "context" | "search" | "more"; cause: unknown }

export interface MissionCreateRequest {
  requestID: string
  directory: string
  request: string
  productPillar: ProductPillar
  expertSquadIDs: string[]
}

export interface MissionManualCreateRequest extends MissionCreateRequest {
  title: string
}

export function missionCreationAttempt(
  payload: Omit<MissionCreateRequest, "requestID"> & { title?: string },
  previous?: { input: string; requestID: string },
) {
  const input = JSON.stringify(payload)
  return previous?.input === input ? previous : { input, requestID: randomUUID() }
}

export function createMissionSquads(context: {
  generation: () => number
  open: () => boolean
  disposed: () => boolean
  targetAvailable: () => boolean
  projectDirectory: () => string
  productPillar: () => MissionTypeSelection
  submitting: () => boolean
  cancelLeave: () => void
  refs: { expertSquadSearchRef?: HTMLInputElement; expertSquadList?: HTMLDivElement }
}) {
  const { refs, projectDirectory, productPillar, targetAvailable, submitting, cancelLeave } = context
  let defaultSquadIDs: string[] = []
  let pendingSquadArrowEdge: "first" | "last" | null = null
  let expertSquadRequestSequence = 0
  const [expertSquadResult, setExpertSquadResult] = createSignal<SquadSearchResult>({ options: [], matchingIDs: [] })
  const expertSquads = () => expertSquadResult().options
  const [expertSquadIDs, setExpertSquadIDs] = createSignal<string[]>([])
  const [expertSquadQuery, setExpertSquadQuery] = createSignal("")
  const [squadRead, setSquadRead] = createSignal<"first" | "more">()
  const expertSquadLoading = () => squadRead() === "first"
  const loadingMoreExpertSquads = () => squadRead() === "more"
  const [expertSquadError, setExpertSquadError] = createSignal<SquadReadFailure>()
  const squadResultsReady = () => !expertSquadLoading() && (!expertSquadError() || expertSquadError()?.operation === "more")
  const hasMoreExpertSquads = () => targetAvailable() && squadResultsReady() && !!expertSquadResult().nextCursor
  function loadMoreExpertSquads(retryTrigger?: HTMLButtonElement) {
    if (hasMoreExpertSquads() && !loadingMoreExpertSquads() && !submitting()) {
      void searchSquads(expertSquadQuery(), retryTrigger, expertSquadResult().nextCursor)
    }
  }
  const defaultSquads = () => defaultSquadIDs
  function invalidateSquads(reset = false) {
    expertSquadRequestSequence++
    clearPendingSquadArrow()
    setSquadRead(undefined)
    if (!reset) return
    defaultSquadIDs = []
    setExpertSquadQuery("")
    setExpertSquadResult({ options: [], matchingIDs: [] })
    setExpertSquadIDs([])
    setExpertSquadError(undefined)
  }

  function clearPendingSquadArrow(): void {
    pendingSquadArrowEdge = null
  }

  function handleSquadSearchKeyDown(event: KeyboardEvent): void {
    if (
      submitting() ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (event.key !== "ArrowDown" && event.key !== "ArrowUp")
    ) {
      return
    }
    if (!expertSquadLoading()) return
    pendingSquadArrowEdge = event.key === "ArrowDown" ? "first" : "last"
    event.preventDefault()
  }

  function consumePendingSquadArrow(generation: number, sequence: number): void {
    const edge = pendingSquadArrowEdge
    if (!edge) return
    pendingSquadArrowEdge = null
    queueMicrotask(() => {
      if (
        context.disposed() ||
        !context.open() ||
        generation !== context.generation() ||
        sequence !== expertSquadRequestSequence ||
        !refs.expertSquadSearchRef?.isConnected ||
        document.activeElement !== refs.expertSquadSearchRef
      ) {
        return
      }
      const target = squadSearchNavigation.resultFocusTarget(edge)
      if (!target) return
      const action = target instanceof HTMLElement ? target : target.action
      if (!action.isConnected) return
      const reveal = target instanceof HTMLElement ? target : (target.row ?? action)
      reveal.scrollIntoView({ block: "nearest" })
      action.focus({ preventScroll: true })
    })
  }

  const selectedExpertSquadIDs = createMemo(() => new Set(expertSquadIDs()))
  const matchingExpertSquadIDs = createMemo(() => new Set(expertSquadResult().matchingIDs))
  const isCurrentSquadCandidate = (id: string) => squadResultsReady() && matchingExpertSquadIDs().has(id)
  const canFocusSquadMatch = () => squadResultsReady() && !submitting() && matchingExpertSquadIDs().size > 0
  const hasSquadSearch = () => Boolean(expertSquadQuery().trim())
  const squadSearchNavigation = createSearchResultNavigation(() => {
    if (!canFocusSquadMatch() || !refs.expertSquadList) return []
    return Array.from(
      refs.expertSquadList.querySelectorAll<HTMLInputElement>('[data-search-match] input[type="checkbox"]:enabled'),
    )
  }, {
    returnToSearch: () => hasSquadSearch() ? refs.expertSquadSearchRef : undefined,
    pageViewport: () => refs.expertSquadList,
    pageRow: (action) => action.closest<HTMLElement>(".oc-checkbox"),
  })
  const visibleExpertSquads = createMemo(() =>
    expertSquads().filter((squad) => selectedExpertSquadIDs().has(squad.id) || isCurrentSquadCandidate(squad.id)),
  )
  const selectedExpertSquadCount = createMemo(() => expertSquadIDs().length)
  const selectedExpertSquadSummary = createMemo(() => {
    const labels = new Map(expertSquads().map((squad) => [squad.id, squad.display_label]))
    const names = expertSquadIDs().map((id) => labels.get(id)).filter((label) => label !== undefined)
    const locale = localeTag()
    const count = formatNumber(selectedExpertSquadCount())
    return names.length
      ? t("mission_board.create.squads_selected_named", { count, names: new Intl.ListFormat(locale).format(names) })
      : t("mission_board.create.squads_selected", { count })
  })
  const noMatchingSquads = createMemo(
    () =>
      hasSquadSearch() &&
      squadResultsReady() &&
      matchingExpertSquadIDs().size === 0,
  )
  function updateExpertSquadSelection(id: string, checked: boolean): void {
    if (submitting() || expertSquadLoading()) return
    cancelLeave()
    if (!isCurrentSquadCandidate(id)) {
      if (checked) return
      if (refs.expertSquadSearchRef?.isConnected) refs.expertSquadSearchRef.focus()
    }
    setExpertSquadIDs((current) => {
      if (!checked) return current.filter((selected) => selected !== id)
      return current.includes(id) ? current : [...current, id]
    })
  }

  function ownsSquadRequest(
    generation: number,
    sequence: number,
    directory: string,
    pillar: ProductPillar,
    authority?: ApiAuthority,
  ): boolean {
    return (
      !context.disposed() &&
      context.open() &&
      generation === context.generation() &&
      sequence === expertSquadRequestSequence &&
      (!authority || isApiAuthorityCurrent(authority)) &&
      targetAvailable() && directory === projectDirectory() &&
      pillar === productPillar()
    )
  }

  function acceptExpertSquadRead(retryTrigger?: HTMLButtonElement): void {
    if (retryTrigger === document.activeElement && refs.expertSquadSearchRef?.isConnected) {
      refs.expertSquadSearchRef.focus()
    }
    setExpertSquadError(undefined)
  }

  async function loadExpertSquadsForContext(
    directory: string,
    pillar: ProductPillar,
    retryTrigger?: HTMLButtonElement,
  ): Promise<void> {
    const generation = context.generation()
    const sequence = ++expertSquadRequestSequence
    const authority = captureApiAuthority()
    setExpertSquadIDs([])
    setExpertSquadResult({ options: [], matchingIDs: [] })
    setSquadRead("first")
    if (!retryTrigger) setExpertSquadError(undefined)
    try {
      const page = await searchExpertSquads({ directory, productPillar: pillar, limit: 20, authority })
      if (!ownsSquadRequest(generation, sequence, directory, pillar, authority)) return
      const squads = page.entries
      const preferred = page.active_effective
      const activeID =
        preferred && squads.some((squad) => squad.id === preferred)
          ? preferred
          : (squads[0]?.id ?? "")
      const nextDefaults = activeID ? [activeID] : []
      defaultSquadIDs = nextDefaults
      setExpertSquadResult(mergeExpertSquadPage(page, [], []))
      setExpertSquadIDs(nextDefaults)
      acceptExpertSquadRead(retryTrigger)
      setSquadRead(undefined)
      consumePendingSquadArrow(generation, sequence)
    } catch (nextError) {
      if (!ownsSquadRequest(generation, sequence, directory, pillar, authority)) return
      clearPendingSquadArrow()
      setExpertSquadError({ operation: "context", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar, authority)) setSquadRead(undefined)
    }
  }

  async function searchSquads(query: string, retryTrigger?: HTMLButtonElement, cursor?: string): Promise<void> {
    const directory = projectDirectory()
    const pillar = productPillar()
    if (!targetAvailable() || !directory || !pillar) return
    const generation = context.generation()
    const sequence = ++expertSquadRequestSequence
    const authority = captureApiAuthority()
    setSquadRead(cursor ? "more" : "first")
    if (!retryTrigger) setExpertSquadError(undefined)
    try {
      const page = await searchExpertSquads({ directory, productPillar: pillar, query, cursor, limit: 20, authority })
      if (!ownsSquadRequest(generation, sequence, directory, pillar, authority) || query !== expertSquadQuery()) return
      setExpertSquadResult(mergeExpertSquadPage(
        page, expertSquads(), expertSquadIDs(), cursor ? expertSquadResult().matchingIDs : [],
      ))
      acceptExpertSquadRead(retryTrigger)
      setSquadRead(undefined)
      consumePendingSquadArrow(generation, sequence)
    } catch (nextError) {
      if (!ownsSquadRequest(generation, sequence, directory, pillar, authority)) return
      clearPendingSquadArrow()
      setExpertSquadError({ operation: cursor ? "more" : "search", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar, authority)) setSquadRead(undefined)
    }
  }

  // Market can match package-owned evidence outside the installed search projection.
  // Keep the actual project installation visible for the query that offered it.
  async function refreshSquadsAfterInstall(
    directory: string,
    pillar: ProductPillar,
    query: string,
    offered: ExpertSquadMarketIndexItem | undefined,
    confirmedInstallation: ExpertSquadInspection | undefined,
    authority: ApiAuthority,
  ): Promise<void> {
    const generation = context.generation()
    const sequence = ++expertSquadRequestSequence
    const owns = () => isApiAuthorityCurrent(authority) && ownsSquadRequest(generation, sequence, directory, pillar)
    setSquadRead("first")
    setExpertSquadError(undefined)
    try {
      const [page, exact] = await Promise.all([
        searchExpertSquads({ directory, productPillar: pillar, query, limit: 20, authority }),
        offered && (confirmedInstallation ?? inspectExpertSquad({
          directory, id: offered.id, namespace: offered.namespace, installationScope: "project", authority,
        })),
      ])
      if (!owns()) return
      const installed = exact?.product_pillars.includes(pillar) ? exact : undefined
      const entries = installed
        ? [installed, ...page.entries.filter((entry) => entry.id !== installed.id)]
        : page.entries
      setExpertSquadResult(mergeExpertSquadPage({ ...page, entries }, expertSquads(), expertSquadIDs()))
    } catch (nextError) {
      if (!owns()) return
      setExpertSquadError({ operation: "search", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar)) setSquadRead(undefined)
    }
  }

  function retryExpertSquads(trigger: HTMLButtonElement): void {
    const directory = projectDirectory()
    const pillar = productPillar()
    const failure = expertSquadError()
    if (!targetAvailable() || !directory || !pillar || !failure || submitting() || squadRead()) return
    if (failure.operation === "more") return loadMoreExpertSquads(trigger)
    if (failure.operation === "search") {
      void searchSquads(expertSquadQuery(), trigger)
      return
    }
    void loadExpertSquadsForContext(directory, pillar, trigger)
  }

  return {
    expertSquadIDs, expertSquadQuery, setExpertSquadQuery, expertSquadLoading, expertSquadError,
    hasMoreExpertSquads, loadingMoreExpertSquads, loadMoreExpertSquads, squadResultsReady, selectedExpertSquadIDs,
    matchingExpertSquadIDs, isCurrentSquadCandidate, canFocusSquadMatch, hasSquadSearch, squadSearchNavigation,
    visibleExpertSquads, selectedExpertSquadCount, selectedExpertSquadSummary, noMatchingSquads,
    updateExpertSquadSelection, clearPendingSquadArrow, handleSquadSearchKeyDown, searchSquads, retryExpertSquads,
    loadExpertSquadsForContext, refreshSquadsAfterInstall, invalidateSquads, defaultSquads,
  }
}
