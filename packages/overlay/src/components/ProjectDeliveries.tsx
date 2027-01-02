import type { CardPart } from "../utils/message-part"
import { createEffect, createMemo, createResource, createSignal, onCleanup, Show } from "solid-js"
import { parseConversationInteractiveArtifactMessagePart } from "@opencorvus-ai/transport-protocol"
import { boardStore } from "../store/board"
import { cardTreeStore } from "../store/card-tree"
import { formatErrorDetails } from "../utils/error-details"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { loadConversationArtifactFile, loadTurnCatalog, turnDetail, type TurnReceipt, type ArtifactReadLocator } from "../services/conversation-artifact"
import {
  cachedSessionInteractiveArtifactSummary,
  loadSessionInteractiveArtifact,
  loadSessionInteractiveArtifactSummary,
  type InteractiveArtifactSummary,
} from "../services/interactive-artifact"
import { activeProjectDirectory } from "../services/project-directory"
import {
  openInteractiveArtifactInRightDock,
  openTaskArtifactInRightDock,
} from "../services/right-dock-artifact"
import { documentChatTarget, sendContextToChat } from "../services/right-dock-chat-bridge"
import { formatPublishedArtifactQuote } from "../services/artifact-quote"
import { reportError } from "../services/diagnostics"
import { openArtifactSpace } from "../app/artifact-space-actions"
import { retrySelectedTaskSelection } from "../services/task"
import { localeTag, t } from "../utils/i18n"
import { filterDeliveries, type DeliveryKindFilter } from "../utils/deliveries-filter"
import { ArtifactResourceDownload } from "./ArtifactResourceDownload"
import { createRowPages, DeliveryRows } from "./DeliveryRows"
import { Section } from "./ui/Section"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { fileIconName } from "../utils/file-icon"
import { deliverySnapshotLabels } from "../utils/delivery-snapshot"

type Delivery = { id: string; title: string; description: string } & (
  | { kind: "resource"; taskID: string; locator: ArtifactReadLocator; snapshotLabel?: string }
  | {
      kind: "interactive"
      sessionID: string
      artifactID: string
      part: Extract<CardPart, { type: "interactive-artifact" }>
    }
)

type InteractiveArtifactLookup = {
  id: string
  sessionID: string
  artifactID: string
}

async function resolveInteractiveArtifactSummaries(
  source: { authority: ApiAuthority; directory: string; items: readonly InteractiveArtifactLookup[] },
  signal: AbortSignal,
): Promise<ReadonlyMap<string, InteractiveArtifactSummary>> {
  const resolved = new Map<string, InteractiveArtifactSummary>()
  if (!source.directory || source.items.length === 0) return resolved
  await Promise.all(
    source.items.map(async (item) => {
      if (signal.aborted || !isApiAuthorityCurrent(source.authority)) return
      try {
        const summary = await loadSessionInteractiveArtifactSummary({
          authority: source.authority,
          directory: source.directory,
          sessionID: item.sessionID,
          artifactID: item.artifactID,
          signal,
        })
        if (!signal.aborted && isApiAuthorityCurrent(source.authority)) {
          resolved.set(item.id, summary)
        }
      } catch {
        // Keep the generic fallback title for an individual interactive artifact if its metadata cannot be loaded.
      }
    }),
  )
  return resolved
}

function inventory() {
  const receipts: TurnReceipt[] = []
  const missions = new Set<string>()
  const rows = new Map<string, Delivery>()
  if (!boardStore.selectedSource || boardStore.taskSwitching) return { receipts, rows }
  const cards = Object.values(cardTreeStore.cards)
    .filter((card) => card.turnArtifacts?.length || card.parts.some((part) => part.type === "interactive-artifact"))
    .sort((a, b) => b.time - a.time)
  for (const card of cards) {
    for (const receipt of card.turnArtifacts ?? []) {
      if (receipt.task.status !== "settled") continue
      if (receipt.scope === "mission") {
        if (missions.has(receipt.task.id)) continue
        missions.add(receipt.task.id)
      }
      receipts.push(receipt)
    }
    for (const part of card.parts) {
      if (part.type !== "interactive-artifact") continue
      const artifact = parseConversationInteractiveArtifactMessagePart(part)
      const sessionID = String(part.sessionID || "").trim()
      const id = `${sessionID}:${artifact.artifactID}`
      rows.set(id, {
        id,
        kind: "interactive",
        sessionID,
        artifactID: artifact.artifactID,
        title: t("project_runtime.interactive_delivery"),
        description: t("project_runtime.interactive_delivery"),
        part,
      })
    }
  }
  return { receipts, rows }
}

