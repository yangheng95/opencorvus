import { For, Show } from "solid-js"
import { createTwoFilesPatch } from "diff"
import { formatErrorDetails } from "../../../services/diagnostics"
import { type RsiAssetContentResponse, type RsiAssetFileEntry } from "../../../services/rsi-genome"
import { RsiInfoIcon } from "../RsiInfoIcon"
import { localeTag, t } from "../../../utils/i18n"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { Feedback } from "../../ui/Feedback"
import { Icon } from "../../ui/Icon"
import { createSearchResultNavigation, SearchField } from "../../ui/SearchField"
import { TextField } from "../../ui/TextField"
import { handleInlineFormEscape } from "../inline-form-escape"
import { SettingsEmpty } from "../layout"
import { type GenomeModel } from "./controller"
import { canCommitRsiAssetDraft } from "./model"
import { shortSha, formatBytes, tierLabel, assetSourceLabel, revealSection } from "./presentation"

export function AssetEditor(input: { model: GenomeModel }) {
  const {
    busyAction,
    runAction,
    assetsOpen,
    setAssetsOpen,
    conflict,
    saving,
    earlierSaved,
    assetFeedback,
    editDraft,
    acceptLatest,
    assetFilter,
    setAssetFilter,
    assetState,
    assetDraftContent,
    assetCommitTitle,
    filteredAssets,
    openAssetEditor,
    closeEditor,
    saveAsset,
    operationEntries,
    pointer,
    data,
  } = input.model
  let searchInput: HTMLInputElement | undefined
  let listElement: HTMLDivElement | undefined
  const assetNavigation = createSearchResultNavigation(
    () => Array.from(listElement?.querySelectorAll<HTMLButtonElement>('[data-ui="rsi-asset-edit-btn"]:enabled') ?? []),
    { returnToSearch: () => searchInput },
  )
  return (
    <Disclosure.Root
      variant="surface"
      size="sm"
      class="rsi-sub-disclosure"
      id="rsi-section-assets"
      open={assetsOpen()}
      onOpenChange={setAssetsOpen}
      data-ui="rsi-assets-disclosure"
    >
      <Disclosure.Trigger indicatorPosition="end">
        <span>
          {t("rsi.settings.editable_files", {
            count: data().assets.length.toLocaleString(localeTag()),
          })}
        </span>
      </Disclosure.Trigger>
      <Disclosure.Content class="rsi-sub-disclosure__body">
        <div class="rsi-assets-toolbar">
          <div class="rsi-genome-filter-bar">
            <SearchField
              clearable
              size="sm"
              inputRef={(el) => {
                searchInput = el
              }}
              inputDataUI="rsi-assets-search-input"
              clearDataUI="rsi-assets-search-clear"
              value={assetFilter()}
              placeholder={t("rsi.assets.search_placeholder")}
              ariaLabel={t("rsi.assets.search_placeholder")}
              ariaKeyShortcuts={filteredAssets().length > 0 ? "ArrowUp ArrowDown" : undefined}
              resultFocusTarget={assetNavigation.resultFocusTarget}
              onValueChange={setAssetFilter}
            />
          </div>
          <Show when={!pointer().allowBuiltinToolEvolution}>
            <p class="rsi-assets-policy-note" data-ui="rsi-builtin-tools-excluded-note">
              <Icon name="permission-workspace-auto" size="compact" />
              <span>{t("rsi.settings.builtin_protected")}</span>
            </p>
          </Show>
        </div>

        <Show
          when={filteredAssets().length > 0}
          fallback={
            <SettingsEmpty data-ui="rsi-assets-empty">
              {t(assetFilter().trim() ? "rsi.assets.no_matches" : "rsi.assets.empty")}
            </SettingsEmpty>
          }
        >
          <div class="rsi-genome-asset-list" ref={listElement} data-ui="rsi-assets-list">
            <For each={filteredAssets()}>
              {(entry: RsiAssetFileEntry) => (
                <div class="rsi-genome-asset-row" data-asset-path={entry.path}>
                  <div class="rsi-genome-asset-meta">
                    <code>{entry.path}</code>
                    <Show when={entry.effectiveSource !== "factory"}>
                      <Badge tone="accent" size="sm">
                        {assetSourceLabel(entry.effectiveSource)}
                      </Badge>
                    </Show>
                  </div>
                  <div class="rsi-clean-item__meta">
                    <RsiInfoIcon
                      label={t("rsi.info.asset_details")}
                      heading={entry.path}
                      entries={[
                        { label: t("rsi.info.scope"), value: assetSourceLabel(entry.effectiveSource) },
                        { label: t("rsi.info.tier"), value: tierLabel(entry.tier) },
                        { label: t("rsi.info.size"), value: formatBytes(entry.bytes) },
                      ]}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      tone="neutral"
                      data-ui="rsi-asset-edit-btn"
                      data-asset-path={entry.path}
                      aria-label={`${t("rsi.assets.inspect_edit")}: ${entry.path}`}
                      aria-keyshortcuts="ArrowUp ArrowDown Escape"
                      onKeyDown={assetNavigation.handleResultKeyDown}
                      onClick={(event) => openAssetEditor(entry.path, { focus: true, trigger: event.currentTarget })}
                    >
                      {t("rsi.assets.inspect_edit")}
                    </Button>
                  </div>
                </div>
              )}
            </For>
          </div>
        </Show>

        <Show when={assetState().status !== "idle"}>
          <div
            class="rsi-genome-drawer"
            ref={revealSection}
            data-ui="rsi-asset-editor"
            tabIndex={-1}
            onKeyDown={(event) => handleInlineFormEscape(event, () => closeEditor({ restoreFocus: true }), Boolean(saving()))}
          >
            <Show when={assetState().status === "loading"}>
              <Feedback>{t("rsi.loading")}</Feedback>
            </Show>
            <Show
              when={
                assetState().status === "error"
                  ? (assetState() as { status: "error"; path: string; error: unknown })
                  : null
              }
            >
              {(err) => (
                <Feedback tone="error" details={formatErrorDetails(err().error)}>
                  {t("rsi.action_failed")}
                </Feedback>
              )}
            </Show>
            <Show
              when={
                assetState().status === "ready"
                  ? (assetState() as { status: "ready"; asset: RsiAssetContentResponse }).asset
                  : null
              }
            >
              {(asset) => {
                const protectedBuiltinPrompt = () =>
                  !pointer().allowBuiltinToolEvolution && /(?:^|\/)prompts\/tools\/[^/]+\.txt$/.test(asset().path)
                return (
                  <>
                    <div ref={revealSection} class="rsi-genome-drawer-head">
                      <div class="rsi-genome-item-title">
                        <code>{asset().path}</code>
                        <RsiInfoIcon
                          label={t("rsi.info.asset_details")}
                          heading={asset().path}
                          entries={[
                            {
                              label: t("rsi.info.scope"),
                              value: assetSourceLabel(asset().effectiveSource),
                            },
                            { label: t("rsi.info.tier"), value: tierLabel(asset().tier) },
                          ]}
                        />
                      </div>
                      <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={() => closeEditor({ restoreFocus: true })}>
                        {t("common.close")}
                      </Button>
                    </div>

                    <Show when={protectedBuiltinPrompt()}>
                      <Feedback tone="warning" data-ui="rsi-builtin-editor-protected">
                        {t("rsi.reason.builtinToolDisabled")}
                      </Feedback>
                    </Show>

                    <Show when={earlierSaved()}>
                      <Feedback tone="warning">{t("rsi.assets.earlier_saved")}</Feedback>
                    </Show>
                    <TextField.Root size="sm">
                      <TextField.Input
                        disabled={protectedBuiltinPrompt()}
                        value={assetCommitTitle()}
                        aria-label={t("rsi.assets.commit_title_label")}
                        placeholder={t("rsi.assets.commit_title_label")}
                        onInput={(e) => {
                          editDraft(asset(), "title", e.currentTarget.value)
                        }}
                      />
                    </TextField.Root>

                    <textarea
                      readOnly={protectedBuiltinPrompt()}
                      spellcheck={false}
                      class="rsi-genome-textarea"
                      aria-label={asset().path}
                      value={assetDraftContent()}
                      onInput={(e) => {
                        if (protectedBuiltinPrompt()) return
                        editDraft(asset(), "content", e.currentTarget.value)
                      }}
                    />

                    <Show when={conflict()}>
                      {(latest) => (
                        <div class="rsi-genome-drawer">
                          <Feedback tone="warning">{t("rsi.draft.conflict")}</Feedback>
                          <strong>
                            {t("rsi.draft.current")} · {shortSha(latest().baseCommit)}
                          </strong>
                          <pre class="rsi-genome-code-block">{latest().content}</pre>
                          <pre class="rsi-genome-code-block">
                            {createTwoFilesPatch(
                              t("rsi.draft.base"),
                              t("rsi.draft.current"),
                              asset().content,
                              latest().content,
                            )}
                          </pre>
                          <pre class="rsi-genome-code-block">
                            {createTwoFilesPatch(
                              t("rsi.draft.base"),
                              t("rsi.draft.mine"),
                              asset().content,
                              assetDraftContent(),
                            )}
                          </pre>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            tone="neutral"
                            disabled={!!saving()}
                            onClick={() => acceptLatest(latest())}
                          >
                            {t("rsi.draft.reviewed")}
                          </Button>
                        </div>
                      )}
                    </Show>

                    <Show when={assetFeedback()}>
                      {(feedback) => (
                        <div data-ui="rsi-asset-feedback" tabIndex={-1}>
                          <Feedback
                            tone={feedback().tone}
                            title={feedback().message ? feedback().title : undefined}
                            details={feedback().detail}
                            actions={
                              feedback().operationID ? (
                                <RsiInfoIcon
                                  label={t("rsi.info.operation_ids")}
                                  heading={t("rsi.info.operation_ids")}
                                  entries={operationEntries(feedback())}
                                />
                              ) : undefined
                            }
                          >
                            {feedback().message || feedback().title}
                          </Feedback>
                        </div>
                      )}
                    </Show>

                    <div class="rsi-genome-item-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="solid"
                        tone="accent"
                        disabled={
                          !canCommitRsiAssetDraft({
                            draftContent: assetDraftContent(),
                            baseContent: asset().content,
                            commitTitle: assetCommitTitle(),
                            busy: Boolean(busyAction()),
                            hasConflict: Boolean(conflict()),
                            saving: Boolean(saving()),
                            protectedBuiltinPrompt: protectedBuiltinPrompt(),
                          })
                        }
                        data-ui="rsi-commit-asset"
                        aria-busy={Boolean(saving()) || undefined}
                        onClick={() => void runAction("commit-asset", () => saveAsset(asset(), false))}
                      >
                        {t("rsi.assets.commit_override")}
                      </Button>

                      <Show when={asset().overriddenInScope}>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          tone="neutral"
                          disabled={!!busyAction() || !!saving() || !!conflict()}
                          aria-busy={Boolean(saving()) || undefined}
                          onClick={() => void runAction("reset-asset", () => saveAsset(asset(), true))}
                        >
                          {t("rsi.assets.restore_lower")}
                        </Button>
                      </Show>
                    </div>
                  </>
                )
              }}
            </Show>
          </div>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}
