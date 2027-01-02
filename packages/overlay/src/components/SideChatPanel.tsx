import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { boardStore } from "../store/board"
import { setConversationDisclosureExpanded } from "../store/conversation-ui"
import { fileEditorReserved } from "../services/file-workbench"
import { type SideChatSession } from "../services/side-chat"
import {
  applyComposerSlashOption, buildComposerSlashOptions, ComposerCommandError, composerSlashQueryKey,
  filterComposerSlashOptions, findComposerSlashQuery, formatComposerCommandError, slashOptionRunsOnEnter,
  type ComposerSlashOption,
} from "../services/composer-command"
import { isComposerImeKeyboardEvent } from "../services/composer-keyboard"
import {
  composerDraftText, composerQuotation, draftStorageUpgrade, setComposerDraft, setComposerQuotation,
} from "../services/composer-draft"
import { DraftStorageNotice } from "./DraftStorageNotice"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { closeSideChatSurface } from "../app/dock"
import { formatErrorDetails } from "../services/diagnostics"
import { reasoningEffortHint, reasoningEffortLabel } from "../services/reasoning-effort"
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
import { handleComposerSlashKeyDown } from "./ChatComposer.contract"
import { ComposerCommandMenu } from "./ComposerCommandMenu"
import { DropdownMenu } from "./ui/DropdownMenu"
import { createSideChatSession, SideMessage } from "./SideChatPanel.session"

export type { SideChatRequest } from "./SideChatPanel.session"

