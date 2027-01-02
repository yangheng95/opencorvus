import { For, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { appStore } from "../../store/app"
import { draftStorageUpgrade } from "../../services/composer-draft"
import { boardStore } from "../../store/board"
import { workLedgerDisambiguatedItemTitle } from "../../services/work-ledger"
import { t } from "../../utils/i18n"
import { taskActivityStatusOrIdleLabel } from "../../utils/status-labels"
import { Icon } from "../ui/Icon"
import { DropdownMenu } from "../ui/DropdownMenu"
import { Button } from "../ui/Button"
import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { StatusIndicator } from "../ui/StatusIndicator"
import { ConversationArtifactSummary } from "../ConversationArtifactSummary"
import { type ConversationProps, type ConversationController, clipText } from "./model"
import { VirtualizedConversationCards } from "./virtualized-cards"

export function ConversationView(props: ConversationProps & { controller: ConversationController }) {
  const suggestionsDisabled = () => !appStore.connected || !!draftStorageUpgrade()
  const {
    el, hasItems, tracking, hasOverflowBelow, measuredContentChanged, artifactContentChanged, historyAnchorPinID,
    beginCardNavigation, scrollButtonMount, scrollToBottom, scrollToBottomFromButton, missionContextItem, taskContextID, selectedTaskTitle,
    selectedTaskStatus, selectedTaskPresentationStatus, selectedTaskDirectoryText, selectedTaskLoadError,
    retryTaskLoad, homeContentActive, homeProjectDirectory, homeProjectLabel, homePromptMount, homeAfterMount,
    setSuggestionsBar, setSuggestionsPointerInside, flushDeferredSuggestions, suggestionLoadFailure,
    homeSuggestionFailure, welcomeSuggestionsPayload, homeSuggestions, refreshingSuggestions,
    handleManualRefreshSuggestions, fillHomeSuggestionPrompt,
  } = props.controller
  const emptyText = () => t("chat.empty")
  const scrollBottomLabel = () => t("chat.scroll_bottom")

  return (
    <>
      <Show when={taskContextID() && selectedTaskLoadError()} keyed>
        {(failure) => {
          const summary = failure.summary || formatErrorSummary(failure.details)
          const showDiagnostics = Boolean(failure.details && failure.details.trim() !== summary.trim())
          return (
            <div class="chat-empty chat-empty--task chat-empty--task-error" role="alert">
              <div class="chat-empty-marker" aria-hidden="true">
                <Icon name="status-failed" class="chat-empty-icon" size="display" />
              </div>
              <div class="chat-empty-copy">
                <span class="chat-empty-kicker">{t("chat.task_load_failed")}</span>
                <strong class="chat-empty-title">{clipText(failure.title || selectedTaskTitle() || failure.taskID)}</strong>
                <Show when={summary}>
                  <p class="chat-empty-error-details">{clipText(summary, 200)}</p>
                </Show>
                <div class="chat-empty-actions">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="danger"
                    aria-disabled={boardStore.taskSwitching || undefined}
                    aria-busy={boardStore.taskSwitching || undefined}
                    onClick={() => {
                      if (!boardStore.taskSwitching) retryTaskLoad()
                    }}
                  >
                    {boardStore.taskSwitching ? t("common.retrying") : t("common.retry")}
                  </Button>
                </div>
                <Show when={showDiagnostics}>
                  <Disclosure.Root class="oc-feedback__details chat-empty-error-diagnostics">
                    <Disclosure.Trigger indicatorPosition="end">{t("common.details")}</Disclosure.Trigger>
                    <Disclosure.Content class="oc-feedback__diagnostic chat-empty-error-diagnostic">
                      {failure.details}
                    </Disclosure.Content>
                  </Disclosure.Root>
                </Show>
              </div>
            </div>
          )
        }}
      </Show>
      <Show when={!hasItems() && taskContextID() && !selectedTaskLoadError()}>
        <div class="chat-empty chat-empty--task" data-status={selectedTaskPresentationStatus()}>
          <div class="chat-empty-marker" aria-hidden="true">
            <Icon name="file-document" class="chat-empty-icon" size="display" />
          </div>
          <div class="chat-empty-copy">
            <span class="chat-empty-kicker">{emptyText()}</span>
            <strong class="chat-empty-title">{selectedTaskTitle()}</strong>
            <div class="chat-empty-meta">
              <span class="chat-empty-status">
                <StatusIndicator
                  status={selectedTaskPresentationStatus()}
                  label={taskActivityStatusOrIdleLabel(selectedTaskStatus())}
                  aria-hidden="true"
                />
                <span>{taskActivityStatusOrIdleLabel(selectedTaskStatus())}</span>
              </span>
              <Show when={selectedTaskDirectoryText()}>
                <span class="chat-empty-path">{selectedTaskDirectoryText()}</span>
              </Show>
            </div>
          </div>
        </div>
      </Show>
      <Show when={homeContentActive() ? homePromptMount() : null} keyed>
        {(mount) => (
          <Portal mount={mount}>
            <div class="chat-home-prompt">
              <h1 class="chat-home-prompt__title">
                {homeProjectDirectory()
                  ? t("chat.home_prompt", { project: homeProjectLabel() })
                  : t("chat.home_prompt_global")}
              </h1>
              <p class="chat-home-prompt__subtitle">
                {t("chat.home_subtitle")}
              </p>
            </div>
          </Portal>
        )}
      </Show>
      <Show when={homeContentActive() ? homeAfterMount() : null} keyed>
        {(mount) => (
          <Portal mount={mount}>
            <div class="chat-home-after" aria-label={t("chat.home_suggestions_label")}>
              <Show when={suggestionLoadFailure()}>
                {failure => <Feedback tone="warning" details={formatErrorDetails(failure().error)}>
                  {t("chat.home_suggestion.load_failed")}
                </Feedback>}
              </Show>
              <Show when={homeSuggestionFailure()}>
                {(failure) => (
                  <Feedback tone="error" details={formatErrorDetails(failure().error)}>
                    {t("chat.home_suggestion.confirm_failed")}
                  </Feedback>
                )}
              </Show>
              <Show when={props.launcherIntent.conversationTarget === "mission"}>
                <div class="chat-home-notice">
                  <Icon name="info-circle" size="large" />
                  <div class="chat-home-notice-copy">
                    <strong>{t("mission.launcher.home_notice_title")}</strong>
                    <span>
                      {homeProjectDirectory()
                        ? t("mission.launcher.home_notice_body", { project: homeProjectLabel() })
                        : t("mission.launcher.home_notice_body_global")}
                    </span>
                  </div>
                </div>
              </Show>
              <div
                ref={setSuggestionsBar}
                class="chat-home-suggestions"
                data-suggestion-source={welcomeSuggestionsPayload()?.source ?? "starter"}
                onPointerEnter={() => setSuggestionsPointerInside(true)}
                onPointerLeave={() => {
                  setSuggestionsPointerInside(false)
                  flushDeferredSuggestions()
                }}
                onFocusOut={(event) => {
                  const nextTarget = event.relatedTarget
                  if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return
                  flushDeferredSuggestions()
                }}
              >
                <For each={homeSuggestions().slice(0, 4)}>
                  {(item) => (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      class="chat-home-suggestion"
                      data-suggestion-example={item.id}
                      data-suggestion-category={item.category}
                      disabled={suggestionsDisabled()}
                      onClick={() => void fillHomeSuggestionPrompt(item)}
                    >
                      <span class="chat-home-suggestion-icon">
                        <Icon name={item.icon} size="medium" />
                      </span>
                      <Show when={item.category === "continue"}>
                        <span class="chat-home-suggestion-badge">{t("chat.home_suggestion.badge_continue")}</span>
                      </Show>
                      <span>{item.label}</span>
                    </Button>
                  )}
                </For>
                <Show when={homeSuggestions().length > 4}>
                  <DropdownMenu.Root placement="bottom-end" fitViewport>
                    <DropdownMenu.Trigger
                      as={Button}
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      class="chat-home-suggestion"
                      disabled={suggestionsDisabled()}
                    >
                      <span class="chat-home-suggestion-icon">
                        <Icon name="more-horizontal" size="medium" />
                      </span>
                      <span>{t("common.more")}</span>
                      <Icon name="chevron-down" size="compact" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content>
                        <For each={homeSuggestions().slice(4)}>
                          {(item) => (
                            <DropdownMenu.Item
                              as="button"
                              type="button"
                              disabled={suggestionsDisabled()}
                              onSelect={() => void fillHomeSuggestionPrompt(item)}
                            >
                              <Icon name={item.icon} size="standard" />
                              <Show when={item.category === "continue"}>
                                <span class="chat-home-suggestion-badge">{t("chat.home_suggestion.badge_continue")}</span>
                              </Show>
                              {item.label}
                            </DropdownMenu.Item>
                          )}
                        </For>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </Show>
                <Show when={welcomeSuggestionsPayload()?.hasPersonalizationSignal}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tone="neutral"
                    class="chat-home-suggestion-refresh"
                    data-ui="home-suggestions-refresh"
                    title={t(
                      refreshingSuggestions() ? "chat.home_suggestion.refreshing" : "chat.home_suggestion.refresh",
                    )}
                    aria-label={t(
                      refreshingSuggestions() ? "chat.home_suggestion.refreshing" : "chat.home_suggestion.refresh",
                    )}
                    aria-disabled={refreshingSuggestions() || undefined}
                    aria-busy={refreshingSuggestions() || undefined}
                    onClick={() => {
                      if (!refreshingSuggestions()) void handleManualRefreshSuggestions()
                    }}
                  >
                    <Icon name={refreshingSuggestions() ? "loading" : "refresh"} size="standard" />
                  </Button>
                </Show>
              </div>
            </div>
          </Portal>
        )}
      </Show>
      <VirtualizedConversationCards
        container={el}
        pinnedCardID={historyAnchorPinID}
        activeSubagentSessionID={props.activeSubagentSessionID}
        onMeasuredContentChanged={measuredContentChanged}
        onCardScrollRequest={beginCardNavigation}
        onOpenSubagentConversation={props.onOpenSubagentConversation}
      />
      <ConversationArtifactSummary onContentChanged={artifactContentChanged} />
      <Show when={missionContextItem()}>
        {(mission) => (
          <section class="chat-empty mission-empty-context" aria-label={t("mission.conversation.context")}>
            <div class="chat-empty-marker" aria-hidden="true">
              <Icon name="mission" size="large" />
            </div>
            <div class="mission-empty-context__body">
              <span class="chat-empty-kicker">
                {mission().pendingPromptText ? t("mission_board.create.manual_draft") : t("chat.empty")}
              </span>
              <h2 class="chat-empty-title">
                {mission().title ? workLedgerDisambiguatedItemTitle(mission()) : t("mission.title")}
              </h2>
              <Show when={mission().pendingPromptText} keyed>
                {(request) => (
                  <div
                    class="mission-empty-context__request"
                    role="region"
                    aria-label={t("mission.conversation.saved_request")}
                    tabIndex={0}
                  >
                    {request}
                  </div>
                )}
              </Show>
              <Show when={!props.selectionReadFailed}>
                <p class="mission-empty-context__hint">
                  {mission().archived !== undefined
                    ? t("mission.conversation.archived_hint")
                    : mission().pendingPromptText
                      ? t("mission.conversation.draft_hint")
                      : t("mission.conversation.empty_hint")}
                </p>
                <Show when={mission().archived === undefined}>
                  <div class="chat-empty-actions">
                    <Button type="button" variant="outline" size="sm" tone="neutral" onClick={props.onOpenMissionBoard}>
                      <Icon name="mission" size="compact" />
                      {t("mission_board.title")}
                    </Button>
                  </div>
                </Show>
              </Show>
            </div>
          </section>
        )}
      </Show>
      <Show when={scrollButtonMount()} keyed>
        {(mount) => (
          <Portal mount={mount}>
            <Show when={hasItems() && !tracking() && hasOverflowBelow()}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="conversation-scroll-bottom"
                data-ui="conversation-scroll-bottom"
                title={scrollBottomLabel()}
                aria-label={scrollBottomLabel()}
                onClick={scrollToBottomFromButton}
              >
                <Icon name="chevron-down" size="medium" />
              </Button>
            </Show>
          </Portal>
        )}
      </Show>
    </>
  )
}
