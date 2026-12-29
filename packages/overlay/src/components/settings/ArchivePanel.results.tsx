import { For, Show, type Accessor, type JSX } from "solid-js"
import type { WorkLedgerItemRow } from "../../services/work-ledger"
import { archiveRowKey } from "../../services/archive-row-key"
import { detailStamp } from "../../utils/time"
import { localeTag, t } from "../../utils/i18n"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { SettingsDetailSection, SettingsEmpty, SettingsRow } from "./layout"
import {
  ArchiveFailureFeedback, kindIcon, kindLabel, archiveProjectName, archiveDisplayTitleParts,
  archiveActionText, archivedAt, type ArchiveFailure,
} from "./ArchivePanel.rows"

export function ArchiveResults(props: {
  rows: Accessor<WorkLedgerItemRow[]>
  query: Accessor<string>
  loading: Accessor<boolean>
  busyID: Accessor<string>
  panelFailure: Accessor<ArchiveFailure | undefined>
  canBrowseRows: Accessor<boolean>
  deletionUnconfirmed: (row: WorkLedgerItemRow) => boolean
  canOpenRow: (row: WorkLedgerItemRow) => boolean
  retryRead: () => JSX.Element
  headingRef: (element: HTMLSpanElement) => void
  onKeyDown: (event: KeyboardEvent) => void
  onOpenItem: (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => Promise<void>
  onRestore: (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => void
  onDelete: (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => void
}) {
  const {
    rows, query, loading, busyID, panelFailure, canBrowseRows, deletionUnconfirmed, canOpenRow, retryRead,
  } = props
  return (
    <SettingsDetailSection
      title={
        <span ref={props.headingRef} tabIndex={-1} data-ui="archive-heading-focus">
          {t("archive.heading")}
        </span>
      }
      description={
        <>
          {t("archive.description")}
          <Show when={canBrowseRows()}>
            <div id="archive-search-keyboard-hint">{t("archive.search_page_navigation")}</div>
          </Show>
        </>
      }
      actions={
        <Show when={rows().length > 0 || (!loading() && !panelFailure())}>
          <Badge tone={rows().length > 0 ? "accent" : "neutral"}>{rows().length.toLocaleString(localeTag())}</Badge>
        </Show>
      }
    >
      <Show when={rows().length > 0} fallback={
        <Show when={panelFailure()} fallback={
          <SettingsEmpty>
            {loading() ? t("common.loading") : query() ? t("archive.no_results") : t("archive.empty")}
          </SettingsEmpty>
        }>
          {(current) => (
            <ArchiveFailureFeedback
              failure={current()}
              actions={retryRead()}
            />
          )}
        </Show>
      }>
        <For each={rows()}>
          {(row) => {
            const titleParts = () => archiveDisplayTitleParts(row, rows())
            const title = () => titleParts().full
            return (
            <SettingsRow
              class="archive-row"
              align="center"
              data-ui="archive-row"
              data-kind={row.kind}
              data-experience={row.kind === "chat" ? row.experience : undefined}
              data-row-id={row.id}
              data-archive-row-key={archiveRowKey(row)}
              nativeTitle={title()}
              title={
                <span class="archive-row-title">
                  <span class="archive-row-title__icon" aria-hidden="true">
                    <Icon name={kindIcon(row)} size="medium" />
                  </span>
                  <span class="archive-row-title__text">
                    <span class="archive-row-title__base">{titleParts().base}</span>
                    <Show when={titleParts().suffix}>
                      {(suffix) => (
                        <>
                          {" "}
                          <span class="archive-row-title__suffix">{suffix()}</span>
                        </>
                      )}
                    </Show>
                  </span>
                </span>
              }
              desc={row.kind === "mission" && row.pendingPromptText ? (
                <span class="archive-row-request">
                  {t("mission.conversation.saved_request")} · <bdi>{row.pendingPromptText}</bdi>
                </span>
              ) : undefined}
              meta={
                <>
                  <span class="archive-row-kind">{kindLabel(row)}</span>
                  <span class="archive-row-project">{archiveProjectName(row)}</span>
                  <span>{t("archive.archived_at", { time: detailStamp(archivedAt(row)) })}</span>
                  <Show when={deletionUnconfirmed(row)}>
                    <span>{t("archive.delete_unconfirmed")}</span>
                  </Show>
                  <span class="archive-row-directory">{row.directory}</span>
                </>
              }
              actions={
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    aria-label={archiveActionText("archive.open_item", row, rows())}
                    aria-keyshortcuts={canOpenRow(row) ? "ArrowUp ArrowDown PageUp PageDown Escape" : undefined}
                    data-archive-action="open"
                    disabled={!canOpenRow(row)}
                    onKeyDown={props.onKeyDown}
                    onClick={(event) => void props.onOpenItem(row, event.currentTarget)}
                  >
                    {t("archive.open")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    tone="neutral"
                    data-chrome="icon-action"
                    data-ui="archive-restore"
                    data-archive-action="restore"
                    title={archiveActionText("archive.restore", row, rows())}
                    aria-label={archiveActionText("archive.restore", row, rows())}
                    disabled={!!busyID() || loading() || deletionUnconfirmed(row)}
                    onKeyDown={props.onKeyDown}
                    onClick={(event) => props.onRestore(row, event.currentTarget)}
                  >
                    <Icon name="archive-restore" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    tone="danger"
                    data-ui="archive-delete"
                    data-archive-action="delete"
                    disabled={!!busyID() || loading() || deletionUnconfirmed(row)}
                    title={archiveActionText("archive.delete_permanently", row, rows())}
                    aria-label={archiveActionText("archive.delete_permanently", row, rows())}
                    onKeyDown={props.onKeyDown}
                    onClick={(event) => props.onDelete(row, event.currentTarget)}
                  >
                    <Icon name="delete" />
                  </Button>
                </>
              }
            />
            )
          }}
        </For>
      </Show>
    </SettingsDetailSection>
  )
}
