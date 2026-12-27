import { For, Show, createUniqueId } from "solid-js"
import { triggerRsiEvolution, updateRsiPolicy } from "../../../services/rsi-genome"
import RsiLineageView from "../RsiLineageView"
import RsiQualification from "../RsiQualification"
import { localeTag, t } from "../../../utils/i18n"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../../../utils/keyboard"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { Icon } from "../../ui/Icon"
import { TextField } from "../../ui/TextField"
import { type GenomeModel } from "./controller"
import { AssetEditor } from "./AssetEditor"
import { OperationHistory } from "./OperationHistory"
import { AuditLog } from "./AuditLog"
import { ALL_MODULES, triggerFields } from "./model"
import { moduleLabel, tierLabel } from "./presentation"

export function DeveloperOptions(input: { model: GenomeModel }) {
  const triggerErrorPrefix = createUniqueId()
  const triggerErrorID = (key: string) => `${triggerErrorPrefix}-${key}`
  const {
    activePointer,
    effectiveScope,
    refresh,
    busyAction,
    runAction,
    identity,
    devOpen,
    setDevOpen,
    maxTier,
    setMaxTier,
    selectedModules,
    triggerDrafts,
    setTriggerDrafts,
    triggerKey,
    toggleTargetModule,
    triggerText,
    triggerAmount,
    triggerValues,
    triggerDirty,
    inspectGenerationDiff,
    currentReadiness,
    pointer,
    data,
    targetModules,
  } = input.model
  const unavailable = () => {
    const state = currentReadiness()?.state
    return state === "locked" || state === "staged" || state === "running"
  }
  const busy = () => Boolean(busyAction())
  const saveTriggerPolicy = () => {
    if (Boolean(busyAction()) || !triggerDirty()) return
    void runAction("save-trigger-policy", async () => {
      const key = triggerKey()
      const parsed = triggerValues()
      if (!parsed) return
      const op = await updateRsiPolicy({
        ...identity(effectiveScope()),
        minTriggerOccurrences: parsed.minOccurrences,
        minTriggerSignals: parsed.minSignals,
        cooldownHours: parsed.cooldownHours,
      })
      if (op.state === "done") setTriggerDrafts(key, undefined)
      return op
    })
  }
  return (
    <Disclosure.Root
      variant="surface"
      size="sm"
      class="rsi-sub-disclosure"
      open={devOpen()}
      onOpenChange={setDevOpen}
      data-ui="rsi-dev-options"
    >
      <Disclosure.Trigger indicatorPosition="end">
        <span>{t("rsi.settings.developer")}</span>
      </Disclosure.Trigger>
      <Disclosure.Content class="rsi-sub-disclosure__body">
        <div class="rsi-options-group">
          <span class="rsi-options-label">{t("rsi.settings.manual")}</span>
          <div class="rsi-genome-item-actions">
            <Button
              type="button"
              variant="outline"
              tone="neutral"
              size="sm"
              disabled={unavailable()}
              aria-disabled={busy() || undefined}
              aria-busy={busyAction() === "evolve" || undefined}
              data-ui="rsi-trigger-evolve"
              onClick={() => {
                if (busy()) return
                void runAction("evolve", () =>
                  triggerRsiEvolution({
                    ...identity(),
                    mode: "evolve",
                    maxTier: maxTier(),
                    targetModules: targetModules(),
                  }),
                )
              }}
            >
              {t("rsi.action.evolve")}
            </Button>
            <Show when={pointer().scope === "project"}>
              <Button
                type="button"
                variant="outline"
                tone="neutral"
                size="sm"
                disabled={unavailable()}
                aria-disabled={busy() || undefined}
                aria-busy={busyAction() === "crystallize" || undefined}
                data-ui="rsi-trigger-crystallize"
                onClick={() => {
                  if (busy()) return
                  void runAction("crystallize", () => triggerRsiEvolution({ ...identity(), mode: "crystallize" }))
                }}
              >
                {t("rsi.action.crystallize")}
              </Button>
            </Show>
            <Button
              type="button"
              variant="outline"
              tone="neutral"
              size="sm"
              disabled={unavailable()}
              aria-disabled={busy() || undefined}
              aria-busy={busyAction() === "prune" || undefined}
              data-ui="rsi-trigger-prune"
              onClick={() => {
                if (busy()) return
                void runAction("prune", () => triggerRsiEvolution({ ...identity(), mode: "prune" }))
              }}
            >
              {t("rsi.action.prune")}
            </Button>
          </div>
        </div>
        <div class="rsi-options-group" data-ui="rsi-module-selector">
          <span class="rsi-options-label">{t("rsi.action.target_modules")}</span>
          <div class="rsi-chip-group" role="group" aria-label={t("rsi.action.target_modules")}>
            <For each={ALL_MODULES}>
              {(mod) => {
                const active = () => selectedModules().includes(mod)
                return (
                  <button
                    type="button"
                    class="rsi-filter-chip"
                    data-active={active() ? "true" : "false"}
                    data-ui={`rsi-module-${mod}`}
                    aria-pressed={active()}
                    onClick={() => toggleTargetModule(mod)}
                  >
                    <Show when={active()}>
                      <Icon name="check" size="compact" />
                    </Show>
                    <span>{moduleLabel(mod)}</span>
                  </button>
                )
              }}
            </For>
          </div>
        </div>

        <div class="rsi-options-group">
          <span class="rsi-options-label">{t("rsi.controls.max_tier_label")}</span>
          <div class="rsi-segmented rsi-segmented--compact" role="group" aria-label={t("rsi.action.max_tier_aria")}>
            <For each={[1, 2, 3, 4] as const}>
              {(tierOpt) => (
                <button
                  type="button"
                  class="rsi-segmented__item"
                  data-active={maxTier() === tierOpt ? "true" : "false"}
                  aria-pressed={maxTier() === tierOpt}
                  title={tierLabel(tierOpt)}
                  data-ui={`rsi-tier-${tierOpt}`}
                  onClick={() => setMaxTier(tierOpt)}
                >
                  {`T${tierOpt}`}
                </button>
              )}
            </For>
          </div>
        </div>

        <div class="rsi-trigger-settings" data-ui="rsi-trigger-cadence-row">
          <span class="rsi-options-label">{t("rsi.policy.trigger_cadence_label")}</span>
          <div class="rsi-trigger-fields">
            <For each={triggerFields}>
              {(field) => (
                <label class="rsi-trigger-field">
                  <span>{t(field.label)}</span>
                  <TextField.Root size="sm" class="rsi-trigger-input" invalid={triggerAmount(field.key) === undefined}>
                    <TextField.Input
                      inputMode="numeric"
                      spellcheck={false}
                      autocomplete="off"
                      readOnly={busyAction() === "save-trigger-policy"}
                      aria-busy={busyAction() === "save-trigger-policy" || undefined}
                      value={triggerText(field.key)}
                      aria-label={t(field.label)}
                      aria-describedby={triggerAmount(field.key) === undefined ? triggerErrorID(field.key) : undefined}
                      aria-errormessage={triggerAmount(field.key) === undefined ? triggerErrorID(field.key) : undefined}
                      data-ui={field.control}
                      onInput={(e) => {
                        if (busyAction() === "save-trigger-policy") return
                        setTriggerDrafts(triggerKey(), { [field.key]: e.currentTarget.value })
                      }}
                      onKeyDown={(event) => {
                        if (isFormSubmitShortcut(event, false)) {
                          event.preventDefault()
                          saveTriggerPolicy()
                          return
                        }
                        if (
                          isPlainEscapeKey(event) &&
                          (busyAction() === "save-trigger-policy" || triggerDrafts[triggerKey()] !== undefined)
                        ) {
                          event.preventDefault()
                          event.stopPropagation()
                          if (busyAction() !== "save-trigger-policy") setTriggerDrafts(triggerKey(), undefined)
                        }
                      }}
                    />
                  </TextField.Root>
                </label>
              )}
            </For>
            <Button
              type="button"
              size="sm"
              variant="outline"
              tone="neutral"
              disabled={!triggerDirty()}
              aria-disabled={busy() || undefined}
              aria-busy={busyAction() === "save-trigger-policy" || undefined}
              data-ui="rsi-save-trigger-policy"
              onClick={saveTriggerPolicy}
            >
              {t("common.save")}
            </Button>
          </div>
          <For each={triggerFields}>
            {(field) => (
              <Show when={triggerAmount(field.key) === undefined}>
                <span id={triggerErrorID(field.key)} class="rsi-qualify-error" role="alert">
                  {t("rsi.policy.trigger_invalid", {
                    field: t(field.label),
                    minimum: pointer().triggerLimits.minimum[field.key].toLocaleString(localeTag()),
                    maximum: pointer().triggerLimits.maximum[field.key].toLocaleString(localeTag()),
                  })}
                </span>
              </Show>
            )}
          </For>
        </div>
        <div class="rsi-disclosure-stack">
          <Show when={pointer().scope === "project"}>
            <RsiQualification
              sources={data().replaySources}
              operations={data().operations}
              replayIsolation={data().replayIsolation}
              scope={effectiveScope()}
              busyAction={busyAction()}
              submit={(qualification) =>
                runAction("qualify", () =>
                  triggerRsiEvolution({ ...identity(), mode: "qualify", qualification }),
                )
              }
            />
          </Show>

          <AssetEditor model={input.model} />
          <Show when={data().lineage.length > 0}>
            <Disclosure.Root variant="surface" size="sm" class="rsi-sub-disclosure">
              <Disclosure.Trigger indicatorPosition="end">
                <span>{t("rsi.history.advanced_lineage")}</span>
              </Disclosure.Trigger>
              <Disclosure.Content class="rsi-sub-disclosure__body">
                <RsiLineageView
                  pointer={activePointer()!}
                  lineage={data().lineage}
                  compare={inspectGenerationDiff}
                  refresh={refresh}
                />
              </Disclosure.Content>
            </Disclosure.Root>
          </Show>

          <OperationHistory model={input.model} />
          <AuditLog model={input.model} />
        </div>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}
