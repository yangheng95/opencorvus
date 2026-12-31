import { For, Show, createMemo, createResource } from "solid-js"

import { artifactReadLocatorKey, type ArtifactReadLocator as CanonicalArtifactReadLocator } from "@opencorvus-ai/plugin/artifact-read-locator-key"
import { formatErrorDetails } from "../utils/error-details"
import { formatTaskStopReason } from "../utils/task-stop-reason"
import { loadTurnCatalog, turnDetail, type TurnReceipt, type TurnDetail, type ArtifactReadLocator } from "../services/conversation-artifact"
import { localeTag, t, tc } from "../utils/i18n"
import { deliverySnapshotLabels } from "../utils/delivery-snapshot"
import { artifactByteCount } from "./ConversationArtifactInspector"
import { activeProjectDirectory } from "../services/project-directory"
import { openTaskArtifactInRightDock } from "../services/right-dock-artifact"
import { DeliveryRows } from "./DeliveryRows"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { ArtifactResourceDownload } from "./ArtifactResourceDownload"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { Feedback } from "./ui/Feedback"
import { conversationArtifactDisplayState, setConversationArtifactDisplayState } from "../store/conversation-ui"

const DEFAULT_VISIBLE_OUTPUT_COUNT = 5

type Summary = TurnReceipt & Omit<TurnDetail, "messageID">
type Entry = Summary["entries"][number]
type DeclaredOutput = Summary["declaredOutputs"][number]
type DeclaredOutputRow = {
  kind: "resource"
  declarations: DeclaredOutput[]
  resource: DeclaredOutput["resources"][number]
}

function artifactIdentity(entry: Entry): string {
  return `${entry.source}:${artifactReadLocatorKey(entry.locator as CanonicalArtifactReadLocator)}`
}

function artifactTypeLabel(entry: Entry): string {
  const locator = entry.locator as ArtifactReadLocator
  if (locator.source === "task_artifact_snapshot") return t("chat.artifacts.snapshot_kind")
  if (locator.source === "task_artifact_resource") return t("chat.artifacts.file_kind")
  return entry.artifact_type || entry.kind
}

function artifactResourceLabel(entry: Entry): string {
  return entry.resource_count > 0
    ? tc("chat.artifacts.resource_count", entry.resource_count, {
        count: entry.resource_count.toLocaleString(localeTag()),
      })
    : t(entry.source === "engine_artifact" ? "chat.artifacts.structured" : "chat.artifacts.snapshot")
}

function producerLabel(producer: Record<string, unknown> | null): string {
  if (!producer) return t("chat.artifacts.producer_unknown")
  if (
    (producer.owner_kind === "projected-worker" || producer.owner_kind === "projected-scheduler") &&
    typeof producer.agent_id === "string" &&
    producer.agent_id
  ) {
    return producer.agent_id
  }
  if (producer.owner_kind === "mission") return t("chat.artifacts.producer_mission")
  if (producer.owner_kind === "core" && typeof producer.component_id === "string" && producer.component_id) {
    return producer.component_id
  }
  return t("chat.artifacts.producer_unknown")
}

function outputLocator(output: DeclaredOutputRow): ArtifactReadLocator {
  return { source: "task_artifact_resource", ref: output.resource } as ArtifactReadLocator
}

function outputPrimaryLabel(output: DeclaredOutputRow): string {
  return output.resource.path
}

function outputSecondaryLabel(output: DeclaredOutputRow): string {
  return [...new Set(output.declarations.map((declaration) => producerLabel(declaration.producer)))].join(", ")
}