function receiptInventoryKey(receipts: readonly TurnReceipt[]): string {
  return receipts.map((r) => `${r.task.id}:${r.settlementEventID}:${r.messageID}`).join("|")
}

const [loadedReceiptDeliveries, setLoadedReceiptDeliveries] = createSignal<{
  key: string
  authority: ApiAuthority
  count: number
}>()

/** A receipt proves a settlement; report exact total once the current receipt batch has loaded. */
export function currentConversationDeliveryCount(): number | undefined {
  const { rows, receipts } = inventory()
  if (receipts.length === 0) return rows.size
  const cached = loadedReceiptDeliveries()
  if (cached && isApiAuthorityCurrent(cached.authority) && cached.key === receiptInventoryKey(receipts)) {
    return rows.size + cached.count
  }
  return undefined
}

async function readDeliveries(source: { receipts: TurnReceipt[]; authority: ApiAuthority }) {
  const rows = new Map<string, Delivery>()
  for (const group of Map.groupBy(source.receipts, (receipt) => receipt.task.id).values()) {
    if (!isApiAuthorityCurrent(source.authority)) return { source, rows: [] as Delivery[] }
    const first = group[0]!
    const catalog = await loadTurnCatalog(first, group)
    if (!isApiAuthorityCurrent(source.authority)) return { source, rows: [] as Delivery[] }
    for (const receipt of first.scope === "mission" ? [first] : group) {
      const detail = turnDetail(catalog, receipt)
      if (!detail) continue
      const snapshots = deliverySnapshotLabels(detail.entries)
      for (const output of detail.declaredOutputs) {
        for (const resource of output.resources) {
          const locator = { source: "task_artifact_resource", ref: resource }
          const id = JSON.stringify(locator)
          rows.set(id, {
            id, kind: "resource", title: resource.path, description: receipt.task.title,
            snapshotLabel: snapshots.get(resource.snapshot.snapshot_id), taskID: receipt.task.id, locator,
          })
        }
      }
    }
  }
  return { source, rows: [...rows.values()] }
}

/** Format a resource delivery row into a clean filename headline and non-redundant directory/task context. */
function formatDeliveryPresentation(
  rawTitle: string,
  description: string,
  kind: Delivery["kind"],
  activeTaskTitle?: string,
  snapshotLabel?: string,
): { headline: string; subtitle?: string } {
  if (kind !== "resource") {
    return {
      headline: rawTitle,
      subtitle: description && description !== rawTitle ? description : undefined,
    }
  }
  const normalized = rawTitle.replace(/\\/g, "/")
  const slashIndex = normalized.lastIndexOf("/")
  const headline = slashIndex >= 0 ? normalized.slice(slashIndex + 1) || normalized : normalized
  const directory = slashIndex > 0 ? normalized.slice(0, slashIndex) : ""
  const distinctTask = description && description !== activeTaskTitle && description !== rawTitle ? description : ""
  const subtitle = [snapshotLabel, directory, distinctTask].filter(Boolean).join(" · ") || undefined
  return { headline, subtitle }
}

