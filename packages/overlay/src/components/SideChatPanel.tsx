import { For, Show } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { boardStore } from "../store/board"
import { setConversationDisclosureExpanded } from "../store/conversation-ui"
import { fileEditorReserved } from "../services/file-workbench"
import { type SideChatSession } from "../services/side-chat"
import {
  composerDraftText, composerQuotation, setComposerDraft, setComposerQuotation,
} from "../services/composer-draft"
import { isFormSubmitShortcut } from "../utils/keyboard"
import { formatErrorDetails } from "../services/diagnostics"
import { pauseAutoScrollForReading } from "../utils/dom-utils"
import { feedbackText, localeTag, t } from "../utils/i18n"
import { QuotationSelection } from "./QuotationSelection"
import { QuotationChip } from "./QuotationChip"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Feedback } from "./ui/Feedback"
import { Disclosure } from "./ui/Disclosure"
import { SelectControl } from "./ui/SelectControl"
import { InteractionCard } from "./InteractionCard"
import { ContinuousGoalControl } from "./ContinuousGoalControl"
import { DropdownMenu } from "./ui/DropdownMenu"
import { createSideChatSession, SideMessage } from "./SideChatPanel.session"

export type { SideChatRequest } from "./SideChatPanel.session"

export function SideChatPanel(props: Parameters<typeof createSideChatSession>[0]) {
  const sessionState = createSideChatSession(props)
  const {
    sessions, selected, setSelected, goalOpenRequest, setGoalOpenRequest, connected, creating, sessionListState,
    listRefreshError, sending, interactions, stopping, error, setError, errorCancelled, tracking, historyKey,
    historyExpanded, session, key, goalCommand, inherited, displayedMessages, history, messages, messageIDs,
    messageByID, sessionLabel, running, submittedDraftAccepted, preparing, sourceRequired, rememberReadingPosition,
    requestListRefresh, loadSessions, create, quote, scrollToLatest, send, stop,
  } = sessionState

  return (
    <section class="side-chat-panel" aria-label={t("side_chat.title")}>
      <div class="side-chat-panel__header">
        <SelectControl<SideChatSession>
          options={sessions()}
          value={session()}
          onChange={(item) => {
            if (!fileEditorReserved() && !creating() && item) setSelected(item.id)
          }}
          disabled={fileEditorReserved()}
          readOnly={creating()}
          ariaBusy={creating()}
          optionValue="id"
          optionTextValue={sessionLabel}
          ariaLabel={t("side_chat.choose")}
          triggerRef={(element) => { sessionState.listTrigger = element }}
          renderValue={(item) => (
            <span class="side-chat-panel__selection">
              <Icon name="side-chat" />
              {item ? sessionLabel(item) : t("side_chat.title")}
            </span>
          )}
          renderOptionLabel={sessionLabel}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          tone="neutral"
          data-ui="side-chat-new"
          disabled={fileEditorReserved() || !props.source || sessionListState() === "error"}
          aria-disabled={(creating() || sessionListState() === "loading") || undefined}
          aria-busy={(creating() || sessionListState() === "loading") || undefined}
          onClick={() => void create()}
          title={t("side_chat.new")}
          aria-label={t("side_chat.new")}
        >
          <Icon name={creating() ? "loading" : "plus"} />
        </Button>
      </div>
      <p class="side-chat-panel__hint">{t("side_chat.description")}</p>
      <Show when={listRefreshError()}>{(issue) => (
        <Feedback tone="error" details={formatErrorDetails(issue())} actions={
          <Button ref={(element) => { sessionState.listRetry = element }} type="button" variant="outline" size="sm" tone="neutral" onClick={requestListRefresh}>
            {t("side_chat.retry")}
          </Button>
        }>
          {t("side_chat.list_refresh_failed")}
        </Feedback>
      )}</Show>
      <Show when={selected() && props.source}>
        <ContinuousGoalControl
          compact
          openRequest={goalOpenRequest()}
          ownerLabel={session() && sessionLabel(session()!)}
          composerDraftKey={key()}
          selectionEpoch={boardStore.selectEpoch}
          owner={{ kind: "chat", id: selected(), directory: props.source!.directory }}
        />
      </Show>
      <Show when={error()}>
        <Feedback
          tone={errorCancelled() ? "neutral" : "error"}
          details={error() === sourceRequired ? feedbackText(sourceRequired) : formatErrorDetails(error())}
          actions={
            <>
              <Show when={(sessionListState() === "error" || props.request) && !preparing()}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  disabled={fileEditorReserved()}
                  aria-disabled={sessionListState() === "loading" || undefined}
                  aria-busy={sessionListState() === "loading" || undefined}
                  onClick={() => {
                    if (fileEditorReserved() || sessionListState() === "loading") return
                    if (sessionListState() === "error") void loadSessions()
                    else void create(props.request)
                  }}
                >
                  {t("side_chat.retry")}
                </Button>
              </Show>
              <Show when={sessionListState() !== "error"}>
                <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => setError("")}>
                  {t("common.dismiss")}
                </Button>
              </Show>
            </>
          }
        >
          {t(errorCancelled() ? "side_chat.stopped" : "side_chat.failed")}
        </Feedback>
      </Show>
      <div class="side-chat-panel__scroll" ref={sessionState.scroll} onScroll={rememberReadingPosition}>
        <QuotationSelection onQuote={quote}>
          <Show when={history().length}>
            <Disclosure.Root
              class="side-chat-history"
              open={historyExpanded()}
              onOpenChange={(open) => setConversationDisclosureExpanded(historyKey(), open)}
            >
              <Disclosure.Trigger
                onClick={(event) => {
                  if (!historyExpanded()) pauseAutoScrollForReading(event.currentTarget)
                }}
              >
                {t("side_chat.history", { count: history().length.toLocaleString(localeTag()) })}
              </Disclosure.Trigger>
              <Disclosure.Content>
                <Key each={history()} by="messageID">{(message) => <SideMessage message={message()} />}</Key>
              </Disclosure.Content>
            </Disclosure.Root>
          </Show>
          <For each={messageIDs()}>
            {(id) => {
              const message = () => messageByID().get(id)!
              return (
                <div class="side-chat-turn">
                  <SideMessage message={message()} />
                  <Show
                    when={
                      message().info.role === "assistant" &&
                      message().parts.some((part) => part.type === "text" && part.text)
                    }
                  >
                    <Button
                      type="button"
                      class="side-chat-turn__quote"
                      variant="outline"
                      size="mini"
                      tone="neutral"
                      disabled={fileEditorReserved()}
                      onClick={() =>
                        !fileEditorReserved() &&
                        props.onQuoteInMain({
                          sessionID: message().sessionID,
                          messageID: id,
                          text: message()
                            .parts.filter((part) => part.type === "text")
                            .map((part) => part.text)
                            .join("\n\n"),
                        })
                      }
                    >
                      <Icon name="quotation" size="compact" />
                      {t("side_chat.quote_main")}
                    </Button>
                  </Show>
                </div>
              )
            }}
          </For>
          <For each={interactions()}>
            {(interaction) => <InteractionCard interaction={interaction} afterReply={() => sessionState.follow?.contentChanged()} />}
          </For>
        </QuotationSelection>
        <Show when={!messages().length}>
          <div class="side-chat-panel__empty">
            <span class="side-chat-panel__empty-icon">
              <Icon name={preparing() ? "loading" : "side-chat"} size="medium" />
            </span>
            <strong>{preparing() ? t("side_chat.creating") : t(session() && inherited().size === 0 ? "side_chat.no_reference_history" : "side_chat.empty")}</strong>
            <span>{t(!preparing() && session() && inherited().size === 0 ? "side_chat.no_reference_history_hint" : "side_chat.empty_hint")}</span>
            <Show when={selected() && !creating()}>
              <div class="side-chat-suggestions">
                <For each={["side_chat.suggest_explain", "side_chat.suggest_tradeoffs", "side_chat.suggest_verify"]}>
                  {(label) => (
                    <Button
                      type="button"
                      class="side-chat-suggestion"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      disabled={fileEditorReserved()}
                      onClick={() => {
                        if (fileEditorReserved()) return
                        setComposerDraft(key(), t(label))
                        if (sessionState.textarea?.isConnected) sessionState.textarea.focus()
                      }}
                    >
                      {t(label)}
                      <Icon name="arrow-up-right" size="compact" />
                    </Button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
      <Show when={selected()}>
        <form
          class="side-chat-composer"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <Show when={!tracking() && displayedMessages().length}>
            <Button
              type="button"
              variant="outline"
              size="icon"
              tone="neutral"
              class="side-chat-scroll-bottom"
              title={t("chat.scroll_bottom")}
              aria-label={t("chat.scroll_bottom")}
              disabled={fileEditorReserved()}
              onClick={scrollToLatest}
            >
              <Icon name="chevron-down" size="medium" />
            </Button>
          </Show>
          <Show when={!submittedDraftAccepted()}>
            <Show when={composerQuotation(key())}>
              {(value) => (
                <QuotationChip
                  quotation={value()}
                  onRemove={() => {
                    if (fileEditorReserved() || creating()) return
                    setComposerQuotation(key(), undefined)
                    if (sessionState.textarea?.isConnected && !sessionState.textarea.disabled && sessionState.textarea.getClientRects().length &&
                      !sessionState.textarea.closest('[inert], [hidden], [aria-hidden="true"]')) sessionState.textarea.focus({ preventScroll: true })
                  }}
                />
              )}
            </Show>
            <AutoGrowTextarea
              ref={(element) => (sessionState.textarea = element)}
              value={composerDraftText(key())}
              surface="composer"
              disabled={fileEditorReserved()}
              readOnly={creating() || sending()}
              aria-busy={sending() || undefined}
              aria-label={t("side_chat.placeholder")}
              placeholder={t("side_chat.placeholder")}
              onInput={(event) => {
                if (!fileEditorReserved() && !creating() && !sending()) setComposerDraft(key(), event.currentTarget.value)
              }}
              onKeyDown={(event) => {
                if (isFormSubmitShortcut(event, false)) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
          </Show>
          <div class="side-chat-composer__actions">
            <DropdownMenu.Root placement="top-start" gutter={6} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                disabled={fileEditorReserved() || !connected()}
                aria-disabled={creating() || undefined}
                aria-label={t("chat.composer_more")}
                title={t("chat.composer_more")}
              >
                <Icon name="plus" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="composer-attachment-menu">
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="composer-attachment-menu-item composer-attachment-menu-item--command"
                    onSelect={() => setGoalOpenRequest((value) => value + 1)}
                  >
                    <Icon name="goals" size="medium" />
                    <span>{t("continuous_goal.title")}</span>
                    <span class="composer-attachment-menu-command">/goal</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <span role="status" class="side-chat-status" data-connected={!creating() && connected()} data-running={running()}>
              <span class="side-chat-status__dot" />
              {creating() ? t("side_chat.creating") : !connected() ? t("side_chat.connecting") : running() ? t("side_chat.running") : t("side_chat.private")}
            </span>
            <Show
              when={running()}
              fallback={
                <Button
                  type="submit"
                  variant="solid"
                  tone="accent"
                  size="icon"
                  class="side-chat-composer__send"
                  data-ui="side-chat-send"
                  disabled={fileEditorReserved() || !connected() || !composerDraftText(key()).trim()}
                  aria-disabled={(creating() || sending()) || undefined}
                  aria-busy={creating() || sending() || undefined}
                  aria-label={t(goalCommand() ? "continuous_goal.open" : "side_chat.send")}
                  title={goalCommand() ? t("continuous_goal.open") : undefined}
                >
                  <Icon name="arrow-up" />
                </Button>
              }
            >
              <Button
                type="button"
                variant="outline"
                tone="neutral"
                size="icon"
                aria-disabled={stopping() || undefined}
                aria-busy={stopping() || undefined}
                aria-label={t("side_chat.stop")}
                onClick={() => void stop()}
              >
                <Icon name="stop" />
              </Button>
            </Show>
          </div>
        </form>
      </Show>
    </section>
  )
}
