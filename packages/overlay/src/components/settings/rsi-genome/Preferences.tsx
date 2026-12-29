import { Show, createUniqueId } from "solid-js"
import { rsiProactiveBubblesEnabled, setRsiProactiveBubblesEnabled } from "../../../store/rsi-dock"
import { rollbackRsiGenome, updateRsiPolicy } from "../../../services/rsi-genome"
import { RsiInfoIcon } from "../RsiInfoIcon"
import { formatNumber, localeTag, t } from "../../../utils/i18n"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../../../utils/keyboard"
import { Button } from "../../ui/Button"
import { Icon } from "../../ui/Icon"
import { Switch } from "../../ui/Switch"
import { TextField } from "../../ui/TextField"
import { SettingsRow, SettingsSurface } from "../layout"
import { type GenomeModel } from "./controller"
import { MAX_RSI_DAILY_BUDGET_USD } from "./model"

export function Preferences(input: { model: GenomeModel }) {
  const budgetErrorID = `${createUniqueId()}-budget-error`
  const {
    effectiveScope,
    busyAction,
    runAction,
    identity,
    setLearning,
    budgets,
    setBudget,
    budgetKey,
    usd,
    budgetValue,
    budgetDirty,
    pointer,
    data,
  } = input.model
  let budgetInput: HTMLInputElement | undefined
  let saveBudgetButton: HTMLButtonElement | undefined
  const saveBudget = () => {
    if (Boolean(busyAction()) || !budgetDirty()) return
    const hadSaveFocus = document.activeElement === saveBudgetButton
    void runAction("save-budget", async () => {
      const key = budgetKey()
      const parsed = budgetValue()
      if (parsed === undefined) return
      const op = await updateRsiPolicy({
        ...identity(effectiveScope()),
        dailyBudgetUsd: parsed,
      })
      if (op.state === "done") {
        setBudget(key, undefined)
        if (hadSaveFocus) {
          queueMicrotask(() => {
            const active = document.activeElement
            const lostFocus =
              !active ||
              active === document.body ||
              active === document.documentElement ||
              !active.isConnected ||
              active === saveBudgetButton ||
              active.matches(":disabled")
            if (lostFocus && budgetInput?.isConnected && !budgetInput.disabled) {
              budgetInput.focus({ preventScroll: true })
            }
          })
        }
      }
      return op
    })
  }
  return (
    <>
      <SettingsSurface>
        <SettingsRow
          title={t("rsi.policy.auto_evolve_label")}
          desc={t("rsi.settings.auto_desc")}
          align="center"
          actions={
            <Switch
              checked={pointer().autoEvolveEnabled}
              disabled={pointer().factoryMode}
              readOnly={Boolean(busyAction())}
              aria-busy={Boolean(busyAction()) || undefined}
              data-ui="rsi-toggle-auto"
              aria-label={t("rsi.policy.auto_evolve_label")}
              onChange={(checked) => {
                if (!busyAction()) void setLearning(checked)
              }}
            />
          }
        />
        <SettingsRow
          title={t("rsi.settings.proactive_label")}
          desc={t("rsi.settings.proactive_desc")}
          align="center"
          actions={
            <Switch
              checked={rsiProactiveBubblesEnabled()}
              data-ui="rsi-proactive-bubbles-toggle"
              aria-label={t("rsi.settings.proactive_label")}
              onChange={setRsiProactiveBubblesEnabled}
            />
          }
        />

        <Show when={pointer().scope === "project"}>
          <SettingsRow
            title={
              <span class="rsi-row-title-inline">
                <span>{t("rsi.policy.projectActivation")}</span>
                <RsiInfoIcon
                  label={t("rsi.info.auto_activation_details")}
                  heading={t("rsi.policy.projectActivation")}
                  entries={[
                    {
                      label: t("rsi.info.dev_families"),
                      value: data().evalBank.automaticDevelopment.toLocaleString(localeTag()),
                    },
                    {
                      label: t("rsi.info.holdout_families"),
                      value: data().evalBank.automaticHoldout.toLocaleString(localeTag()),
                    },
                  ]}
                  note={t("rsi.gateway.revoke")}
                />
              </span>
            }
            desc={t("rsi.settings.auto_activation_desc")}
            align="center"
            actions={
              <Switch
                checked={pointer().projectAutoActivation}
                disabled={!pointer().autoEvolveEnabled}
                readOnly={Boolean(busyAction())}
                aria-busy={busyAction() === "project-activation" || undefined}
                aria-label={t("rsi.policy.projectActivation")}
                onChange={(checked) => {
                  if (busyAction()) return
                  void runAction("project-activation", () =>
                    updateRsiPolicy({ ...identity("project"), projectAutoActivation: checked }),
                  )
                }}
              />
            }
          />
        </Show>

        <SettingsRow
          title={t("rsi.policy.builtin_tools_label")}
          desc={t("rsi.settings.builtin_desc")}
          align="center"
          actions={
            <Switch
              checked={pointer().allowBuiltinToolEvolution}
              readOnly={Boolean(busyAction())}
              aria-busy={busyAction() === "toggle-builtin-tools" || undefined}
              data-ui="rsi-toggle-builtin-tools"
              aria-label={t("rsi.policy.builtin_tools_label")}
              onChange={(checked) => {
                if (busyAction()) return
                void runAction("toggle-builtin-tools", () =>
                  updateRsiPolicy({ ...identity(), allowBuiltinToolEvolution: checked }),
                )
              }}
            />
          }
        />

        <SettingsRow
          data-stack-narrow="true"
          title={
            <span class="rsi-row-title-inline">
              <span>{t("rsi.settings.budget_label")}</span>
              <RsiInfoIcon
                label={t("rsi.info.budget_details")}
                heading={t("rsi.info.budget")}
                entries={[
                  { label: t("rsi.info.spent"), value: usd().format(pointer().spentTodayUsd) },
                  { label: t("rsi.info.reserved"), value: usd().format(pointer().reservedBudgetUsd) },
                  {
                    label: t("rsi.info.unconfirmed"),
                    value: usd().format(pointer().uncertainMicro / 1e6),
                  },
                ]}
              />
            </span>
          }
          desc={t("rsi.settings.budget_desc")}
          align="center"
          actions={
            <div class="rsi-trigger-controls">
              <div class="rsi-genome-inline-control rsi-budget-control">
                <TextField.Root size="sm" class="rsi-budget-input" invalid={budgetValue() === undefined}>
                  <TextField.Input
                    ref={(el) => {
                      budgetInput = el
                    }}
                    inputMode="decimal"
                    spellcheck={false}
                    autocomplete="off"
                    data-ui="rsi-budget-input"
                    readOnly={busyAction() === "save-budget"}
                    aria-busy={busyAction() === "save-budget" || undefined}
                    value={budgets[budgetKey()] ?? String(pointer().dailyBudgetUsd)}
                    aria-label={t("rsi.settings.budget_label")}
                    aria-describedby={budgetValue() === undefined ? budgetErrorID : undefined}
                    aria-errormessage={budgetValue() === undefined ? budgetErrorID : undefined}
                    onInput={(e) => {
                      if (busyAction() === "save-budget") return
                      setBudget(budgetKey(), e.currentTarget.value)
                    }}
                    onKeyDown={(event) => {
                      if (isFormSubmitShortcut(event, false)) {
                        event.preventDefault()
                        saveBudget()
                        return
                      }
                      if (isPlainEscapeKey(event) && (busyAction() === "save-budget" || budgets[budgetKey()] !== undefined)) {
                        event.preventDefault()
                        event.stopPropagation()
                        if (busyAction() !== "save-budget") setBudget(budgetKey(), undefined)
                      }
                    }}
                  />
                </TextField.Root>
                <Button
                  ref={(el) => {
                    saveBudgetButton = el
                  }}
                  type="button"
                  size="sm"
                  variant="outline"
                  tone="neutral"
                  disabled={!budgetDirty()}
                  aria-disabled={Boolean(busyAction()) || undefined}
                  aria-busy={busyAction() === "save-budget" || undefined}
                  data-ui="rsi-save-budget"
                  onClick={saveBudget}
                >
                  {t("common.save")}
                </Button>
              </div>
              <Show when={budgetValue() === undefined}>
                <span id={budgetErrorID} class="rsi-qualify-error" role="alert">
                  {t("rsi.policy.invalid_budget")} ({formatNumber(0)}–{formatNumber(MAX_RSI_DAILY_BUDGET_USD)})
                </span>
              </Show>
            </div>
          }
        />
        <SettingsRow
          title={t("rsi.settings.recovery")}
          align="center"
          data-stack-narrow="true"
          actions={
            <div class="rsi-genome-item-actions">
              <Button
                type="button"
                variant="outline"
                tone="neutral"
                size="sm"
                disabled={pointer().activeCommit === pointer().lastKnownGoodCommit}
                aria-disabled={Boolean(busyAction()) || undefined}
                aria-busy={busyAction() === "rollback-lkg" || undefined}
                data-ui="rsi-rollback-lkg"
                onClick={() => {
                  if (busyAction()) return
                  void runAction("rollback-lkg", () =>
                    rollbackRsiGenome({
                      ...identity(),
                      targetActivationID: "last_known_good",
                      reason: t("rsi.rollback.to_lkg"),
                    }),
                  )
                }}
              >
                {t("rsi.rollback.to_lkg")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                tone="neutral"
                size="sm"
                disabled={pointer().activeCommit === "factory"}
                aria-disabled={Boolean(busyAction()) || undefined}
                aria-busy={busyAction() === "rollback-factory" || undefined}
                data-ui="rsi-rollback-factory"
                onClick={() => {
                  if (busyAction()) return
                  void runAction("rollback-factory", () =>
                    rollbackRsiGenome({
                      ...identity(),
                      targetActivationID: "factory",
                      reason: t("rsi.rollback.to_factory"),
                    }),
                  )
                }}
              >
                {t("rsi.rollback.to_factory")}
              </Button>
            </div>
          }
        />
      </SettingsSurface>

      <p class="rsi-quiet-note" data-ui="rsi-model-advisory">
        <Icon name="model-metadata" size="compact" />
        <span>{t("rsi.settings.model_note")}</span>
      </p>
    </>
  )
}
