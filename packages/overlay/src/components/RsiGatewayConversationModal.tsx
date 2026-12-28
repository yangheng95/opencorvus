import { Key } from "@solid-primitives/keyed"
import { Match, Show, Switch } from "solid-js"
import { rsiGatewayConversationOpen, rsiGatewayConversationTarget } from "../services/rsi-gateway-conversation"
import { createGatewayController } from "./gateway-controller"
import { t } from "../utils/i18n"
import { guardNativeFormEnter } from "../utils/keyboard"
import { reasonLabel } from "./settings/rsi-control"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SelectControl } from "./ui/SelectControl"
import { TextField } from "./ui/TextField"
import { statusTone, scopeLabel, historyTitle, historyDetail, ConversationMessage } from "./gateway-messages"

export function RsiGatewayConversationModal() {
  const {
    snapshot, conversations, historyError, empty, loadError, reconnecting, retry, busy, notice,
    note, setNote, diff, closeDiff, selectHistory, dismiss, viewDiff, act, selected, failed, settled, canCompare, money,
    bindBody, bindComposer, trackScroll,
  } = createGatewayController()

  return (
    <Dialog
      wide={true}
      draggable={true}
      backdropClose={true}
      open={rsiGatewayConversationOpen()}
      onClose={dismiss}
      returnFocusTarget={() => {
        const scoped = rsiGatewayConversationTarget()?.returnFocus?.()
        if (scoped?.isConnected) return scoped
        const statusCard = document.querySelector<HTMLElement>('[data-ui="rsi-status-card"]')
        const action = statusCard?.querySelector<HTMLElement>(
          '[data-ui="rsi-confirm-evolve"]:not(:disabled), [data-ui="rsi-open-conversation"]:not(:disabled), [data-ui="rsi-promote-staged"]:not(:disabled)',
        )
        if (action?.isConnected) return action
        return document.querySelector<HTMLElement>('[data-ui="rsi-refresh"]:not(:disabled)')
      }}
      class="rsi-gw-dialog"
      title={
        <span class="rsi-gw-row">
          <Icon name="git-fork" size="medium" />
          {t("rsi.chat.title")}
          <Show when={rsiGatewayConversationTarget()}>
            {(target) => <Badge size="sm">{scopeLabel(target().scope)}</Badge>}
          </Show>
          <Show when={snapshot()}>
            {(data) => (
              <Badge tone={statusTone[data().status]} size="sm">
                {t(`rsi.chat.status.${data().status}`)}
              </Badge>
            )}
          </Show>
        </span>
      }
      headerActions={
        <>
          <Show when={conversations().length > 1}>
            <SelectControl
              class="rsi-gw-history"
              options={conversations()}
              value={selected() ?? null}
              optionValue="correlationID"
              optionTextValue={historyTitle}
              renderValue={(item) => (item ? historyTitle(item) : t("rsi.chat.history"))}
              renderOptionLabel={historyTitle}
              renderOptionDescription={historyDetail}
              ariaLabel={t("rsi.chat.history")}
              disallowEmptySelection
              readOnly={busy()}
              ariaBusy={busy()}
              onChange={(item) => {
                if (item) void selectHistory(item.correlationID)
              }}
            />
          </Show>
          <Show when={snapshot()}>
            {(data) => (
              <RsiInfoIcon
                dataUi="rsi-gw-meta"
                label={t("rsi.chat.details")}
                placement="bottom-end"
                entries={[
                  { label: t("rsi.info.correlation_id"), value: data().correlationID, mono: true },
                  {
                    label: t("rsi.info.operation_id"),
                    value:
                      data().activeOperationID ?? data().stagedOperationID ?? data().latestOperation?.operationID ?? "",
                    mono: true,
                  },
                  { label: t("rsi.info.scope"), value: data().scopeKey, mono: true },
                  { label: t("rsi.info.commit"), value: data().commitSha ?? "", mono: true },
                  { label: t("rsi.info.cost"), value: money().format(data().costMicro / 1e6) },
                  { label: t("rsi.info.reason_code"), value: data().reasonCode, mono: true },
                ]}
              />
            )}
          </Show>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            tone="neutral"
            aria-label={t("common.close")}
            onClick={dismiss}
          >
            <Icon name="close" size="medium" />
          </Button>
        </>
      }
      footer={
        <Show when={snapshot() || notice()}>
          <div class="rsi-gw-footer" data-ui="rsi-gw-footer">
            <Show when={notice()}>
              {(feedback) => <Feedback tone={feedback().tone} details={feedback().diagnostic}>{reasonLabel(feedback().reason ?? "") ?? t(feedback().key)}</Feedback>}
            </Show>
            <Show when={reconnecting() && (!snapshot() || snapshot()?.status === "running")}>
              <Feedback tone="warning">{t("rsi.chat.reconnecting")}</Feedback>
            </Show>
            <Show when={snapshot()}>
              {(data) => (
                <>
                  <Show when={data().status === "running"}>
                    <div class="rsi-gw-row">
                      <span class="rsi-status-dot" data-state="running" aria-hidden="true" />
                      <span class="rsi-gw-phase">
                        {reasonLabel(data().reasonCode) ?? t("rsi.status.running_title")}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        data-ui="rsi-gw-cancel"
                        disabled={!data().activeOperationID || data().latestOperation?.state === "cancelling"}
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}
                        onClick={() => {
                          if (!busy()) void act("cancel")
                        }}
                      >
                        {t("rsi.chat.stop")}
                      </Button>
                    </div>
                  </Show>
                  <Show when={canCompare()}>
                    <div class="rsi-gw-row rsi-gw-actions">
                      <Show when={data().status === "staged" && data().stagedOperation}>
                        <Button
                          type="button"
                          size="sm"
                          variant="solid"
                          tone="accent"
                          data-ui="rsi-gw-approve"
                          aria-disabled={busy() || undefined}
                          aria-busy={busy() || undefined}
                          onClick={() => {
                            if (!busy()) void act("approve")
                          }}
                        >
                          {t("rsi.staged.approve_promote")}
                        </Button>
                      </Show>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        data-ui="rsi-gw-diff"
                        aria-expanded={!!diff()}
                        aria-busy={diff()?.loading || undefined}
                        onClick={() => (diff() ? closeDiff() : void viewDiff())}
                      >
                        {t(diff() ? "rsi.bubble.hide_changes" : "rsi.generation.view_diff")}
                      </Button>
                      <Show when={data().status === "staged" && data().stagedOperation}>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          tone="neutral"
                          data-ui="rsi-gw-reject"
                          aria-disabled={busy() || undefined}
                          aria-busy={busy() || undefined}
                          onClick={() => {
                            if (!busy()) void act("reject")
                          }}
                        >
                          {t("rsi.event.reject")}
                        </Button>
                      </Show>
                      <Show when={data().status === "activated" && data().rollbackTarget}>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          tone="neutral"
                          data-ui="rsi-gw-rollback"
                          aria-disabled={busy() || undefined}
                          aria-busy={busy() || undefined}
                          onClick={() => {
                            if (!busy()) void act("rollback")
                          }}
                        >
                          {t("rsi.bubble.rollback_prev")}
                        </Button>
                      </Show>
                    </div>
                  </Show>
                  <Show when={settled()}>
                    <form
                      class="rsi-gw-row rsi-gw-composer"
                      onSubmit={(event) => {
                        event.preventDefault()
                        if (!busy()) void act("start")
                      }}
                    >
                      <TextField.Root size="sm">
                        <TextField.Input
                          ref={bindComposer}
                          aria-label={t("rsi.chat.guidance")}
                          placeholder={t("rsi.chat.guidance")}
                          autocomplete="off"
                          maxLength={1000}
                          value={note()}
                          readOnly={busy()}
                          aria-busy={busy() || undefined}
                          onInput={(event) => {
                            if (!busy()) setNote(event.currentTarget.value)
                          }}
                          onKeyDown={(event) => {
                            guardNativeFormEnter(event)
                          }}
                        />
                      </TextField.Root>
                      <Button
                        type="submit"
                        size="sm"
                        variant="solid"
                        tone="accent"
                        data-ui="rsi-gw-followup"
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}
                      >
                        <Icon name="send" size="compact" />
                        {t("rsi.chat.followup")}
                      </Button>
                    </form>
                  </Show>
                </>
              )}
            </Show>
          </div>
        </Show>
      }
    >
      <div
        class="rsi-gw-body"
        data-ui="rsi-gw-messages"
        role="region"
        aria-label={t("rsi.chat.label")}
        tabIndex={0}
        ref={bindBody}
        onScroll={(event) => trackScroll(event.currentTarget)}
      >
        <Show when={failed() || historyError()}>
          <Feedback
            tone="error"
            actions={
              <Button type="button" size="sm" variant="outline" tone="neutral" onClick={retry}>
                {t("common.retry")}
              </Button>
            }
          >
            {t(loadError() ? "rsi.chat.load_error" : "rsi.chat.history_error")}
          </Feedback>
        </Show>
        <Switch>
          <Match when={snapshot()}>
            {(data) => (
              <Key each={data().messages} by="id" fallback={<Feedback>{t("rsi.chat.no_messages")}</Feedback>}>
                {(message) => <ConversationMessage message={message()} scope={data().scope} />}
              </Key>
            )}
          </Match>
          <Match when={empty() && !failed()}>
            <div class="rsi-gw-empty">
              <Feedback>{t("rsi.chat.empty")}</Feedback>
              <Button
                type="button"
                size="sm"
                variant="solid"
                tone="accent"
                aria-disabled={busy() || undefined}
                aria-busy={busy() || undefined}
                onClick={() => {
                  if (!busy()) void act("start")
                }}
              >
                {t("rsi.chat.request.start")}
              </Button>
            </div>
          </Match>
          <Match when={!failed()}>
            <Feedback>{t("rsi.loading")}</Feedback>
          </Match>
        </Switch>
        <Show when={diff()}>
          {(result) => (
            <section class="rsi-gw-card rsi-gw-diff">
              <div class="rsi-gw-row">
                <strong>{t("rsi.generation.view_diff")}</strong>
                <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={closeDiff}>
                  {t("common.close")}
                </Button>
              </div>
              <Switch>
                <Match when={result().loading}>
                  <Feedback>{t("rsi.generation.diff_loading")}</Feedback>
                </Match>
                <Match when={result().error}>
                  <Feedback tone="error">{t("rsi.chat.diff_error")}</Feedback>
                </Match>
                <Match when={result().content}>
                  <pre>{result().content}</pre>
                </Match>
                <Match when={!result().content}>
                  <Feedback>{t("rsi.generation.diff_empty")}</Feedback>
                </Match>
              </Switch>
            </section>
          )}
        </Show>
      </div>
    </Dialog>
  )
}
