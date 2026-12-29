import { Feedback } from "../ui/Feedback"
import { For, Show } from "solid-js"
import { formatNumber, localeTag, t } from "../../utils/i18n"
import { formatErrorDetails } from "../../utils/error-details"
import { expertSquadPublicMarketURL, type ExpertSquadMarketItem } from "../../services/expert-squad"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Dialog } from "../ui/Dialog"
import { LinkButton } from "../ui/LinkButton"
import { Icon } from "../ui/Icon"
import { squadAgentVisual, squadMarkAccent, squadMonogram } from "../../utils/squad-visual"
import {
  expertSquadAgentCopy,
  expertSquadDescription,
  expertSquadSelectorSummary,
} from "../../utils/expert-squad-description"
import { type createMarketModel, isMarketEntryInstalledInScope } from "./market-model"
import { marketInstallActionKey, marketInstalledBadgeKey } from "./market-presentation"

export function ExpertSquadMarketPreview(props: { model: ReturnType<typeof createMarketModel> }) {
  const {
    refs, installationScope, busyAction, previewError, previewNotice, previewEntry, retryPreviewDetail, previewDetailLoading,
    currentPreviewDetail, closeMarketPreview, installMarketEntry, scopeAvailable, installing,
  } = props.model

  let previewBodyRef: HTMLDivElement | undefined

  return (
    <Dialog
      id="expertSquadMarketPreviewDialog"
      open={previewEntry() !== null}
      wide
      class="expert-squad-market-preview-dialog"
      returnFocusTarget={() => refs.previewReturnFocus?.() ?? null}
      onOpenAutoFocus={(event) => {
        if (previewBodyRef?.isConnected) {
          event.preventDefault()
          previewBodyRef.focus({ preventScroll: true })
        }
      }}
      onClose={closeMarketPreview}
      title={
        <Show when={previewEntry()} keyed>
          {(entry) => (
            <div class="expert-squad-market-preview__head">
              <span
                class="expert-squad-market-card__mark"
                style={{ "--squad-mark-accent": squadMarkAccent(entry.id) }}
                aria-hidden="true"
              >
                {squadMonogram(entry.name || entry.label || entry.id)}
              </span>
              <div class="expert-squad-market-preview__identity">
                <span>{entry.name || entry.label}</span>
                <code>
                  {entry.namespace}/{entry.id} · v{entry.version}
                </code>
              </div>
            </div>
          )}
        </Show>
      }
      footer={
        <Show when={previewEntry()} keyed>
          {(entry) => {
            const installedInTargetScope = () => isMarketEntryInstalledInScope(entry, installationScope())
            const busy = () => installing(entry)
            return (
              <div class="expert-squad-market-preview__footer">
                <LinkButton
                  variant="outline"
                  size="md"
                  tone="neutral"
                  href={expertSquadPublicMarketURL({
                    namespace: entry.namespace,
                    id: entry.id,
                    locale: localeTag(),
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icon name="web-search" size="compact" />
                  {t("expert_squad.market_preview_open_public")}
                </LinkButton>
                <div class="expert-squad-market-preview__footer-actions">
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    tone="neutral"
                    data-ui="expert-squad-market-preview-close"
                    onClick={closeMarketPreview}
                  >
                    {t("common.close")}
                  </Button>
                  <Button
                    type="button"
                    variant={installedInTargetScope() ? "outline" : "solid"}
                    size="md"
                    tone={installedInTargetScope() ? "neutral" : "accent"}
                    data-ui="expert-squad-market-preview-install"
                    disabled={!scopeAvailable() || installedInTargetScope()}
                    aria-disabled={busyAction() !== null || undefined}
                    aria-busy={busy() || undefined}
                    onClick={() => {
                      if (busyAction() === null) void installMarketEntry(entry)
                    }}
                  >
                    {t(
                      marketInstallActionKey({
                        scopes: entry.installation_scopes,
                        targetScope: installationScope(),
                        busy: busy(),
                      }),
                    )}
                  </Button>
                </div>
              </div>
            )
          }}
        </Show>
      }
    >
      <Show when={previewEntry()} keyed>
        {(entry) => {
          const installedBadgeKey = () => marketInstalledBadgeKey(entry.installation_scopes)
          const detailState = () => currentPreviewDetail()
          return (
            <div
              ref={(el) => {
                previewBodyRef = el
              }}
              class="expert-squad-market-preview__body"
              data-ui="expert-squad-market-preview-body"
              role="region"
              aria-label={entry.name || entry.label || entry.id}
              tabIndex={0}
            >
              <Show when={previewNotice(entry)}>
                {(text) => (
                  <Feedback tone="success" data-ui="expert-squad-market-preview-feedback">{text()}</Feedback>
                )}
              </Show>
              <Show when={previewError(entry)}>
                {(text) => (
                  <Feedback tone="error" data-ui="expert-squad-market-preview-feedback">{text()}</Feedback>
                )}
              </Show>
              <div class="expert-squad-market-preview__badges">
                <For each={entry.product_pillars}>
                  {(pillar) => (
                    <Badge tone="neutral">
                      {pillar === "code" ? t("expert_squad.market_filter_code") : t("expert_squad.market_filter_work")}
                    </Badge>
                  )}
                </For>
                <Show when={installedBadgeKey()}>
                  {(badgeKey) => <Badge tone="ok">{t(badgeKey())}</Badge>}
                </Show>
              </div>
              <Show when={expertSquadDescription(entry)}>
                {(description) => <p class="expert-squad-market-preview__desc">{description()}</p>}
              </Show>

              <Show when={detailState()?.kind === "loading"}>
                <div class="expert-squad-market-preview__loading" role="status">
                  <Icon name="loading" size="compact" />
                  <span>{t("expert_squad.loading")}</span>
                </div>
              </Show>

              <Show when={detailState()?.kind === "failed"}>
                <Feedback
                  tone="error"
                  details={formatErrorDetails(
                    detailState()?.kind === "failed" ? (detailState() as { kind: "failed"; cause: unknown }).cause : undefined,
                  )}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      aria-disabled={previewDetailLoading() || undefined}
                      aria-busy={previewDetailLoading() || undefined}
                      onClick={() => {
                        if (!previewDetailLoading()) void retryPreviewDetail()
                      }}
                    >
                      {t(previewDetailLoading() ? "common.retrying" : "common.retry")}
                    </Button>
                  }
                >
                  {t("expert_squad.market_preview_failed")}
                </Feedback>
              </Show>

              <Show when={detailState()?.kind === "ready" ? (detailState() as { kind: "ready"; detail: ExpertSquadMarketItem }).detail : undefined} keyed>
                {(detail) => (
                  <>
                    <div class="expert-squad-market-preview__kpis">
                      <div class="expert-squad-market-preview__kpi">
                        <span>{t("expert_squad.market_preview_agents")}</span>
                        <strong>{formatNumber(detail.agents.length)}</strong>
                      </div>
                      <div class="expert-squad-market-preview__kpi">
                        <span>{t("expert_squad.market_preview_tools")}</span>
                        <strong>{formatNumber(detail.tool_count)}</strong>
                      </div>
                      <div class="expert-squad-market-preview__kpi">
                        <span>{t("expert_squad.market_preview_skills")}</span>
                        <strong>{formatNumber(detail.skill_count)}</strong>
                      </div>
                      <div class="expert-squad-market-preview__kpi">
                        <span>{t("expert_squad.market_preview_mcp")}</span>
                        <strong>{formatNumber(detail.mcp_count)}</strong>
                      </div>
                    </div>

                    <Show when={expertSquadSelectorSummary(entry, detail.selector_summary)?.trim()}>
                      {(summary) => (
                        <div class="expert-squad-market-preview__selector">
                          <strong>{t("expert_squad.market_preview_selector")}</strong>
                          <p>{summary()}</p>
                        </div>
                      )}
                    </Show>

                    <Show when={detail.agents.length > 0}>
                      <div class="expert-squad-market-preview__agents">
                        <h3>{t("expert_squad.market_preview_agents")}</h3>
                        <div class="expert-squad-market-preview__agent-list">
                          <For each={detail.agents}>
                            {(agent) => {
                              const visual = squadAgentVisual(agent)
                              const copy = () => expertSquadAgentCopy(entry, agent)
                              return (
                                <div class="expert-squad-market-preview__agent-row">
                                  <span
                                    class="expert-squad-agent-icon"
                                    aria-hidden="true"
                                  >
                                    <Icon name={visual.icon} size="compact" />
                                  </span>
                                  <div class="expert-squad-market-preview__agent-copy">
                                    <div class="expert-squad-market-preview__agent-title">
                                      <strong>{copy().label}</strong>
                                    </div>
                                    <Show when={copy().description}>
                                      {(description) => <p>{description()}</p>}
                                    </Show>
                                  </div>
                                </div>
                              )
                            }}
                          </For>
                        </div>
                      </div>
                    </Show>
                  </>
                )}
              </Show>
            </div>
          )
        }}
      </Show>
    </Dialog>
  )
}
