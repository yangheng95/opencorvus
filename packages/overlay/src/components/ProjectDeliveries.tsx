import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { parseConversationInteractiveArtifactMessagePart } from "@opencorvus-ai/transport-protocol"
import { boardStore } from "../store/board"
import { cardTreeStore } from "../store/card-tree"
import type { ArtifactReadLocator } from "../services/conversation-artifact"
import { loadSessionInteractiveArtifact } from "../services/interactive-artifact"
import { activeProjectDirectory } from "../services/project-directory"
import {
  openInteractiveArtifactInRightDock,
  openTaskArtifactInRightDock,
} from "../services/right-dock-artifact"
import { formatFileContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { retrySelectedTaskSelection } from "../services/task"
import { t } from "../utils/i18n"
import { filterDeliveries, type DeliveryKindFilter } from "../utils/deliveries-filter"
import { ArtifactResourceDownload } from "./ArtifactResourceDownload"
import { Section } from "./ui/Section"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import { fileIconName } from "../utils/file-icon"
import { deliverySnapshotLabels } from "../utils/delivery-snapshot"

type Delivery = { id: string; title: string; description: string } & (
  | { kind: "resource"; taskID: string; locator: ArtifactReadLocator; snapshotLabel?: string }
  | { kind: "interactive"; part: any }
)

/** One inventory derived from the current accepted conversation projection. */
export function currentConversationDeliveries(): Delivery[] {
  if (!boardStore.selectedSource || boardStore.taskSwitching) return []
  const rows = new Map<string, Delivery>()
  const cards = Object.values(cardTreeStore.cards)
    .filter((card) => card.turnArtifacts?.length || card.parts.some((part) => part.type === "interactive-artifact"))
    .sort((a, b) => b.time - a.time)
  for (const card of cards) {
    for (const summary of card.turnArtifacts ?? []) {
      const snapshots = deliverySnapshotLabels(summary.entries)
      for (const output of summary.declaredOutputs) {
        for (const resource of output.resources) {
          const locator = { source: "task_artifact_resource", ref: resource }
          const id = JSON.stringify(locator)
          rows.set(id, {
            id,
            kind: "resource",
            title: resource.path,
            description: summary.task.title,
            snapshotLabel: snapshots.get(String(resource.snapshot.snapshot_id)),
            taskID: summary.task.id,
            locator,
          })
        }
      }
    }
    for (const part of card.parts) {
      if (part.type !== "interactive-artifact") continue
      const artifact = parseConversationInteractiveArtifactMessagePart(part)
      const id = `${part.sessionID}:${artifact.artifactID}`
      rows.set(id, {
        id,
        kind: "interactive",
        title: t("project_runtime.interactive_delivery"),
        description: t("project_runtime.interactive_delivery"),
        part,
      })
    }
  }
  return [...rows.values()]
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
  const deliveries = createMemo(currentConversationDeliveries)
  const [query, setQuery] = createSignal("")
  const [kindFilter, setKindFilter] = createSignal<DeliveryKindFilter>("all")
  const filteredDeliveries = createMemo(() =>
    filterDeliveries(deliveries(), { query: query(), kind: kindFilter() }),
  )
  const hasMultipleKinds = createMemo(() => {
    const list = deliveries()
    return list.some((item) => item.kind === "resource") && list.some((item) => item.kind === "interactive")
  })
  const hasActiveFilter = () => Boolean(query().trim()) || kindFilter() !== "all"
  const clearFilters = () => {
    setQuery("")
    setKindFilter("all")
  }
  const failure = () => {
    const error = boardStore.taskSelectionError
    return boardStore.selectedSource?.kind === "task" && error?.taskID === boardStore.selectedSource.id ? error : undefined
  }
  const emptyMessage = () => {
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
                  onClick={() => void retrySelectedTaskSelection().catch(() => undefined)}
                >
                  {t("common.retry")}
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
          inputDataUI="deliveries-search-input"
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
      </div>
      <Show
        when={filteredDeliveries().length > 0}
        fallback={
          <div class="project-deliveries-filter-empty">
            <p class="empty-hint">{t("deliveries.no_matches")}</p>
            <Show when={hasActiveFilter()}>
              <Button type="button" variant="outline" size="sm" tone="neutral" onClick={clearFilters}>
                {t("files.clear_filters")}
              </Button>
            </Show>
          </div>
        }
      >
        <Section
          title={t("project_runtime.deliveries", { count: filteredDeliveries().length })}
          indicatorPosition="end"
          class="project-deliveries-category"
          defaultOpen
        >
          <div class="project-deliveries-list">
            <For each={filteredDeliveries()}>
              {(delivery) => {
                const [artifact] = createResource(
                  () =>
                    delivery.kind === "interactive"
                      ? {
                          sessionID: delivery.part.sessionID,
                          artifactID: parseConversationInteractiveArtifactMessagePart(delivery.part).artifactID,
                          directory: activeProjectDirectory(),
                        }
                      : undefined,
                  loadSessionInteractiveArtifact,
                )
                const title = () =>
                  artifact.error ? t("artifact.load_failed") : artifact()?.payload.title || delivery.title
                const activeTaskTitle = () =>
                  boardStore.selectedSource?.kind === "task"
                    ? boardStore.tasks.find((item) => item.id === boardStore.selectedSource?.id)?.title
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
                      onClick={() => {
                        const formatted = formatFileContextForChat({ path: title() })
                        if (formatted) sendContextToChat(formatted)
                      }}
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
            </For>
          </div>
        </Section>
      </Show>
    </Show>
  )
  return (
    <div class="project-deliveries-panel right-dock-panel-body">
      <Inventory />
    </div>
  )
}