export function ConversationTurnArtifactSummary(props: { summary: TurnReceipt; onContentChanged?: () => void }) {
  // A Mission receipt moves to the last visible reply as the turn streams.
  const stateKey = () => JSON.stringify(["turn-artifacts", props.summary.scope, props.summary.task.id, props.summary.settlementEventID])
  const stopped = () => props.summary.task.status === "stopped"
  const deleted = () => props.summary.task.catalogAvailable === false
  const nonExpandable = () => stopped() || deleted()
  const expanded = () => !nonExpandable() && conversationArtifactDisplayState(stateKey())?.receiptExpanded === true
  const [catalog, { refetch }] = createResource(() => expanded() && props.summary, receipt => loadTurnCatalog(receipt))
  return (
    <section class="conversation-artifact-summary conversation-turn-artifact-summary" data-ui="conversation-turn-artifact-summary"
      data-task-id={props.summary.task.id} aria-label={t("chat.artifacts.label")}>
      <Show when={!nonExpandable()} fallback={
        <div class="conversation-artifact-summary__outcome" data-status={stopped() ? "stopped" : "deleted"} role="status">
          <strong>{t(stopped() ? "chat.artifacts.task_stopped" : "chat.artifacts.task_deleted")}</strong>
          <span>{props.summary.task.title}</span>
          <Show when={stopped() ? formatTaskStopReason(props.summary.task.reason) : undefined}>
            {(formatted) => (
              <span title={formatted().raw}>{formatted().summary}</span>
            )}
          </Show>
        </div>
      }>
        <Button type="button" variant="ghost" size="sm" tone="neutral"
          class="conversation-artifact-summary__header" title={props.summary.task.title} aria-expanded={expanded()} onClick={() => {
            setConversationArtifactDisplayState(stateKey(), { receiptExpanded: !expanded() })
            props.onContentChanged?.()
          }}>
          <Icon name="file-document" size="medium" />
          <strong>{t("chat.artifacts.label")}</strong>
          <span class="conversation-artifact-summary__file-total">{props.summary.task.title}</span>
          <Icon name={expanded() ? "chevron-down" : "chevron"} size="compact" />
        </Button>
        <Show when={expanded()}>
          <Show when={!catalog.error} fallback={
            <Feedback tone="error" title={t("chat.artifacts.read_failed")} details={formatErrorDetails(catalog.error)}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  tone="neutral"
                  size="sm"
                  aria-disabled={catalog.loading || undefined}
                  aria-busy={catalog.loading || undefined}
                  onClick={() => {
                    if (!catalog.loading) void refetch()
                  }}
                >
                  {t(catalog.loading ? "common.retrying" : "common.retry")}
                </Button>
              }>
              {t("chat.artifacts.read_failed_hint")}
            </Feedback>
          }>
            <Show when={!catalog.loading && catalog()} fallback={<span role="status">{t("chat.artifacts.loading")}</span>}>
              {(loaded) => <Show when={turnDetail(loaded(), props.summary)} fallback={<EmptyDelivery />}>
                {(detail) => <TurnContents summary={{ ...props.summary, ...detail(), messageID: props.summary.messageID }}
                  stateKey={stateKey()} onContentChanged={props.onContentChanged} />}
              </Show>}
            </Show>
          </Show>
        </Show>
      </Show>
    </section>
  )
}

function EmptyDelivery() {
  return <p class="conversation-artifact-summary__empty" role="status">{t("chat.artifacts.none")}</p>
}