export function SideChatPanel(props: Parameters<typeof createSideChatSession>[0]) {
  const sessionState = createSideChatSession(props)
  const {
    sessions, selected, setSelected, goalOpenRequest, setGoalOpenRequest, connected, creating, deleting, variantState,
    configFailure, configRetrying, retryConfig, canSubmit, variantBusy, selectVariant, remove, sessionListState,
    listRefreshError, sending, stopping, error, setError, errorCancelled, transcript, historyKey,
    historyExpanded, session, key, goalCommand,
    sessionLabel, running, submittedDraftAccepted, preparing, sourceRequired,
    requestListRefresh, loadSessions, create, quote, scrollToLatest, send, stop,
  } = sessionState
  const {
    interactions, tracking, hasOverflowBelow, inherited, displayedMessages, history, messages, messageIDs,
    messageByID, rememberReadingPosition, measureOverflowBelow,
  } = transcript

  const [focused, setFocused] = createSignal(false)
  const [caret, setCaret] = createSignal(0)
  const [dismissedSlashQueryKey, setDismissedSlashQueryKey] = createSignal("")
  const [highlightedKey, setHighlightedKey] = createSignal("")
  const updateCaret = () => setCaret(sessionState.textarea?.selectionStart ?? 0)
  function resetSlashInteraction() {
    setDismissedSlashQueryKey("")
    setHighlightedKey("")
  }
  createEffect(on(key, () => {
    resetSlashInteraction()
    setFocused(document.activeElement === sessionState.textarea)
    updateCaret()
  }))
  const activeSlashQuery = createMemo(() => {
    if (!focused() || !selected() || !props.source || !connected() || fileEditorReserved() || draftStorageUpgrade() ||
      creating() || deleting() || sending() || running() || submittedDraftAccepted()) return null
    const query = findComposerSlashQuery(composerDraftText(key()), caret())
    return query && composerSlashQueryKey(query) !== dismissedSlashQueryKey() ? query : null
  })
  const slashOptions = createMemo(() => {
    const query = activeSlashQuery()
    if (!query) return []
    return filterComposerSlashOptions(query.query, buildComposerSlashOptions({
      local: [{ name: "goal", description: t("chat.command.local_goal") }],
      server: [],
    }))
  })
  const selectedSlashOption = () => slashOptions().find((item) => item.key === highlightedKey()) ?? slashOptions()[0]
  function moveSlashHighlight(delta: number) {
    const options = slashOptions()
    if (!options.length) return
    const index = options.indexOf(selectedSlashOption())
    setHighlightedKey(options[(index + delta + options.length) % options.length]!.key)
  }
  function selectSlashOption(option: ComposerSlashOption) {
    const query = activeSlashQuery()
    const textarea = sessionState.textarea
    if (!query || !textarea?.isConnected || !slashOptions().includes(option)) return
    const draftKey = key()
    const inserted = applyComposerSlashOption(composerDraftText(draftKey), query, option)
    setComposerDraft(draftKey, inserted.text)
    setCaret(inserted.caret)
    resetSlashInteraction()
    queueMicrotask(() => {
      if (key() !== draftKey || textarea !== sessionState.textarea || !textarea.isConnected ||
        textarea.disabled || textarea.readOnly || textarea.value !== inserted.text) return
      textarea.focus({ preventScroll: true })
      textarea.setSelectionRange(inserted.caret, inserted.caret)
    })
  }
  const slashMenu = { activeSlashQuery, selectedSlashOption, moveSlashHighlight, selectSlashOption, setDismissedSlashQueryKey }

  const selectedVariant = () => (variantState().explicit ? variantState().effectiveVariant : "")
  const reasoningLevel = () => reasoningEffortLabel(variantState().effectiveVariant)
  const reasoningHint = (value: string) =>
    !value && variantState().inheritedDefault
      ? t("reasoning.hint.default_inherited", { level: reasoningEffortLabel(variantState().inheritedDefault) })
      : reasoningEffortHint(value)

  return (
    <section
      class="side-chat-panel"
      aria-label={t("side_chat.title")}
      onKeyDown={(event) => {
        if (event.defaultPrevented || isComposerImeKeyboardEvent(event)) return
        if (!isPlainEscapeKey(event) || activeSlashQuery() || hasBlockingModalLayer()) return
        const target = event.target instanceof HTMLElement ? event.target : null
        if (target?.closest('[role="menu"], [role="listbox"], [data-expanded]')) return
        event.preventDefault()
        closeSideChatSurface()
      }}
    >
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
          ref={(element) => { sessionState.newButton = element }}
          type="button"
          variant="outline"
          size="icon"
          tone="neutral"
          data-ui="side-chat-new"
          disabled={fileEditorReserved() || !props.source || sessionListState() === "error"}
          aria-disabled={(creating() || deleting() || sessionListState() === "loading") || undefined}
          aria-busy={(creating() || sessionListState() === "loading") || undefined}
          onClick={() => void create()}
          title={t("side_chat.new")}
          aria-label={t("side_chat.new")}
        >
          <Icon name={creating() ? "loading" : "plus"} />
        </Button>
        <Show when={selected()}>
          <Button
            ref={(element) => { sessionState.deleteButton = element }}
            type="button"
            variant="outline"
            size="icon"
            tone="neutral"
            data-ui="side-chat-delete"
            disabled={fileEditorReserved() || !props.source || creating()}
            aria-disabled={deleting() || undefined}
            aria-busy={deleting() || undefined}
            onClick={() => void remove()}
            title={t("side_chat.delete")}
            aria-label={t("side_chat.delete")}
          >
            <Icon name={deleting() ? "loading" : "delete"} />
          </Button>
        </Show>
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
      <Show when={configFailure()}>{(failure) => (
        <Feedback tone="error" details={formatErrorDetails(failure().error)} actions={
          <Button
            ref={(el) => {
              sessionState.configRetry = el
            }}
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            data-ui="side-chat-config-retry"
            aria-disabled={configRetrying() || undefined}
            aria-busy={configRetrying() || undefined}
            onClick={() => {
              if (!configRetrying()) retryConfig()
            }}
          >
            {t("side_chat.retry")}
          </Button>
        }>
          {t("chat.model_config_failed_title")}
        </Feedback>
      )}</Show>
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
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  onClick={(event) => {
                    const hadFocus = event.currentTarget.ownerDocument.activeElement === event.currentTarget
                    setError("")
                    if (hadFocus) {
                      queueMicrotask(() => {
                        if (sessionState.textarea?.isConnected && !sessionState.textarea.disabled) {
                          sessionState.textarea.focus({ preventScroll: true })
                        } else if (sessionState.listTrigger?.isConnected && !sessionState.listTrigger.disabled) {
                          sessionState.listTrigger.focus({ preventScroll: true })
                        }
                      })
                    }
                  }}
                >
                  {t("common.dismiss")}
                </Button>
              </Show>
            </>
          }
        >
          {(() => {
            const cause = error()
            return cause instanceof ComposerCommandError
              ? formatComposerCommandError(cause)
              : t(errorCancelled() ? "side_chat.stopped" : "side_chat.failed")
          })()}
        </Feedback>
      </Show>
      <div class="side-chat-panel__viewport">
      <div class="side-chat-panel__scroll" ref={transcript.scroll} onScroll={rememberReadingPosition}>
        <QuotationSelection onQuote={quote}>
          <Show when={history().length}>
            <Disclosure.Root
              class="side-chat-history"
              open={historyExpanded()}
              onOpenChange={(open) => {
                setConversationDisclosureExpanded(historyKey(), open)
                measureOverflowBelow()
              }}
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
                  <SideMessage message={message()} showTurnControl={!running() && id === messageIDs().at(-1)} />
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
                      disabled={fileEditorReserved() || !!draftStorageUpgrade()}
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
            {(interaction) => <InteractionCard interaction={interaction} captureSideChatReply={sessionState.captureSideChatReply} />}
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
                      disabled={fileEditorReserved() || !!draftStorageUpgrade()}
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
      <Show
        when={
          selected() &&
          !tracking() &&
          hasOverflowBelow() &&
          (messages().length > 0 || (history().length > 0 && historyExpanded()))
        }
      >
        <div class="side-chat-scroll-dock" data-ui="side-chat-scroll-dock">
          <Button
            type="button"
            variant="outline"
            size="icon"
            tone="neutral"
            class="side-chat-scroll-bottom"
            title={t("chat.scroll_bottom")}
            aria-label={t("chat.scroll_bottom")}
            disabled={fileEditorReserved()}
            onClick={(event) => {
              const active = document.activeElement
              const jumpHadFocus = Boolean(active === event.currentTarget || event.currentTarget.contains(active))
              scrollToLatest()
              if (!jumpHadFocus) return
              const textarea = sessionState.textarea
              if (
                textarea?.isConnected &&
                !textarea.disabled &&
                textarea.getClientRects().length &&
                !textarea.closest('[inert], [hidden], [aria-hidden="true"]')
              ) {
                textarea.focus({ preventScroll: true })
              }
            }}
          >
            <Icon name="chevron-down" size="medium" />
          </Button>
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
          <DraftStorageNotice />
          <Show when={!submittedDraftAccepted() && composerQuotation(key())}>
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
            value={submittedDraftAccepted() ? "" : composerDraftText(key())}
            surface="composer"
            disabled={fileEditorReserved()}
            readOnly={!!draftStorageUpgrade() || creating() || sending() || submittedDraftAccepted()}
            aria-busy={(sending() || submittedDraftAccepted()) || undefined}
            aria-label={t("side_chat.placeholder")}
            placeholder={t("side_chat.placeholder")}
            aria-autocomplete="list"
            aria-expanded={Boolean(activeSlashQuery())}
            aria-controls={selectedSlashOption() ? "composerSlashListbox" : undefined}
            aria-activedescendant={selectedSlashOption()
              ? `composerSlashOption-${encodeURIComponent(selectedSlashOption()!.key)}` : undefined}
            onFocus={() => {
              setFocused(true)
              updateCaret()
            }}
            onBlur={() => setFocused(false)}
            onKeyUp={updateCaret}
            onSelect={updateCaret}
            onClick={updateCaret}
            onInput={(event) => {
              if (!fileEditorReserved() && !creating() && !sending() && !submittedDraftAccepted()) {
                setComposerDraft(key(), event.currentTarget.value)
                updateCaret()
                resetSlashInteraction()
              }
            }}
            onKeyDown={(event) => {
              if (event.defaultPrevented || isComposerImeKeyboardEvent(event)) return
              if (handleComposerSlashKeyDown(event, slashMenu)) return
              if (isPlainEscapeKey(event) && !hasBlockingModalLayer()) {
                event.preventDefault()
                closeSideChatSurface()
                return
              }
              if (isFormSubmitShortcut(event, false)) {
                event.preventDefault()
                if (!submittedDraftAccepted()) void send()
              }
            }}
          />
          <Show when={activeSlashQuery()}>
            <ComposerCommandMenu
              options={slashOptions()}
              selectedKey={selectedSlashOption()?.key ?? ""}
              enterRunsSelected={slashOptionRunsOnEnter(selectedSlashOption(), activeSlashQuery())}
              onHighlight={(option) => setHighlightedKey(option.key)}
              onSelect={selectSlashOption}
            />
          </Show>
          <div class="side-chat-composer__actions">
            <div class="side-chat-composer__controls">
              <DropdownMenu.Root placement="top-start" gutter={6} fitViewport>
                <DropdownMenu.Trigger
                  as={Button}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  disabled={fileEditorReserved() || !connected()}
                  aria-disabled={creating() || deleting() || undefined}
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
              <Show when={variantState().availableVariants.length > 0}>
                <div class="composer-reasoning-selector side-chat-reasoning-selector" data-ui="side-chat-reasoning-selector">
                  <DropdownMenu.Root placement="top-start" gutter={6} fitViewport>
                    <DropdownMenu.Trigger
                      as={Button}
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      type="button"
                      class="composer-reasoning-trigger"
                      data-ui="side-chat-reasoning-trigger"
                      data-active={variantState().explicit ? "true" : "false"}
                      data-reasoning-variant={variantState().effectiveVariant || "default"}
                      disabled={fileEditorReserved() || creating() || deleting() || sending() || variantBusy()}
                      aria-busy={variantBusy() || undefined}
                      title={t("reasoning.title", { level: reasoningLevel() })}
                      aria-label={t("reasoning.aria_label", { level: reasoningLevel() })}
                    >
                      <Icon name={variantBusy() ? "loading" : "gauge"} size="compact" aria-hidden="true" />
                      <span class="composer-reasoning-label">{reasoningLevel()}</span>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content class="composer-attachment-menu composer-launch-mode-menu">
                        <DropdownMenu.RadioGroup
                          value={selectedVariant()}
                          onChange={(value) => void selectVariant(value)}
                          aria-label={t("reasoning.label")}
                        >
                          <For each={["", ...variantState().availableVariants]}>
                            {(value) => (
                              <DropdownMenu.RadioItem
                                as="button"
                                type="button"
                                class="composer-attachment-menu-item composer-runtime-menu-item composer-permission-menu-item composer-launch-mode-menu-item"
                                data-ui={`side-chat-reasoning-option-${value || "default"}`}
                                value={value}
                                textValue={reasoningEffortLabel(value)}
                              >
                                <Icon class="composer-runtime-menu-icon" name="gauge" size="medium" aria-hidden="true" />
                                <span class="composer-launch-mode-menu-copy">
                                  <span class="composer-launch-mode-menu-title">{reasoningEffortLabel(value)}</span>
                                  <span class="composer-launch-mode-menu-desc">{reasoningHint(value)}</span>
                                </span>
                                <Show when={selectedVariant() === value}>
                                  <Icon class="composer-permission-check" name="check" size="compact" aria-hidden="true" />
                                </Show>
                              </DropdownMenu.RadioItem>
                            )}
                          </For>
                        </DropdownMenu.RadioGroup>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </div>
              </Show>
            </div>
            {(() => {
              const statusLabel = () =>
                creating()
                  ? t("side_chat.creating")
                  : !connected()
                    ? t("side_chat.connecting")
                    : running()
                      ? t("side_chat.running")
                      : t("side_chat.private")
              return (
                <span role="status" class="side-chat-status" data-connected={!creating() && connected()} data-running={running()}>
                  <span class="side-chat-status__dot" />
                  <span class="side-chat-status__text" title={statusLabel()}>{statusLabel()}</span>
                </span>
              )
            })()}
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
                  disabled={!!draftStorageUpgrade() || fileEditorReserved() || !connected() || (!goalCommand() && !canSubmit()) || !composerDraftText(key()).trim()}
                  aria-disabled={(creating() || deleting() || sending()) || undefined}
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
