import { For, Show } from "solid-js"
import { cancelRsiOperation } from "../../../services/rsi-genome"
import { openConfigDialog } from "../../../services/config-dialog-control"
import { appStore } from "../../../store/app"
import { outcomeTitle, reasonLabel } from "../rsi-control"
import { isRsiEvaluationModelMissing } from "../rsi-presentation"
import { RsiInfoIcon } from "../RsiInfoIcon"
import { t } from "../../../utils/i18n"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Feedback } from "../../ui/Feedback"
import { type GenomeModel } from "./controller"
import { formatGenerationNotes, renderReasonText } from "./presentation"

export function StatusCard(input: { model: GenomeModel; replayIsolationNotice?: string }) {
  const {
    busyAction,
    runAction,
    identity,
    setLearning,
    inspectGenerationDiff,
    currentReadiness,
    pointer,
    openCurrentConversation,
    confirmEvolution,
    approveStaged,
    operationEntries,
  } = input.model
  const readiness = () => currentReadiness()!
  const evaluationModelMissing = () =>
    (readiness().primaryAction === "check" || readiness().primaryAction === "evolve") &&
    isRsiEvaluationModelMissing({
      configLoaded: appStore.config !== null,
      configuredModel: appStore.config?.model,
    })
  return (
    <section
      class="rsi-status-card"
      data-state={readiness().state}
      data-ui="rsi-status-card"
      aria-label={t(`rsi.status.${readiness().state}_title`)}
    >
      <div class="rsi-status-card__head">
        <span class="rsi-status-dot" data-state={readiness().state} aria-hidden="true" />
        <strong class="rsi-status-card__title">{t(`rsi.status.${readiness().state}_title`)}</strong>
        <Badge size="sm" tone="neutral">
          {t(readiness().autoEvolveEnabled ? "rsi.policy.auto_evolve_label" : "rsi.gateway.manual")}
        </Badge>
      </div>

      <Show when={readiness().stagedGeneration}>
        {(gen) => (
          <div class="rsi-status-card__staged">
            <strong class="rsi-status-card__staged-title">{gen().title}</strong>
            <Show when={formatGenerationNotes(gen())}>
              {(summary) => <p class="rsi-status-card__summary">{summary()}</p>}
            </Show>
          </div>
        )}
      </Show>
      <p class="rsi-status-card__summary">{t(`rsi.status.${readiness().state}_summary`)}</p>
      <Show when={input.replayIsolationNotice}>
        {(notice) => <Feedback tone="warning" data-ui="rsi-status-replay-isolation">{notice()}</Feedback>}
      </Show>

      <Show when={readiness().reasons.length > 0}>
        <ul class="rsi-reason-list" data-ui="rsi-reason-list">
          <For each={readiness().reasons}>{(reason) => <li>{renderReasonText(reason)}</li>}</For>
        </ul>
      </Show>

      <Show when={readiness().state === "running" && readiness().activeOperation}>
        {(op) => (
          <div class="rsi-status-card__running">
            <span class="rsi-status-card__running-text">
              {reasonLabel(op().reasonCode) || outcomeTitle(op().state)}
            </span>
            <RsiInfoIcon
              label={t("rsi.info.operation_ids")}
              heading={t("rsi.info.operation_ids")}
              entries={operationEntries(op())}
            />
          </div>
        )}
      </Show>
      <Show when={evaluationModelMissing()}>
        <p class="rsi-status-card__summary" data-ui="rsi-model-prerequisite">
          {t("rsi.status.model_required_hint")}
        </p>
      </Show>
      <Show when={readiness().primaryAction !== "none"}>
        <div class="rsi-status-card__actions">
          <Show when={readiness().primaryAction === "approve" && pointer().stagedCommit}>
            {(stagedSha) => (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="solid"
                  tone="accent"
                  disabled={!pointer().stagedOperationID}
                  aria-disabled={Boolean(busyAction()) || undefined}
                  aria-busy={busyAction() === "approve" || undefined}
                  data-ui="rsi-promote-staged"
                  onClick={() => {
                    if (!busyAction()) approveStaged(stagedSha())
                  }}
                >
                  {t("rsi.staged.approve_promote")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  tone="neutral"
                  data-ui="rsi-open-conversation"
                  onClick={openCurrentConversation}
                >
                  {t("rsi.chat.view_evolution")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  tone="neutral"
                  onClick={() => inspectGenerationDiff(stagedSha())}
                >
                  {t("rsi.generation.view_diff")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  tone="neutral"
                  disabled={!pointer().stagedOperationID}
                  aria-disabled={Boolean(busyAction()) || undefined}
                  aria-busy={busyAction() === "reject" || undefined}
                  onClick={() => {
                    const id = pointer().stagedOperationID
                    if (!busyAction() && id) void runAction("reject", () => cancelRsiOperation(id, identity()))
                  }}
                >
                  {t("rsi.event.reject")}
                </Button>
              </>
            )}
          </Show>
          <Show when={readiness().primaryAction === "open_conversation"}>
            <Button
              type="button"
              size="sm"
              variant="solid"
              tone="accent"
              data-ui="rsi-open-conversation"
              onClick={openCurrentConversation}
            >
              {t("rsi.chat.open")}
            </Button>
          </Show>
          <Show when={readiness().primaryAction === "open_conversation" && readiness().activeOperation}>
            {(op) => (
              <Button
                type="button"
                size="sm"
                variant="outline"
                tone="neutral"
                disabled={!["queued", "running"].includes(op().state)}
                aria-disabled={Boolean(busyAction()) || undefined}
                aria-busy={busyAction() === "cancel" || undefined}
                onClick={() => {
                  if (!busyAction()) void runAction("cancel", () => cancelRsiOperation(op().operationID, identity()))
                }}
              >
                {t("rsi.chat.stop_short")}
              </Button>
            )}
          </Show>
          <Show when={readiness().primaryAction === "evolve" || readiness().primaryAction === "check"}>
            <Show when={evaluationModelMissing()}>
              <Button
                type="button"
                size="sm"
                variant="solid"
                tone="accent"
                data-ui="rsi-model-settings-action"
                onClick={() => void openConfigDialog("providers")}
              >
                {t("rsi.chat.model_settings")}
              </Button>
            </Show>
            <Button
              type="button"
              size="sm"
              variant={!evaluationModelMissing() && readiness().primaryAction === "evolve" ? "solid" : "outline"}
              tone={!evaluationModelMissing() && readiness().primaryAction === "evolve" ? "accent" : "neutral"}
              disabled={evaluationModelMissing()}
              aria-disabled={Boolean(busyAction()) || evaluationModelMissing() || undefined}
              aria-busy={Boolean(busyAction()) || undefined}
              data-ui="rsi-confirm-evolve"
              onClick={() => {
                if (!busyAction() && !evaluationModelMissing()) void confirmEvolution()
              }}
            >
              {readiness().primaryAction === "evolve" ? t("rsi.action.optimize_now") : t("rsi.action.check_now")}
            </Button>
            <Show when={!readiness().autoEvolveEnabled && readiness().primaryAction === "check"}>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                tone="neutral"
                aria-disabled={Boolean(busyAction()) || undefined}
                aria-busy={Boolean(busyAction()) || undefined}
                data-ui="rsi-enable-auto"
                onClick={() => {
                  if (!busyAction()) void setLearning(true)
                }}
              >
                {t("rsi.action.enable_auto")}
              </Button>
            </Show>
          </Show>
        </div>
      </Show>
    </section>
  )
}
