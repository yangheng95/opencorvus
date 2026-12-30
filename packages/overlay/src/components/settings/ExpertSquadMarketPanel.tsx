import { Feedback } from "../ui/Feedback"
import { For, Show, createUniqueId } from "solid-js"
import { localeTag, t } from "../../utils/i18n"
import { formatErrorDetails } from "../../utils/error-details"
import { expertSquadPublicPageURL, type ExpertSquadInstallationScope } from "../../services/expert-squad"
import { clearExpertSquadInstallHandoff, expertSquadInstallHandoff } from "../../services/expert-squad-install-handoff"
import { getHostTransport } from "../../services/host-transport-runtime"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { LinkButton } from "../ui/LinkButton"
import { Icon } from "../ui/Icon"
import { squadMarkAccent, squadMonogram } from "../../utils/squad-visual"
import { expertSquadDescription } from "../../utils/expert-squad-description"
import { createSearchResultNavigation, SearchField } from "../ui/SearchField"
import { SelectField } from "../ui/SelectField"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow, SettingsSurface } from "./layout"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import { createMarketModel, isMarketEntryInstalledInScope } from "./market-model"
import { marketInstallActionKey, marketInstalledBadgeKey } from "./market-presentation"
import { ExpertSquadMarketPreview } from "./ExpertSquadMarketPreview"

export default function ExpertSquadMarketPanel() {
  const cardIDPrefix = createUniqueId()
  const model = createMarketModel()
  const {
    refs, installationScope, setInstallationScope, busyAction, error, notice, cardNotice, cardError, localImportNotice, localImportError,
    galleryQuery, setGalleryQuery, galleryPillar, setGalleryPillar, loadingMore, marketRead, retryMarketRead,
    marketEntries, marketNextCursor, showGallerySection, loadMoreMarketEntries, marketFailure, openMarketPreview,
    marketCountText, importFolder, openArchivePicker, importArchive, installMarketEntry, installHostedHandoff,
    scopeAvailable, marketDirectory, galleryButtons, deferGalleryArrowIfPending, installing,
  } = model
  const projectFolderPicker = createSettingsProjectFolderPicker({
    directory: marketDirectory,
    projectScopeTrigger: () => refs.gallerySearchInput ?? refs.marketBrowseLink,
  })

  const galleryNavigation = createSearchResultNavigation(
    galleryButtons,
    {
      returnToSearch: () => refs.gallerySearchInput,
      pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
      pageRow: (action) => action.closest<HTMLElement>(".expert-squad-market-card"),
    },
  )
  const marketResultFocusTarget = (edge: "first" | "last") => {
    if (deferGalleryArrowIfPending(edge)) return undefined
    return galleryNavigation.resultFocusTarget(edge)
  }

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
            <Show when={!marketDirectory()}>
              <SettingsProjectFolderButton picker={projectFolderPicker} primary />
            </Show>
            <LinkButton
              ref={(element) => { refs.marketBrowseLink = element }}
              class="expert-squad-market-web-action"
              variant={marketDirectory() ? "solid" : "outline"}
              size="md"
              tone={marketDirectory() ? "accent" : "neutral"}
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
                refs.gallerySearchInput = element
              }}
              inputDataUI="expert-squad-market-search-input"
              clearDataUI="expert-squad-market-search-clear"
              autocomplete="off"
              value={galleryQuery()}
              placeholder={t("expert_squad.market_search_placeholder")}
              ariaKeyShortcuts={marketEntries().length > 0 ? "ArrowUp ArrowDown" : undefined}
              resultFocusTarget={marketResultFocusTarget}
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
            <div class="expert-squad-market-scope" data-ui="expert-squad-market-scope">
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
                refs.galleryElement = element
              }}
              data-ui="expert-squad-market-gallery"
            >
              <For each={marketEntries()}>
              {(entry, index) => {
                const installedBadge = () => marketInstalledBadgeKey(entry.installation_scopes)
                const installed = () => installedBadge() !== null
                const installedInTargetScope = () => isMarketEntryInstalledInScope(entry, installationScope())
                const busy = () => installing(entry)
                const installLabelKey = () =>
                  marketInstallActionKey({
                    scopes: entry.installation_scopes,
                    targetScope: installationScope(),
                    busy: busy(),
                  })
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
                        <strong id={titleID()} title={entry.name || entry.label}>
                          {entry.name || entry.label}
                        </strong>
                        <span title={`${entry.namespace}/${entry.id} · v${entry.version}`}>
                          {entry.namespace}/{entry.id} · v{entry.version}
                        </span>
                      </div>
                      <Show when={installedBadge()}>
                        {(badgeKey) => <Badge tone="ok">{t(badgeKey())}</Badge>}
                      </Show>
                    </div>
                    <Show when={expertSquadDescription(entry)}>
                      {(description) => <p class="expert-squad-market-card__desc">{description()}</p>}
                    </Show>
                    <Show when={cardNotice(entry)}>
                      {(noticeText) => <Feedback tone="success">{noticeText()}</Feedback>}
                    </Show>
                    <Show when={cardError(entry)}>
                      {(errorText) => <Feedback tone="error">{errorText()}</Feedback>}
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
                          data-squad-namespace={entry.namespace}
                          aria-labelledby={`${detailsID()} ${titleID()}`}
                          aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                          onKeyDown={galleryNavigation.handleResultKeyDown}
                          onClick={() => openMarketPreview(entry)}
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
                          data-squad-namespace={entry.namespace}
                          aria-labelledby={`${installID()} ${titleID()}`}
                          disabled={!scopeAvailable() || installedInTargetScope()}
                          aria-disabled={busyAction() !== null || undefined}
                          aria-busy={busy() || undefined}
                          onClick={() => {
                            if (busyAction() === null) void installMarketEntry(entry)
                          }}
                        >
                          <span id={installID()}>{t(installLabelKey())}</span>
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

      <ExpertSquadMarketPreview model={model} />
    </SettingsPanel>
  )
}
