import { Key } from "@solid-primitives/keyed"
import { Show } from "solid-js"
import { cancelRsiOperation } from "../../../services/rsi-genome"
import { operationDetail, outcomeTitle, reasonLabel } from "../rsi-control"
import { RsiInfoIcon } from "../RsiInfoIcon"
import RsiOperationDetails from "../RsiOperationDetails"
import { localeTag, t } from "../../../utils/i18n"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { type GenomeModel } from "./controller"
import { operationBadgeTone } from "./presentation"

export function OperationHistory(input: { model: GenomeModel }) {
  const { busyAction, runAction, identity, operationsOpen, setOperationsOpen, data, operationEntries } = input.model
  return (
    <Show when={data().plans.length > 0 || data().operations.length > 0}>
      <Disclosure.Root
        variant="surface"
        size="sm"
        class="rsi-sub-disclosure"
        id="rsi-section-operations"
        open={operationsOpen()}
        onOpenChange={setOperationsOpen}
      >
        <Disclosure.Trigger indicatorPosition="end">
          <span>{t("rsi.history.advanced_runs")}</span>
        </Disclosure.Trigger>
        <Disclosure.Content class="rsi-sub-disclosure__body">
          <Show when={data().plans.length > 0}>
            <div class="rsi-genome-card-list" data-ui="rsi-plans-list">
              <Key each={data().plans} by="id">
                {(plan) => (
                  <article class="rsi-clean-item">
                    <div class="rsi-genome-item-head">
                      <div class="rsi-genome-item-title">
                        <strong>{t("rsi.plan.label")}</strong>
                        <Badge tone={plan().state === "passed" ? "ok" : "neutral"} size="sm">
                          {t(`rsi.plan.${plan().state}`)}
                        </Badge>
                      </div>
                      <RsiInfoIcon
                        label={t("rsi.info.plan_details")}
                        heading={t("rsi.plan.label")}
                        entries={[
                          { label: t("rsi.info.plan_id"), value: plan().id, mono: true },
                          {
                            label: t("rsi.info.pairs"),
                            value: t("rsi.plan.pairs", {
                              base: plan().base.toLocaleString(localeTag()),
                              candidate: plan().candidate.toLocaleString(localeTag()),
                              total: plan().total.toLocaleString(localeTag()),
                            }),
                          },
                          ...(plan().verifiers.length > 0
                            ? [
                                {
                                  label: t("rsi.info.verifiers"),
                                  value: plan()
                                    .verifiers.map((kind) => t(`rsi.verifier.${kind}`))
                                    .join(" · "),
                                },
                              ]
                            : []),
                        ]}
                      />
                    </div>
                    <Show when={plan().reason && plan().reason !== plan().state}>
                      <p class="rsi-genome-item-summary">{reasonLabel(plan().reason!) ?? t("rsi.reason.details")}</p>
                    </Show>
                    <RsiOperationDetails id={plan().operationID} planID={plan().id} revision={plan()} />
                  </article>
                )}
              </Key>
            </div>
          </Show>

          <Show when={data().operations.length > 0}>
            <div class="rsi-genome-card-list" data-ui="rsi-operations-list">
              <Key each={data().operations} by="operationID">
                {(operation) => (
                  <article class="rsi-clean-item">
                    <div class="rsi-genome-item-head">
                      <div class="rsi-genome-item-title">
                        <Badge tone={operationBadgeTone(operation().state)} size="sm">
                          {outcomeTitle(operation().state)}
                        </Badge>
                        <span class="rsi-operation-row__detail">
                          {operationDetail(operation()) || outcomeTitle(operation().state)}
                        </span>
                      </div>
                      <div class="rsi-clean-item__meta">
                        <RsiInfoIcon
                          label={t("rsi.info.operation_ids")}
                          heading={outcomeTitle(operation().state)}
                          entries={operationEntries(operation())}
                        />
                        <Show when={operation().state === "running" || operation().state === "queued"}>
                          <Button
                            tone="neutral"
                            size="sm"
                            variant="outline"
                            aria-disabled={Boolean(busyAction()) || undefined}
                            aria-busy={busyAction() === "cancel" || undefined}
                            onClick={() => {
                              if (!busyAction()) {
                                void runAction("cancel", () => cancelRsiOperation(operation().operationID, identity()))
                              }
                            }}
                          >
                            {t("rsi.operation.cancel")}
                          </Button>
                        </Show>
                      </div>
                    </div>
                    <RsiOperationDetails id={operation().operationID} revision={operation()} />
                  </article>
                )}
              </Key>
            </div>
          </Show>
        </Disclosure.Content>
      </Disclosure.Root>
    </Show>
  )
}