export function ProjectDeliveriesPanel() {
  const source = createMemo(inventory)
  const receipts = createMemo(() => source().receipts, [], {
    equals: (a, b) => a.length === b.length && a.every((row, i) => row.settlementEventID === b[i]?.settlementEventID &&
      row.messageID === b[i]?.messageID && row.task.title === b[i]?.task.title),
  })
  const batches = createRowPages(receipts)
  const filesSource = createMemo(() => ({ receipts: batches.visible(), authority: captureApiAuthority() }))
  const [files, { refetch }] = createResource(filesSource, readDeliveries)
  createEffect(() => {
    if (files.loading || files.error) return
    const loaded = files()
    const current = filesSource()
    if (!loaded || loaded.source !== current || !isApiAuthorityCurrent(loaded.source.authority)) return
    if (loaded.source.receipts.length !== receipts().length) return
    setLoadedReceiptDeliveries({
      key: receiptInventoryKey(loaded.source.receipts),
      authority: loaded.source.authority,
      count: loaded.rows.length,
    })
  })
  const interactiveLookupSource = createMemo(
    () => {
      const directory = activeProjectDirectory().trim()
      const items: InteractiveArtifactLookup[] = []
      for (const row of source().rows.values()) {
        if (row.kind !== "interactive" || !row.sessionID || !row.artifactID) continue
        items.push({ id: row.id, sessionID: row.sessionID, artifactID: row.artifactID })
      }
      if (!directory || items.length === 0) return undefined
      return { authority: captureApiAuthority(), directory, items }
    },
    undefined,
    {
      equals: (prev, next) =>
        prev?.authority.revision === next?.authority.revision &&
        prev?.directory === next?.directory &&
        prev?.items.length === next?.items.length &&
        (prev?.items.every((item, index) => item.id === next?.items[index]?.id) ?? true),
    },
  )
  let disposed = false
  let summaryAbort: AbortController | undefined
  const [quoting, setQuoting] = createSignal<string>()
  let quoteController: AbortController | undefined
  createEffect(() => {
    boardStore.selectEpoch
    activeProjectDirectory()
    onCleanup(() => quoteController?.abort())
  })
  async function quoteDelivery(delivery: Delivery) {
    const target = documentChatTarget()
    if (!target || quoting()) return
    const authority = captureApiAuthority()
    const selection = boardStore.selectEpoch
    const directory = activeProjectDirectory()
    const controller = new AbortController()
    quoteController = controller
    const options = { authority, directory, signal: controller.signal }
    const current = () => !disposed && !controller.signal.aborted && isApiAuthorityCurrent(authority) &&
      selection === boardStore.selectEpoch && directory === activeProjectDirectory() && target === documentChatTarget()
    setQuoting(delivery.id)
    try {
      const context = delivery.kind === "resource"
        ? await loadConversationArtifactFile({
            ...options, taskID: delivery.taskID, locator: delivery.locator, filename: delivery.title,
          })
        : formatPublishedArtifactQuote(await loadSessionInteractiveArtifact({
            ...options, sessionID: delivery.sessionID, artifactID: delivery.artifactID,
          }))
      if (current() && !sendContextToChat(context, target)) throw new Error(t("artifact.actions.failed"))
    } catch (error) {
      if (current()) reportError({
        id: "delivery-quote", title: t("artifact.actions.failed"), message: formatErrorDetails(error),
      })
    } finally {
      quoteController = undefined
      setQuoting(undefined)
    }
  }
  onCleanup(() => {
    disposed = true
    summaryAbort?.abort()
  })
  const [interactiveSummaries] = createResource(interactiveLookupSource, async (lookup) => {
    summaryAbort?.abort()
    const controller = new AbortController()
    summaryAbort = controller
    try {
      const summaries = await resolveInteractiveArtifactSummaries(lookup, controller.signal)
      return { source: lookup, summaries }
    } finally {
      if (summaryAbort === controller) summaryAbort = undefined
    }
  })
  const deliveries = createMemo(() => {
    const directory = activeProjectDirectory().trim()
    const authority = captureApiAuthority()
    const currentLookup = interactiveLookupSource()
    const loadedSummaryResult = interactiveSummaries.error ? undefined : interactiveSummaries()
    const loadedSummaries =
      loadedSummaryResult &&
      currentLookup &&
      loadedSummaryResult.source === currentLookup &&
      isApiAuthorityCurrent(loadedSummaryResult.source.authority)
        ? loadedSummaryResult.summaries
        : undefined
    const interactiveRows = [...source().rows.values()].map((row) => {
      if (row.kind !== "interactive") return row
      const summary =
        loadedSummaries?.get(row.id) ??
        (directory
          ? cachedSessionInteractiveArtifactSummary({
              authority,
              directory,
              sessionID: row.sessionID,
              artifactID: row.artifactID,
            })
          : undefined)
      if (!summary) return row
      const resolvedTitle = summary.title || t("project_runtime.interactive_delivery")
      const kindLabel = t(`artifact.kind.${summary.renderer}`)
      return {
        ...row,
        title: resolvedTitle,
        description: kindLabel,
      }
    })
    const currentFilesSource = filesSource()
    const loadedFiles = files.loading || files.error ? undefined : files()
    const fileRows =
      loadedFiles &&
      loadedFiles.source === currentFilesSource &&
      isApiAuthorityCurrent(loadedFiles.source.authority)
        ? loadedFiles.rows
        : []
    return [
      ...fileRows,
      ...interactiveRows,
    ]
  })
  const [retryingTask, setRetryingTask] = createSignal(false)
  const taskRetryBusy = () => retryingTask() || boardStore.taskSwitching
  const handleRetryTaskSelection = async () => {
    if (taskRetryBusy()) return
    setRetryingTask(true)
    try {
      await retrySelectedTaskSelection().catch(() => undefined)
    } finally {
      if (!disposed) setRetryingTask(false)
    }
  }
  const [query, setQuery] = createSignal("")
  const [kindFilter, setKindFilter] = createSignal<DeliveryKindFilter>("all")
  let searchInputRef: HTMLInputElement | undefined
  let listElement: HTMLDivElement | undefined
  const filteredDeliveries = createMemo(() =>
    filterDeliveries(deliveries(), { query: query(), kind: kindFilter() }),
  )
  const deliveryNavigation = createSearchResultNavigation(
    () => Array.from(listElement?.querySelectorAll<HTMLButtonElement>("button.project-delivery-open:enabled") ?? []),
    {
      returnToSearch: () => searchInputRef,
      pageViewport: (action) => action.closest<HTMLElement>(".project-deliveries-panel"),
      pageRow: (action) => action.closest<HTMLElement>(".project-delivery-row"),
    },
  )
  const hasMultipleKinds = createMemo(() => {
    const list = deliveries()
    return list.some((item) => item.kind === "resource") && list.some((item) => item.kind === "interactive")
  })
  const hasActiveFilter = () => Boolean(query().trim()) || kindFilter() !== "all"
  const clearFilters = (origin?: HTMLButtonElement) => {
    if (origin && document.activeElement === origin && searchInputRef?.isConnected && !searchInputRef.disabled) {
      searchInputRef.focus({ preventScroll: true })
    }
    setQuery("")
    setKindFilter("all")
  }
  const failure = () => {
    const error = boardStore.taskSelectionError
    return boardStore.selectedSource?.kind === "task" && error?.taskID === boardStore.selectedSource.id ? error : undefined
  }
  const emptyMessage = () => {
    if (files.loading) return t("chat.artifacts.loading")
    if (failure()) return t("task_scope.load_failed")
    if (boardStore.taskSwitching || boardStore.loading) return t("task_scope.loading")
    return t(boardStore.selectedSource ? "deliveries.empty" : "deliveries.choose_source")
  }
  const Inventory = () => (
    <Show
      when={deliveries().length > 0}
      fallback={
        <Show
          when={failure()}
          fallback={
            <div class="right-dock-panel-empty">
              <span class="right-dock-panel-empty__icon" aria-hidden="true">
                <Icon name={boardStore.taskSwitching || boardStore.loading ? "loading" : "file-document"} size="medium" />
              </span>
              <strong>{t("deliveries.title")}</strong>
              <p>{emptyMessage()}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="deliveries-open-space"
                onClick={() => openArtifactSpace({ directory: activeProjectDirectory().trim() || undefined, resetFilters: true })}
              >
                <Icon name="expert-squad-catalog" size="compact" />
                <span>{t("space.open_all")}</span>
              </Button>
            </div>
          }
        >
          {(err) => (
            <Feedback
              tone="error"
              details={err().details}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={taskRetryBusy() || undefined}
                  aria-busy={taskRetryBusy() || undefined}
                  onClick={() => void handleRetryTaskSelection()}
                >
                  {t(taskRetryBusy() ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {t("task_scope.load_failed")}
            </Feedback>
          )}
        </Show>
      }
    >
      <div class="project-deliveries-toolbar" data-ui="deliveries-toolbar">
        <SearchField
          size="sm"
          clearable
          class="project-deliveries-search"
          inputRef={(element) => {
            searchInputRef = element
          }}
          inputDataUI="deliveries-search-input"
          clearDataUI="deliveries-search-clear"
          ariaKeyShortcuts={filteredDeliveries().length > 0 ? "ArrowUp ArrowDown" : undefined}
          resultFocusTarget={deliveryNavigation.resultFocusTarget}
          value={query()}
          placeholder={t("deliveries.search_placeholder")}
          clearLabel={t("common.clear")}
          onValueChange={setQuery}
        />
        <Show when={hasMultipleKinds() || kindFilter() !== "all"}>
          <SegmentedControl<DeliveryKindFilter>
            size="sm"
            value={kindFilter()}
            ariaLabel={t("deliveries.filter_kind")}
            options={[
              { value: "all", label: t("deliveries.filter.all") },
              { value: "resource", label: t("deliveries.filter.files") },
              { value: "interactive", label: t("deliveries.filter.interactive") },
            ]}
            onChange={setKindFilter}
          />
        </Show>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          data-ui="deliveries-open-space"
          title={t("space.open_all")}
          onClick={() => openArtifactSpace({ directory: activeProjectDirectory().trim() || undefined, resetFilters: true })}
        >
          <span>{t("space.navigation")}</span>
          <Icon name="arrow-up-right" size="compact" />
        </Button>
      </div>
      <Show
        when={filteredDeliveries().length > 0}
        fallback={
          <div class="project-deliveries-filter-empty">
            <p class="empty-hint">{t("deliveries.no_matches")}</p>
            <Show when={hasActiveFilter()}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                onClick={(event) => clearFilters(event.currentTarget)}
              >
                {t("files.clear_filters")}
              </Button>
            </Show>
          </div>
        }
      >
        <Section
          title={t("project_runtime.deliveries", { count: filteredDeliveries().length.toLocaleString(localeTag()) })}
          indicatorPosition="end"
          class="project-deliveries-category"
          defaultOpen
        >
          <div class="project-deliveries-list" ref={listElement}>
            <DeliveryRows each={filteredDeliveries()}>
              {(delivery) => {
                const title = () => delivery.title
                const activeTaskTitle = () =>
                  boardStore.selectedSource?.kind === "task"
                    ? boardStore.tasks.find((item) => item.task.id === boardStore.selectedSource?.id)?.task.title
                    : undefined
                const presentation = () =>
                  formatDeliveryPresentation(
                    title(), delivery.description, delivery.kind, activeTaskTitle(),
                    delivery.kind === "resource" ? delivery.snapshotLabel : undefined,
                  )
                return (
                  <div class="project-delivery-row">
                    <Button
                      type="button"
                      variant="ghost"
                      tone="neutral"
                      size="sm"
                      class="project-delivery-open"
                      aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                      onKeyDown={deliveryNavigation.handleResultKeyDown}
                      title={title()}
                      onClick={() => {
                        const directory = activeProjectDirectory().trim()
                        if (delivery.kind === "resource") {
                          openTaskArtifactInRightDock({
                            taskID: delivery.taskID,
                            locator: delivery.locator,
                            title: presentation().headline,
                            directory,
                            iconName: fileIconName(delivery.title),
                            focus: true,
                          })
                          return
                        }
                        const parsed = parseConversationInteractiveArtifactMessagePart(delivery.part)
                        openInteractiveArtifactInRightDock({
                          sessionID: String(delivery.part.sessionID || "").trim(),
                          artifactID: parsed.artifactID,
                          directory,
                          title: title(),
                          part: delivery.part,
                          iconName: fileIconName(title()),
                          focus: true,
                        })
                      }}
                    >
                      <Icon name={fileIconName(delivery.title)} size="compact" />
                      <span>
                        <strong>{presentation().headline}</strong>
                        <Show when={presentation().subtitle}>
                          {(subtitle) => <small>{subtitle()}</small>}
                        </Show>
                      </span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      tone="neutral"
                      class="project-delivery-quote"
                      data-ui="delivery-quote-chat"
                      title={t("explorer.reference_in_chat")}
                      aria-label={`${t("explorer.reference_in_chat")}: ${presentation().headline}`}
                      aria-busy={quoting() === delivery.id}
                      disabled={!!quoting()}
                      onClick={() => void quoteDelivery(delivery)}
                    >
                      <Icon name="quotation" size="compact" />
                    </Button>
                    <Show when={delivery.kind === "resource" ? delivery : undefined}>
                      {(resource) => (
                        <ArtifactResourceDownload
                          taskID={resource().taskID}
                          locator={resource().locator}
                          filename={resource().title}
                        />
                      )}
                    </Show>
                  </div>
                )
              }}
            </DeliveryRows>
          </div>
        </Section>
      </Show>
    </Show>
  )
  return (
    <div class="project-deliveries-panel right-dock-panel-body">
      <batches.Controls />
      <Show when={files.error}>
        <Feedback
          tone="error"
          title={t("chat.artifacts.read_failed")}
          details={formatErrorDetails(files.error)}
          actions={
            <Button
              type="button"
              variant="outline"
              tone="neutral"
              size="sm"
              data-ui="deliveries-retry"
              aria-disabled={files.loading || undefined}
              aria-busy={files.loading || undefined}
              onClick={() => {
                if (!files.loading) void refetch()
              }}
            >
              {t(files.loading ? "common.retrying" : "common.retry")}
            </Button>
          }
        >
          {t("chat.artifacts.read_failed_hint")}
        </Feedback>
      </Show>
      <Show when={!files.error || deliveries().length}><Inventory /></Show>
    </div>
  )
}
