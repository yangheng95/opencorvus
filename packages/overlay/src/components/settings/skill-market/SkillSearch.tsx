import { For, Show } from "solid-js"
import { t, tc } from "../../../utils/i18n"
import { guardModifiedSearchEscape, guardNativeFormEnter } from "../../../utils/keyboard"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { TextField } from "../../ui/TextField"
import { SelectField } from "../../ui/SelectField"
import { handleInlineFormEscape } from "../inline-form-escape"
import { SettingsDetailSection, SettingsEmpty, SettingsGroup, SettingsRow } from "../layout"
import { type SkillModel } from "./skill-controller"
import { type FormSelectOption } from "./model"

export function SkillSearch(input: { model: SkillModel }) {
  const {
    marketNumber,
    skillPanelActive,
    marketRiskLabel,
    skillPolicyOptions,
    marketQuery,
    setMarketQuery,
    marketSearchResult,
    marketDetail,
    setMarketDetail,
    marketPolicy,
    setMarketPolicy,
    marketLoading,
    resetMarket,
    handleMarketSearch,
    handleMarketInspect,
    handleMarketInstall,
  } = input.model
  return (
    <Show when={skillPanelActive()}>
      <SettingsGroup
        class="extension-settings-group skill-market-group"
        title={t("skill.market_title")}
        description={t("skill.market_intro")}
        contentInset
        actions={<Badge tone="neutral">skills.sh</Badge>}
      >
        <div class="extension-settings-body">
          <form
            class="skill-market-search"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              void handleMarketSearch()
            }}
          >
            <TextField.Root as="label">
              <TextField.Label>{t("skill.market_query")}</TextField.Label>
              <TextField.Input
                type="search"
                data-ui="skill-market-search-input"
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                readOnly={marketLoading()}
                value={marketQuery()}
                placeholder={t("skill.market_query_placeholder")}
                onInput={(event) => {
                  resetMarket()
                  setMarketQuery(event.currentTarget.value)
                }}
                onKeyDown={(event) => {
                  if (guardNativeFormEnter(event) || guardModifiedSearchEscape(event)) return
                  if (marketLoading() || marketDetail() || marketQuery() || marketSearchResult()) {
                    handleInlineFormEscape(
                      event,
                      () => {
                        if (marketDetail()) {
                          setMarketDetail(undefined)
                          return
                        }
                        resetMarket()
                        setMarketQuery("")
                      },
                      marketLoading(),
                    )
                  }
                }}
              />
            </TextField.Root>
            <div class="dialog-actions compact">
              <Button
                type="submit"
                variant="solid"
                size="md"
                tone="accent"
                data-ui="skill-market-search-submit"
                disabled={marketQuery().trim().length < 2}
                aria-disabled={marketLoading() || undefined}
                aria-busy={marketLoading() || undefined}
              >
                {marketLoading() ? t("common.loading") : t("common.search")}
              </Button>
            </div>
          </form>

          <Show when={marketDetail()}>
            {(selected) => (
              <SettingsDetailSection
                class="skill-market-detail"
                onKeyDown={(event) => handleInlineFormEscape(event, () => setMarketDetail(undefined), marketLoading())}
                title={selected().name}
                description={selected().description}
                actions={
                  <Badge
                    tone={selected().risk.level === "high" ? "bad" : selected().risk.level === "medium" ? "warn" : "ok"}
                  >
                    {t("skill.market_risk", { risk: marketRiskLabel(selected().risk.level) })}
                  </Badge>
                }
              >
                <SettingsRow
                  title={t("skill.market_source")}
                  desc={<code class="skill-market-code">{selected().repository}</code>}
                />
                <SettingsRow
                  title={t("skill.market_hash")}
                  desc={<code class="skill-market-code">{selected().hash}</code>}
                />
                <SettingsRow
                  title={t("skill.market_files")}
                  desc={
                    <div class="skill-market-file-list">
                      <For each={selected().files}>
                        {(file) => (
                          <span class="skill-market-file-chip">
                            <code>{file.path}</code>
                            <small>{marketNumber(file.size)} B</small>
                          </span>
                        )}
                      </For>
                    </div>
                  }
                />
                <SettingsRow
                  title={t("skill.policy")}
                  actions={
                    <SelectField<FormSelectOption>
                      value={marketPolicy()}
                      options={skillPolicyOptions()}
                      disabled={marketLoading()}
                      ariaLabel={t("skill.policy")}
                      onChange={(value) => setMarketPolicy(value as "allow" | "deny")}
                      optionData={(option) => ({ "data-value": option.value })}
                    />
                  }
                />
                <div class="dialog-actions compact skill-market-detail-actions">
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    tone="neutral"
                    aria-disabled={marketLoading() || undefined}
                    onClick={() => {
                      if (!marketLoading()) setMarketDetail(undefined)
                    }}
                  >
                    {t("common.close")}
                  </Button>
                  <Button
                    type="button"
                    variant="solid"
                    size="md"
                    tone="accent"
                    disabled={selected().installed}
                    aria-disabled={marketLoading() || undefined}
                    aria-busy={marketLoading() || undefined}
                    onClick={() => {
                      if (!marketLoading() && !selected().installed) void handleMarketInstall(selected())
                    }}
                  >
                    {selected().installed ? t("common.loaded") : t("skill.market_install")}
                  </Button>
                </div>
              </SettingsDetailSection>
            )}
          </Show>

          <Show when={marketSearchResult()}>
            {(result) => (
              <SettingsDetailSection
                class="extension-list skill-market-results"
                title={t("skill.market_results")}
                actions={<Badge tone="neutral">{marketNumber(result().items.length)}</Badge>}
              >
                <For
                  each={result().items}
                  fallback={<SettingsEmpty>{t("skill.market_no_results", { query: result().query })}</SettingsEmpty>}
                >
                  {(candidate) => (
                    <SettingsRow
                      class="extension-settings-row skill-market-result-row"
                      align="center"
                      leading={
                        <span class="skill-market-mark" aria-hidden="true">
                          {candidate.name.slice(0, 1).toUpperCase()}
                        </span>
                      }
                      title={candidate.name}
                      desc={<code class="skill-market-code">{candidate.source}</code>}
                      meta={
                        <small>
                          {tc("skill.market_installs", candidate.installs, { count: marketNumber(candidate.installs) })}
                          <Show when={candidate.source_type === "well-known"}>
                            {" · "}
                            {t("skill.market_review_unavailable")}
                          </Show>
                        </small>
                      }
                      interactive
                      actions={
                        <div class="extension-settings-actions">
                          <Show when={candidate.installed}>
                            <Badge tone="ok">{t("common.loaded")}</Badge>
                          </Show>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            tone="neutral"
                            disabled={candidate.source_type === "well-known"}
                            aria-disabled={marketLoading() || undefined}
                            aria-busy={marketLoading() || undefined}
                            title={
                              candidate.source_type === "well-known" ? t("skill.market_review_unavailable") : undefined
                            }
                            onClick={() => {
                              if (!marketLoading()) void handleMarketInspect(candidate)
                            }}
                          >
                            {t("skill.market_review")}
                          </Button>
                        </div>
                      }
                    />
                  )}
                </For>
              </SettingsDetailSection>
            )}
          </Show>
        </div>
      </SettingsGroup>
    </Show>
  )
}
