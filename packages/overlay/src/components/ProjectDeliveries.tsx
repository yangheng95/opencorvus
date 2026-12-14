import { createEffect, createMemo, createResource, createSignal, For, Show } from "solid-js"
import { parseConversationInteractiveArtifactMessagePart } from "@opencorvus-ai/transport-protocol"
import { boardStore } from "../store/board"
import { cardTreeStore } from "../store/card-tree"
import type { ArtifactReadLocator } from "../services/conversation-artifact"
import { loadSessionInteractiveArtifact } from "../services/interactive-artifact"
import { activeProjectDirectory } from "../services/project-directory"
import { captureApiAuthority } from "../services/api"
import { retrySelectedTaskSelection } from "../services/task"
import { t } from "../utils/i18n"
import { ArtifactResourceDownload } from "./ArtifactResourceDownload"
import { ConversationArtifactInspector } from "./ConversationArtifactInspector"
import { InteractiveArtifactPart } from "./InteractiveArtifactPart"
import { Section } from "./ui/Section"
import { Feedback } from "./ui/Feedback"
import { Dialog } from "./ui/Dialog"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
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
  const [selected, setSelected] = createSignal<Delivery>()
  let opener: HTMLButtonElement | null = null
  createEffect(() => {
    void boardStore.selectEpoch
    void captureApiAuthority().revision
    setSelected(undefined)
    opener = null
  })
  const deliveries = createMemo(currentConversationDeliveries)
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
      <Section
        title={t("project_runtime.deliveries", { count: deliveries().length })}
        indicatorPosition="end"
        class="project-deliveries-category"
        defaultOpen
      >
        <div class="project-deliveries-list">
          <For each={deliveries()}>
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
                    onClick={(event) => {
                      opener = event.currentTarget
                      setSelected({ ...delivery, title: title() })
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
  )
  const Preview = () => (
    <Dialog
      open={Boolean(selected())}
      onClose={() => setSelected(undefined)}
      returnFocusTarget={() => opener}
      title={selected()?.title ?? ""}
      wider
      formClass="artifact-preview-dialog-form"
      headerActions={
        <Button
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          title={t("common.close")}
          aria-label={t("common.close")}
          onClick={() => setSelected(undefined)}
        >
          <Icon name="close" />
        </Button>
      }
    >
      <Show when={selected()}>
        {(delivery) => (
          <div class="artifact-preview-dialog-body">
            <Show
              when={
                delivery().kind === "resource" ? (delivery() as Extract<Delivery, { kind: "resource" }>) : undefined
              }
            >
              {(resource) => (
                <ConversationArtifactInspector
                  taskID={resource().taskID}
                  locator={resource().locator}
                  title={resource().title}
                />
              )}
            </Show>
            <Show
              when={
                delivery().kind === "interactive"
                  ? (delivery() as Extract<Delivery, { kind: "interactive" }>)
                  : undefined
              }
            >
              {(interactive) => <InteractiveArtifactPart part={interactive().part} />}
            </Show>
          </div>
        )}
      </Show>
    </Dialog>
  )
  return (
    <div class="project-deliveries-panel right-dock-panel-body">
      <Inventory />
      <Preview />
    </div>
  )
}