function TurnContents(props: { summary: Summary; stateKey: string; onContentChanged?: () => void }) {
  const display = () => conversationArtifactDisplayState(props.stateKey)
  const outputsExpanded = () => display()?.outputsExpanded ?? false
  const recordsExpanded = () => display()?.recordsExpanded ?? false
  const snapshots = createMemo(() => deliverySnapshotLabels(props.summary.entries))
  const outputRows = createMemo<DeclaredOutputRow[]>(() => {
    const rows: DeclaredOutputRow[] = []
    const resources = new Map<string, Extract<DeclaredOutputRow, { kind: "resource" }>>()
    for (const declaration of props.summary.declaredOutputs) {
      if (declaration.resources.length === 0) {
        continue
      }
      for (const resource of declaration.resources) {
        const identity = JSON.stringify({ source: "task_artifact_resource", ref: resource })
        const existing = resources.get(identity)
        if (existing) {
          existing.declarations.push(declaration)
          continue
        }
        const row: Extract<DeclaredOutputRow, { kind: "resource" }> = {
          kind: "resource",
          declarations: [declaration],
          resource,
        }
        resources.set(identity, row)
        rows.push(row)
      }
    }
    return rows
  })
  const visibleOutputs = createMemo(() =>
    outputsExpanded() ? outputRows() : outputRows().slice(0, DEFAULT_VISIBLE_OUTPUT_COUNT),
  )
  const remainingOutputs = createMemo(() => Math.max(0, outputRows().length - DEFAULT_VISIBLE_OUTPUT_COUNT))
  const title = () => tc("chat.artifacts.count", outputRows().length, { count: outputRows().length.toLocaleString(localeTag()) })

  return (
    <>
        <Show when={outputRows().length === 0 && props.summary.entries.length === 0 && props.summary.providerErrors.length === 0}>
          <EmptyDelivery />
        </Show>

        <Show when={outputRows().length > 0}>
          <span class="conversation-artifact-summary__count">{title()}</span>
          <div class="conversation-artifact-summary__section">
            <div class="conversation-artifact-summary__artifacts">
              <DeliveryRows each={visibleOutputs()}>
                {(output) => {
                  const title = outputPrimaryLabel(output)
                  const basename = title.split(/[\\/]/).at(-1) || title
                  const clipboard = createClipboardCopy({
                    text: () => title,
                    label: () => t("artifact.actions.copy_name"),
                    diagnosticID: "delivery-name",
                  })
                  return (
                    <div class="conversation-artifact-summary__artifact-item">
                      <div class="conversation-artifact-summary__resource-row">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          class="conversation-artifact-summary__artifact conversation-artifact-summary__declared-output"
                          data-output-kind={output.kind}
                          onClick={() => {
                            openTaskArtifactInRightDock({
                              taskID: props.summary.task.id,
                              locator: outputLocator(output),
                              title: basename,
                              directory: activeProjectDirectory().trim(),
                              iconName: fileIconName(output.resource.path, output.resource.media_type),
                            })
                          }}
                        >
                          <span class="conversation-artifact-summary__format" aria-hidden="true">
                            <Icon name={fileIconName(output.resource.path, output.resource.media_type)} size="medium" />
                          </span>
                          <span class="conversation-artifact-summary__artifact-copy">
                            <strong>{title}</strong>
                            <span>
                              {[
                                snapshots().get(String(output.resource.snapshot.snapshot_id)),
                                outputSecondaryLabel(output),
                                artifactByteCount(output.resource.bytes),
                              ].filter(Boolean).join(" · ")}
                            </span>
                          </span>
                          <span class="conversation-artifact-summary__preview-label">
                            {t("artifact.actions.preview")}
                          </span>
                          <Icon name="panel-right" size="compact" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          tone="neutral"
                          size="icon"
                          aria-label={clipboard.label()}
                          aria-disabled={clipboard.pending() || undefined}
                          aria-busy={clipboard.pending() || undefined}
                          onClick={() => {
                            if (!clipboard.pending()) void clipboard.copy()
                          }}
                        >
                          <Icon name={clipboard.copied() ? "check" : "copy"} size="compact" />
                        </Button>
                        <ArtifactResourceDownload
                          taskID={props.summary.task.id}
                          locator={outputLocator(output)}
                          filename={title}
                        />
                      </div>
                      <Show when={clipboard.failure()}>
                        {(failure) => <Feedback tone="error" title={t("clipboard.copy_failed")} details={failure().details}>{failure().message}</Feedback>}
                      </Show>
                    </div>
                  )
                }}
              </DeliveryRows>
            </div>
            <Show when={remainingOutputs() > 0}>
              <Button
                type="button"
                variant="ghost"
                size="mini"
                tone="neutral"
                class="conversation-artifact-summary__disclosure"
                data-ui="conversation-output-disclosure"
                aria-expanded={outputsExpanded()}
                onClick={() => {
                  setConversationArtifactDisplayState(props.stateKey, { outputsExpanded: !outputsExpanded() })
                  props.onContentChanged?.()
                }}
              >
                <span>
                  {outputsExpanded()
                    ? t("chat.artifacts.show_less")
                    : tc("chat.artifacts.show_more", remainingOutputs(), {
                        count: remainingOutputs().toLocaleString(localeTag()),
                      })}
                </span>
                <Icon name={outputsExpanded() ? "chevron-down" : "chevron"} size="compact" />
              </Button>
            </Show>
          </div>
        </Show>

        <Show when={props.summary.entries.length > 0}>
          <div class="conversation-artifact-summary__records">
            <Button
              type="button"
              variant="ghost"
              size="mini"
              tone="neutral"
              class="conversation-artifact-summary__disclosure conversation-artifact-summary__records-disclosure"
              aria-expanded={recordsExpanded()}
              onClick={() => {
                setConversationArtifactDisplayState(props.stateKey, { recordsExpanded: !recordsExpanded() })
                props.onContentChanged?.()
              }}
            >
              <span>{t("chat.artifacts.delivery_records", { count: props.summary.entries.length.toLocaleString(localeTag()) })}</span>
              <Icon name={recordsExpanded() ? "chevron-down" : "chevron"} size="compact" />
            </Button>
            <Show when={recordsExpanded()}>
              <div class="conversation-artifact-summary__artifacts conversation-artifact-summary__record-list">
                <DeliveryRows each={props.summary.entries}>
                  {(entry) => {
                    const identity = artifactIdentity(entry)
                    const originalTitle = entry.label || entry.artifact_type || entry.kind
                    const title = createMemo(() => {
                      if (entry.locator.source !== "task_artifact_snapshot") return originalTitle
                      return [t("chat.artifacts.saved_files"), snapshots().get(entry.locator.snapshot.snapshot_id)].filter(Boolean).join(" · ")
                    })
                    return (
                      <div class="conversation-artifact-summary__artifact-item">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          class="conversation-artifact-summary__artifact"
                          data-artifact-source={entry.source}
                          data-artifact-id={identity}
                          onClick={() => {
                            openTaskArtifactInRightDock({
                              taskID: props.summary.task.id,
                              locator: entry.locator as ArtifactReadLocator,
                              title: title(),
                              directory: activeProjectDirectory().trim(),
                              iconName: "file-document",
                            })
                          }}
                        >
                          <span class="conversation-artifact-summary__row-icon" aria-hidden="true">
                            <Icon name="file-document" size="compact" />
                          </span>
                          <span class="conversation-artifact-summary__artifact-copy">
                            <strong>{title()}</strong>
                            <span>{artifactTypeLabel(entry)}</span>
                          </span>
                          <span class="conversation-artifact-summary__artifact-meta">
                            {artifactResourceLabel(entry)}
                          </span>
                          <Icon name="panel-right" size="compact" />
                        </Button>
                      </div>
                    )
                  }}
                </DeliveryRows>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={props.summary.providerErrors.length > 0}>
          <div class="conversation-artifact-summary__errors" role="alert">
            <For each={props.summary.providerErrors}>
              {(error) => (
                <span>{t("chat.artifacts.provider_error", { source: error.source, error: error.message })}</span>
              )}
            </For>
          </div>
        </Show>
    </>
  )
}
