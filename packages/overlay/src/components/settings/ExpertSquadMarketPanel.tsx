import { Feedback } from "../ui/Feedback"
import { For, Show, createUniqueId } from "solid-js"
import { formatNumber, localeTag, t } from "../../utils/i18n"
import { formatErrorDetails } from "../../utils/error-details"
import {
  expertSquadPublicMarketURL, expertSquadPublicPageURL, type ExpertSquadInstallationScope,
  type ExpertSquadMarketItem,
} from "../../services/expert-squad"
import { clearExpertSquadInstallHandoff, expertSquadInstallHandoff } from "../../services/expert-squad-install-handoff"
import { getHostTransport } from "../../services/host-transport-runtime"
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
import { createSearchResultNavigation, SearchField } from "../ui/SearchField"
import { SelectField } from "../ui/SelectField"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow, SettingsSurface } from "./layout"
import { createMarketModel, isMarketEntryInstalledInScope } from "./market-model"

export default function ExpertSquadMarketPanel() {
  const cardIDPrefix = createUniqueId()
  const {
    refs, installationScope, setInstallationScope, busyAction, error, notice, localImportNotice, localImportError,
    galleryQuery, setGalleryQuery,
    galleryPillar, setGalleryPillar, loadingMore, previewEntry, marketRead, retryMarketRead, marketEntries,
    marketNextCursor, showGallerySection, loadMoreMarketEntries, marketFailure, retryPreviewDetail,
    previewDetailLoading, currentPreviewDetail, openMarketPreview, closeMarketPreview, marketCountText, importFolder, openArchivePicker,
    importArchive, installMarketEntry, installHostedHandoff, scopeAvailable,
  } = createMarketModel()

  let gallerySearchInput: HTMLInputElement | undefined
  let galleryElement: HTMLDivElement | undefined
  const galleryNavigation = createSearchResultNavigation(
    () => Array.from(galleryElement?.querySelectorAll<HTMLButtonElement>('[data-ui="expert-squad-market-preview"]:enabled') ?? []),
    {
      returnToSearch: () => gallerySearchInput,
      pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
      pageRow: (action) => action.closest<HTMLElement>(".expert-squad-market-card"),
    },
  )

  return (
    <SettingsPanel class="expert-squad-market-entry-panel">
      <Show when={notice()}>
        <Feedback tone="success">{notice()}</Feedback>
      </Show>
      <Show when={error()}>
        <Feedback tone="error">{error()}</Feedback>
      </Show>

      <SettingsGroup>
        <SettingsSurface class="expert-squad-market-entry" data-ui="expert-squad-market-entry">
          <div class="expert-squad-market-entry-header">
            <div class="expert-squad-market-entry-mark" aria-hidden="true">
              <Icon name="expert-squad" size="large" />
            </div>
            <div class="expert-squad-market-entry-copy">
              <p>{t("expert_squad.market_intro")}</p>
              <div class="expert-squad-market-facts">
                <Show when={marketFailure()} fallback={<span role="status">{marketCountText()}</span>}>
                  {(failure) => (
                    <Feedback
                      ref={(element) => { refs.marketCountFeedback = element }}
                      tone="error"
                      details={formatErrorDetails(failure().cause)}
                      actions={
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          aria-disabled={marketRead.loading || undefined}
                          aria-busy={marketRead.loading || undefined}
                          onClick={() => { if (!marketRead.loading) void retryMarketRead() }}
                        >
                          {t(marketRead.loading ? "common.retrying" : "common.retry")}
                        </Button>
                      }
                    >
                      {t("expert_squad.market_count_failed")}
                    </Feedback>
                  )}
                </Show>
              </div>
            </div>
          </div>
          <div class="expert-squad-market-entry-actions">
            <LinkButton
              ref={(element) => { refs.marketBrowseLink = element }}
              class="expert-squad-market-web-action"
              variant="solid"
              size="md"
              tone="accent"
              data-ui="expert-squad-market-web"
              href={expertSquadPublicPageURL({ locale: localeTag(), page: "market" })}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="web-search" size="medium" />
              <span>{t("expert_squad.market_open_web")}</span>
            </LinkButton>
            <LinkButton
              class="expert-squad-market-publish-action"
              variant="outline"
              size="md"
              tone="neutral"
              data-ui="expert-squad-market-publish"
              href={expertSquadPublicPageURL({ locale: localeTag(), page: "publish" })}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="upload" size="medium" />
              <span>{t("expert_squad.market_publish")}</span>
            </LinkButton>
          </div>
        </SettingsSurface>
      </SettingsGroup>

      <Show when={showGallerySection()}>
        <SettingsGroup
          class="expert-squad-market-featured"
          title={t("expert_squad.market_gallery_title")}
          description={t("expert_squad.market_gallery_body")}
        >
          <div class="expert-squad-market-toolbar">
            <SearchField
              clearable
              class="expert-squad-market-search"
              dataUI="expert-squad-market-search"
              inputRef={(element) => {
                gallerySearchInput = element
                refs.gallerySearchInput = element
              }}
              inputDataUI="expert-squad-market-search-input"
              clearDataUI="expert-squad-market-search-clear"
              autocomplete="off"
              value={galleryQuery()}
              placeholder={t("expert_squad.market_search_placeholder")}
              ariaKeyShortcuts={marketEntries().length > 0 ? "ArrowUp ArrowDown" : undefined}
              resultFocusTarget={galleryNavigation.resultFocusTarget}
              onValueChange={setGalleryQuery}
            />
            <div class="expert-squad-market-filters" role="toolbar" aria-label={t("expert_squad.market_gallery_title")}>
              <For each={["all", "code", "work"] as const}>
                {(pillar) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="expert-squad-market-filter"
                    data-ui={`expert-squad-market-filter-${pillar}`}
                    data-selected={galleryPillar() === pillar ? "true" : undefined}
                    aria-pressed={galleryPillar() === pillar}
                    onClick={() => setGalleryPillar(pillar)}
                  >
                    {t(`expert_squad.market_filter_${pillar}`)}
                  </Button>
                )}
              </For>
            </div>
          </div>
          <Show
            when={marketEntries().length > 0}
            fallback={
              <Show when={!marketRead.loading}>
                <SettingsSurface class="expert-squad-market-empty">
                  <SettingsEmpty>{t("expert_squad.market_empty_results")}</SettingsEmpty>
                </SettingsSurface>
              </Show>
            }
          >
            <div
              class="expert-squad-market-gallery"
              ref={(element) => {
                galleryElement = element
                refs.galleryElement = element
              }}
              data-ui="expert-squad-market-gallery"
            >
              <For each={marketEntries()}>
              {(entry, index) => {
                const installed = () => entry.installation_scopes.length > 0
                const installedInTargetScope = () => isMarketEntryInstalledInScope(entry, installationScope())
                const busy = () => busyAction() === `market:${entry.id}`
                const titleID = () => `${cardIDPrefix}-title-${index()}`
                const detailsID = () => `${cardIDPrefix}-details-${index()}`
                const installID = () => `${cardIDPrefix}-install-${index()}`
                return (
                  <article
                    class="expert-squad-market-card"
                    data-installed={installed() ? "true" : "false"}
                    aria-labelledby={titleID()}
                  >
                    <div class="expert-squad-market-card__head">
                      <span
                        class="expert-squad-market-card__mark"
                        style={{ "--squad-mark-accent": squadMarkAccent(entry.id) }}
                        aria-hidden="true"
                      >
                        {squadMonogram(entry.name || entry.label || entry.id)}
                      </span>
                      <div class="expert-squad-market-card__identity">
                        <strong id={titleID()}>{entry.name || entry.label}</strong>
                        <span>
                          {entry.namespace}/{entry.id} · v{entry.version}
                        </span>
                      </div>
                      <Show when={installed()}>
                        <Badge tone="ok">{t("expert_squad.market_installed")}</Badge>
                      </Show>
                    </div>
                    <Show when={expertSquadDescription(entry)}>
                      {(description) => <p class="expert-squad-market-card__desc">{description()}</p>}
                    </Show>
                    <div class="expert-squad-market-card__foot">
                      <div class="expert-squad-market-card__tags">
                        <For each={entry.product_pillars}>
                          {(pillar) => (
                            <Badge tone="neutral">
                              {pillar === "code" ? t("expert_squad.market_filter_code") : t("expert_squad.market_filter_work")}
                            </Badge>
                          )}
                        </For>
                      </div>
                      <div class="expert-squad-market-card__actions">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          data-ui="expert-squad-market-preview"
                          data-squad-id={entry.id}
                          aria-labelledby={`${detailsID()} ${titleID()}`}
                          aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                          onKeyDown={galleryNavigation.handleResultKeyDown}
                          onClick={(event) => openMarketPreview(entry, event.currentTarget)}
                        >
                          <span id={detailsID()}>{t("expert_squad.market_details")}</span>
                        </Button>
                        <Button
                          type="button"
                          variant={installedInTargetScope() ? "outline" : "solid"}
                          size="sm"
                          tone={installedInTargetScope() ? "neutral" : "accent"}
                          data-ui="expert-squad-market-install"
                          data-squad-id={entry.id}
                          aria-labelledby={`${installID()} ${titleID()}`}
                          disabled={!scopeAvailable() || installedInTargetScope()}
                          aria-disabled={busyAction() !== null || undefined}
                          aria-busy={busy() || undefined}
                          onClick={() => {
                            if (busyAction() === null) void installMarketEntry(entry)
                          }}
                        >
                          <span id={installID()}>
                            {busy()
                              ? t("expert_squad.installing")
                              : installedInTargetScope()
                                ? t("expert_squad.market_installed")
                                : t("expert_squad.market_install")}
                          </span>
                        </Button>
                      </div>
                    </div>
                  </article>
                )
              }}
              </For>
            </div>
            <Show when={marketNextCursor()}>
              <div class="expert-squad-market-more">
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  data-ui="expert-squad-market-load-more"
                  aria-disabled={loadingMore() || undefined}
                  aria-busy={loadingMore() || undefined}
                  onClick={() => {
                    if (!loadingMore()) void loadMoreMarketEntries()
                  }}
                >
                  {loadingMore() ? t("common.loading") : t("expert_squad.market_load_more")}
                </Button>
              </div>
            </Show>
          </Show>
        </SettingsGroup>
      </Show>

      <SettingsGroup title={t("expert_squad.local_install_title")} description={t("expert_squad.local_install_body")}>
        <SettingsSurface class="expert-squad-local-install" data-ui="expert-squad-local-install">
          <SettingsRow
            title={t("expert_squad.local_install_scope")}
            desc={t("expert_squad.local_install_scope_note")}
            align="center"
            actions={
              <SelectField
                value={installationScope()}
                options={[
                  { value: "global", label: t("expert_squad.local_scope_global") },
                  { value: "project", label: t("expert_squad.local_scope_project") },
                ]}
                ariaLabel={t("expert_squad.local_install_scope")}
                onChange={(value) => setInstallationScope(value as ExpertSquadInstallationScope)}
                disabled={!scopeAvailable() || busyAction() !== null}
              />
            }
          />
          <SettingsRow
            title={t("expert_squad.local_folder_title")}
            desc={t(
              getHostTransport().kind === "tauri"
                ? "expert_squad.local_folder_body"
                : "expert_squad.local_folder_desktop_only",
            )}
            align="center"
            actions={
              <Button
                type="button"
                variant="outline"
                size="md"
                tone="neutral"
                data-ui="expert-squad-import-folder"
                onClick={() => {
                  if (busyAction() === null) void importFolder()
                }}
                disabled={!scopeAvailable() || getHostTransport().kind !== "tauri"}
                aria-disabled={busyAction() !== null || undefined}
                aria-busy={busyAction() === "import-folder" || undefined}
              >
                {busyAction() === "import-folder"
                  ? t("expert_squad.local_installing")
                  : t("expert_squad.local_choose_folder")}
              </Button>
            }
          />
          <SettingsRow
            title={t("expert_squad.local_archive_title")}
            desc={t("expert_squad.local_archive_body")}
            align="center"
            actions={
              <Button
                type="button"
                variant="outline"
                size="md"
                tone="neutral"
                data-ui="expert-squad-import-archive"
                onClick={() => {
                  if (busyAction() === null) openArchivePicker()
                }}
                disabled={!scopeAvailable()}
                aria-disabled={busyAction() !== null || undefined}
                aria-busy={busyAction() === "import-archive" || undefined}
              >
                {busyAction() === "import-archive"
                  ? t("expert_squad.local_installing")
                  : t("expert_squad.local_choose_archive")}
              </Button>
            }
          />
          <input
            ref={(element) => {
              refs.archiveInput = element
            }}
            class="expert-squad-file-input"
            type="file"
            accept=".zip,application/zip"
            onCancel={() => void importArchive(undefined)}
            onChange={(event) => void importArchive(event.currentTarget.files?.[0])}
          />
        </SettingsSurface>
        <Show when={localImportNotice()}>
          {(text) => (
            <Feedback
              ref={(element) => {
                refs.localImportFeedback = element
              }}
              tone="success"
              data-ui="expert-squad-local-import-feedback"
            >
              {text()}
            </Feedback>
          )}
        </Show>
        <Show when={localImportError()}>
          {(failure) => (
            <Feedback
              ref={(element) => {
                refs.localImportFeedback = element
              }}
              tone="error"
              details={failure().details}
              data-ui="expert-squad-local-import-feedback"
            >
              {failure().message}
            </Feedback>
          )}
        </Show>
      </SettingsGroup>

      <Show when={expertSquadInstallHandoff()} keyed>
        {(handoff) => (
          <SettingsGroup title={t("expert_squad.hosted_handoff_badge")}>
            <SettingsSurface class="expert-squad-hosted-handoff" data-ui="expert-squad-hosted-handoff">
              <div class="expert-squad-hosted-handoff-copy">
                <Badge tone="accent">{t("expert_squad.hosted_handoff_badge")}</Badge>
                <h2>{t("expert_squad.hosted_handoff_title", { id: handoff.id })}</h2>
                <p>{t("expert_squad.hosted_handoff_body")}</p>
                <code>
                  {handoff.namespace}/{handoff.id}@{handoff.version}
                </code>
                <code>sha256:{handoff.packageDigest}</code>
              </div>
              <div class="expert-squad-hosted-handoff-actions">
                <Button
                  type="button"
                  variant="solid"
                  size="md"
                  tone="accent"
                  onClick={() => {
                    if (busyAction() === null) void installHostedHandoff("project")
                  }}
                  disabled={!scopeAvailable()}
                  aria-disabled={busyAction() !== null || undefined}
                  aria-busy={busyAction() === "handoff:project" || undefined}
                >
                  {busyAction() === "handoff:project"
                    ? t("expert_squad.installing")
                    : t("expert_squad.install_project")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  onClick={() => {
                    if (busyAction() === null) void installHostedHandoff("global")
                  }}
                  disabled={!scopeAvailable()}
                  aria-disabled={busyAction() !== null || undefined}
                  aria-busy={busyAction() === "handoff:global" || undefined}
                >
                  {busyAction() === "handoff:global" ? t("expert_squad.installing") : t("expert_squad.install_global")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  onClick={() => {
                    if (busyAction() === null) clearExpertSquadInstallHandoff(handoff)
                  }}
                  aria-disabled={busyAction() !== null || undefined}
                >
                  {t("common.cancel")}
                </Button>
              </div>
            </SettingsSurface>
          </SettingsGroup>
        )}
      </Show>

      <Dialog
        id="expertSquadMarketPreviewDialog"
        open={previewEntry() !== null}
        wide
        class="expert-squad-market-preview-dialog"
        returnFocusTarget={() => refs.previewReturnFocus}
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
              const latestEntry = () =>
                marketEntries().find((item) => item.id === entry.id && item.namespace === entry.namespace) ?? entry
              const installedInTargetScope = () => isMarketEntryInstalledInScope(latestEntry(), installationScope())
              const busy = () => busyAction() === `market:${entry.id}`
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
                    <Button type="button" variant="outline" size="md" tone="neutral" onClick={closeMarketPreview}>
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
                        if (busyAction() === null) void installMarketEntry(latestEntry())
                      }}
                    >
                      {busy()
                        ? t("expert_squad.installing")
                        : installedInTargetScope()
                          ? t("expert_squad.market_installed")
                          : t("expert_squad.market_install")}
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
            const latestEntry = () =>
              marketEntries().find((item) => item.id === entry.id && item.namespace === entry.namespace) ?? entry
            const installed = () => latestEntry().installation_scopes.length > 0
            const detailState = () => currentPreviewDetail()
            return (
              <div class="expert-squad-market-preview__body" data-ui="expert-squad-market-preview-body">
                <Show when={notice()}>
                  <Feedback tone="success" data-ui="expert-squad-market-preview-feedback">{notice()}</Feedback>
                </Show>
                <Show when={error()}>
                  <Feedback tone="error" data-ui="expert-squad-market-preview-feedback">{error()}</Feedback>
                </Show>
                <div class="expert-squad-market-preview__badges">
                  <For each={entry.product_pillars}>
                    {(pillar) => (
                      <Badge tone="neutral">
                        {pillar === "code" ? t("expert_squad.market_filter_code") : t("expert_squad.market_filter_work")}
                      </Badge>
                    )}
                  </For>
                  <Show when={installed()}>
                    <Badge tone="ok">{t("expert_squad.market_installed")}</Badge>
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
    </SettingsPanel>
  )
}
