import { For, Show, createMemo, createUniqueId, onCleanup } from "solid-js"
import * as Collapsible from "@kobalte/core/collapsible"
import { formatErrorDetails } from "../services/diagnostics"
import { appStore } from "../store/app"
import { detailStamp, relativeTime } from "../utils/time"
import { localeTag, t } from "../utils/i18n"
import { isPlainEscapeKey, resolveClearableSearchEscape } from "../utils/keyboard"
import { formatMailboxToolbarSummary, mailboxEmptyStateKeys, mailboxPresentation } from "../utils/mailbox-presentation"
import { renderMarkdown } from "../utils/markdown"
import { Avatar } from "./Avatar"
import { Icon } from "./ui/Icon"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Checkbox } from "./ui/Checkbox"
import { Disclosure } from "./ui/Disclosure"
import { SearchField } from "./ui/SearchField"
import { SegmentedControl } from "./ui/SegmentedControl"
import type { MailboxView } from "../services/mailbox"
import {
  createMailboxModel, formatMailboxItemLabel, mailboxItemCollisionSuffix, itemIcon, itemTone, categoryLabel, type MailboxPanelProps,
} from "./mailbox-model"

export { type MailboxPanelProps } from "./mailbox-model"

export function MailboxPanel(props: MailboxPanelProps) {
  const {
    refs, now, view, setView, query, setQuery, searchOpen, items, cursor, counts, loading, loadingMore, markAllReadPending,
    deletePending, deletingMessageIDs, openingMessageID, selectedMessageIDs, expandedMessageIDs, currentSearch,
    hasAcceptedMailbox, activeCountText, archivedCountText,
    inboxLabel, retryUnavailable, baseLoadIssue, continuationUnavailable, searchKeyboardHintID, canBrowseMessages,
    canBrowseSearchResults, messageNavigation, continuationIssue, projectDirectories, projectGroup, projectOpen,
    selectedCount, visibleMessageIDs, allVisibleSelected, someVisibleSelected, setProjectOpen, setMessageSelected,
    setVisibleMessagesSelected, setMessageExpanded, openSearch, closeSearch, mailboxActionPending, refresh, applyAction,
    actionIssue, clearActionIssue,
    markAllAsRead, confirmDeleteMessages, deleteSelectedMessages, runOpenTask,
  } = createMailboxModel(props)

  return (
    <section
      class="mailbox-panel"
      aria-label={t("mailbox.title")}
      data-testid="mailbox-panel"
      data-selection-active={String(selectedCount() > 0)}
    >
      <header class="mailbox-panel__header">
        <div class="mailbox-panel__heading">
          <span
            class="mailbox-panel__inbox"
            title={inboxLabel()}
            aria-label={inboxLabel()}
          >
            <span>{t("mailbox.title")}</span>
            <Show when={activeCountText()}>
              {(count) => (
                <Badge class="mailbox-panel__inbox-count" tone="neutral" size="sm">
                  {count()}
                </Badge>
              )}
            </Show>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            class="mailbox-panel__search-toggle"
            data-ui="mailbox-search-toggle"
            disabled={!appStore.connected}
            title={searchOpen() ? t("common.close") : t("mailbox.search")}
            aria-label={searchOpen() ? t("common.close") : t("mailbox.search")}
            ref={(element) => {
              refs.searchToggle = element
            }}
            onClick={() => (searchOpen() ? closeSearch() : openSearch())}
          >
            <Icon name={searchOpen() ? "close" : "search"} />
          </Button>
        </div>
        <div class="mailbox-panel__view-row">
          <SegmentedControl<MailboxView>
            size="sm"
            class="mailbox-panel__view-switcher"
            value={view()}
            ariaLabel={t("mailbox.title")}
            options={[
              {
                value: "active",
                label: activeCountText() !== undefined ? `${t("mailbox.active")} (${activeCountText()})` : t("mailbox.active"),
              },
              {
                value: "archived",
                label:
                  archivedCountText() !== undefined
                    ? `${t("space.badge.archived")} (${archivedCountText()})`
                    : t("space.badge.archived"),
              },
            ]}
            itemAttributes={(option) => ({
              "data-ui": `mailbox-view-${option.value}`,
            })}
            onChange={setView}
          />
        </div>
        <Show when={searchOpen()}>
          <div class="mailbox-panel__toolbar">
            <div class="mailbox-panel__search-shell">
              <SearchField
                clearable
                autocomplete="off"
                class="mailbox-panel__search"
                value={query()}
                size="sm"
                placeholder={t("mailbox.search")}
                inputRef={(element) => (refs.searchInput = element)}
                inputDataUI="mailbox-search-input"
                clearDataUI="mailbox-search-clear"
                ariaDescribedBy={canBrowseSearchResults() ? searchKeyboardHintID : undefined}
                ariaKeyShortcuts={canBrowseSearchResults() ? "ArrowUp ArrowDown" : undefined}
                resultFocusTarget={canBrowseSearchResults() ? messageNavigation.resultFocusTarget : undefined}
                onValueChange={setQuery}
                onKeyDown={(event) => {
                  if (!isPlainEscapeKey(event)) return
                  if (resolveClearableSearchEscape(query()) === "clear") return
                  event.preventDefault()
                  event.stopPropagation()
                  closeSearch()
                }}
                dataUI="mailbox-search"
              />
            </div>
          </div>
          <Show when={canBrowseSearchResults()}>
            <p class="mailbox-panel__search-hint" id={searchKeyboardHintID}>
              {t("mailbox.search_page_navigation")}
            </p>
          </Show>
        </Show>
        <Show when={items().length > 0}>
          <div class="mailbox-panel__toolbar">
            <div class="mailbox-panel__selection-summary">
              <Checkbox
                class="mailbox-panel__select-visible"
                data-ui="mailbox-select-visible"
                checked={allVisibleSelected()}
                indeterminate={someVisibleSelected() && !allVisibleSelected()}
                disabled={visibleMessageIDs().length === 0}
                readOnly={loading() || deletePending()}
                aria-label={allVisibleSelected() ? t("mailbox.clear_selection") : t("mailbox.select_visible")}
                onChange={setVisibleMessagesSelected}
              />
              <span class="mailbox-panel__subtitle" data-ui="mailbox-summary">
                {formatMailboxToolbarSummary({
                  view: view(),
                  selectedCount: selectedCount(),
                  unreadCount: counts().unread,
                  archivedCount: counts().archived,
                  formatCount: (count) => count.toLocaleString(localeTag()),
                  translate: t,
                })}
              </span>
            </div>
            <div class="mailbox-panel__actions">
              <Show when={selectedCount() > 0}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="danger"
                  data-ui="mailbox-delete-selected"
                  aria-label={t("mailbox.delete_selected", { count: selectedCount().toLocaleString(localeTag()) })}
                  title={t("mailbox.delete_selected", { count: selectedCount().toLocaleString(localeTag()) })}
                  disabled={!appStore.connected}
                  aria-disabled={(deletePending() || loading()) || undefined}
                  aria-busy={deletePending() || undefined}
                  onClick={() => {
                    if (!deletePending() && !loading() && appStore.connected) deleteSelectedMessages()
                  }}
                >
                  <Icon name="delete" size="compact" />
                </Button>
              </Show>
              <Show when={view() === "active"}>
                <Button
                  ref={(element) => { refs.markAllReadButton = element }}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone={counts().unread > 0 ? "accent" : "neutral"}
                  data-ui="mailbox-mark-all-read"
                  aria-label={t("mailbox.mark_all_read")}
                  title={t("mailbox.mark_all_read")}
                  disabled={counts().unread === 0 || !appStore.connected}
                  aria-disabled={(markAllReadPending() || loading()) || undefined}
                  aria-busy={markAllReadPending() || undefined}
                  onClick={(event) => {
                    if (!markAllReadPending() && !loading() && counts().unread > 0 && appStore.connected) {
                      void markAllAsRead(event.currentTarget)
                    }
                  }}
                >
                  <Icon name="mail-check" />
                </Button>
              </Show>
            </div>
          </div>
        </Show>
      </header>

      <div ref={(element) => { refs.mailboxBody = element }} class="mailbox-panel__body" aria-busy={(appStore.connected && loading()) || undefined}>
        <Show when={!appStore.connected}>
          <div class="mailbox-panel__empty" role="status">
            <Icon name="notifications" size="large" decorative />
            <div class="mailbox-panel__empty-title">{t("mailbox.connection_wait")}</div>
          </div>
        </Show>
        <Show when={appStore.connected && baseLoadIssue()}>
          {(issue) => (
            <Feedback
              tone="error"
              class="mailbox-panel__load-feedback"
              details={formatErrorDetails(issue().cause)}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  ref={(element) => (refs.retryButton = element)}
                  aria-disabled={retryUnavailable() || undefined}
                  aria-busy={loading() || undefined}
                  onClick={() => {
                    if (!retryUnavailable()) void refresh()
                  }}
                >
                  {t(loading() ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {t(canBrowseMessages() ? "mailbox.refresh_failed_with_messages" : "mailbox.load_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={appStore.connected && actionIssue()}>
          {(issue) => (
            <Feedback
              tone="error"
              class="mailbox-panel__load-feedback"
              data-ui="mailbox-action-error"
              details={formatErrorDetails(issue().cause)}
              actions={
                <>
                  <Show when={issue().retry}>
                    {(retry) => (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        data-ui="mailbox-action-retry"
                        onClick={() => retry()()}
                      >
                        {t("common.retry")}
                      </Button>
                    )}
                  </Show>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    data-ui="mailbox-action-dismiss"
                    onClick={() => clearActionIssue()}
                  >
                    {t("common.dismiss")}
                  </Button>
                </>
              }
            >
              {t(issue().titleKey)}
            </Feedback>
          )}
        </Show>
        <Show when={appStore.connected && (!baseLoadIssue() || canBrowseMessages())}>
          <Show
            when={items().length > 0}
            fallback={
              <Show
                when={!loading() && hasAcceptedMailbox()}
                fallback={<div class="mailbox-panel__loading">{t("mailbox.loading")}</div>}
              >
                <div class="mailbox-panel__empty">
                  <Icon name="notifications" size="large" />
                  <Show
                    when={currentSearch()}
                    fallback={(() => {
                      const emptyCopy = createMemo(() => mailboxEmptyStateKeys(view()))
                      return (
                        <>
                          <div class="mailbox-panel__empty-title">{t(emptyCopy().titleKey)}</div>
                          <div class="mailbox-panel__empty-body">{t(emptyCopy().bodyKey)}</div>
                        </>
                      )
                    })()}
                  >
                    <div class="mailbox-panel__empty-title">{t("mailbox.no_search_results")}</div>
                    <div class="mailbox-panel__empty-body">
                      {t("mailbox.no_search_results_body", { query: query().trim() })}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      onClick={() => {
                        setQuery("")
                        queueMicrotask(() => {
                          if (refs.searchInput?.isConnected) refs.searchInput.focus()
                        })
                      }}
                    >
                      {t("mailbox.clear_search")}
                    </Button>
                  </Show>
                </div>
              </Show>
            }
          >
            <div class="mailbox-project-groups">
              <For each={projectDirectories()}>
                {(directory) => {
                  const group = createMemo(() => projectGroup(directory))
                  const messageIDs = createMemo(() => group().items.map((item) => item.id))
                  onCleanup(() => setProjectOpen(directory, true))
                  return (
                    <Disclosure.Root
                      class="mailbox-project-group"
                      data-project-directory={directory}
                      open={projectOpen(directory)}
                      onOpenChange={(open) => setProjectOpen(directory, open)}
                    >
                      <Disclosure.Trigger
                        class="mailbox-project-group__header oc-section-heading"
                        title={`${group().name}\n${directory}`}
                        indicatorPosition="end"
                      >
                        <Icon name="folder" size="compact" />
                        <span class="mailbox-project-group__copy">
                          <span class="mailbox-project-group__name">{group().name}</span>
                          <Show when={group().parent}>
                            <span class="mailbox-project-group__parent">{group().parent}</span>
                          </Show>
                        </span>
                        <span class="mailbox-project-group__count">{messageIDs().length.toLocaleString(localeTag())}</span>
                      </Disclosure.Trigger>
                      <Disclosure.Content class="mailbox-project-group__content">
                        <div class="mailbox-list" role="list">
                          <For each={messageIDs()}>
                            {(messageID) => {
                              const item = createMemo(
                                () => group().items.find((candidate) => candidate.id === messageID)!,
                              )
                              const presentation = createMemo(() => {
                                const message = item()
                                const value = mailboxPresentation(message)
                                if (value.kind === "authored") {
                                  return {
                                    authored: true as const,
                                    summary: value.preview,
                                    markdown: value.body,
                                    source: message.sourceAgentID,
                                  }
                                }
                                return {
                                  authored: false as const,
                                  source: value.sourceKey ? t(value.sourceKey) : message.sourceAgentID,
                                  summary: value.summary ? t(value.summary.key, value.summary.vars) : value.body,
                                  detail: value.detail,
                                }
                              })
                              const expanded = () => expandedMessageIDs().has(messageID)
                              const itemLabel = createMemo(() => formatMailboxItemLabel(item(), items()))
                              const collisionSuffix = createMemo(() => mailboxItemCollisionSuffix(item(), items()))
                              const triggerID = createUniqueId()
                              return (
                                <Collapsible.Root
                                  as="article"
                                  class="mailbox-item"
                                  open={expanded()}
                                  onOpenChange={(open) => setMessageExpanded(item(), open)}
                                  data-unread={String(!item().readAt)}
                                  data-attention={String(item().attention)}
                                  data-category={item().category}
                                  data-message-id={item().id}
                                  data-selected={String(selectedMessageIDs().has(item().id))}
                                  aria-busy={
                                    (mailboxActionPending(item().id, "read") ||
                                      mailboxActionPending(item().id, "archive") ||
                                      mailboxActionPending(item().id, "restore") ||
                                      openingMessageID() === item().id ||
                                      deletingMessageIDs().has(item().id)) || undefined
                                  }
                                  role="listitem"
                                >
                                  <Checkbox
                                    class="mailbox-item__select"
                                    data-ui="mailbox-select-item"
                                    checked={selectedMessageIDs().has(item().id)}
                                    readOnly={deletePending()}
                                    aria-label={t("mailbox.select_message", { subject: itemLabel() })}
                                    onChange={(selected) => setMessageSelected(item().id, selected)}
                                  />
                                  <div class="mailbox-item__identity">
                                    <Avatar role={item().sourceAgentID} class="mailbox-item__avatar" />
                                    <Show when={!item().readAt}>
                                      <span class="mailbox-item__unread" aria-label={t("mailbox.unread")} />
                                    </Show>
                                  </div>
                                  <h3 class="mailbox-item__heading">
                                    <Collapsible.Trigger
                                      as={Button}
                                      id={triggerID}
                                      type="button"
                                      variant="ghost"
                                      size="md"
                                      tone="neutral"
                                      class="mailbox-item__main"
                                      aria-keyshortcuts={canBrowseMessages()
                                        ? canBrowseSearchResults() ? "ArrowUp ArrowDown PageUp PageDown Escape" : "ArrowUp ArrowDown PageUp PageDown"
                                        : undefined}
                                      onKeyDown={messageNavigation.handleResultKeyDown}
                                      aria-label={
                                        expanded()
                                          ? t("mailbox.collapse_message", { subject: itemLabel() })
                                          : t("mailbox.expand_message", { subject: itemLabel() })
                                      }
                                    >
                                      <div class="mailbox-item__topline">
                                        <span class="mailbox-item__subject">
                                          <span class="mailbox-item__subject-text">{item().subject}</span>
                                          <Show when={collisionSuffix()}>
                                            {(suffix) => (
                                              <span class="mailbox-item__suffix" data-ui="mailbox-item-suffix">
                                                ({suffix()})
                                              </span>
                                            )}
                                          </Show>
                                        </span>
                                        <time
                                          class="mailbox-item__time"
                                          datetime={new Date(item().createdAt).toISOString()}
                                          title={detailStamp(item().createdAt)}
                                        >
                                          {relativeTime(item().createdAt, now())}
                                        </time>
                                        <Icon
                                          class="mailbox-item__chevron"
                                          name={expanded() ? "chevron-down" : "chevron"}
                                          size="compact"
                                        />
                                      </div>
                                      <div class="mailbox-item__body">
                                        {presentation().summary}
                                      </div>
                                      <Show when={item().progress !== undefined}>
                                        <div class="mailbox-item__progress" aria-label={t("mailbox.progress_label")}>
                                          <span
                                            style={{
                                              "--mailbox-progress": `${Math.round((item().progress ?? 0) * 100)}%`,
                                            }}
                                          />
                                        </div>
                                      </Show>
                                      <div class="mailbox-item__meta">
                                        <Badge tone={itemTone(item())} size="sm">
                                          <Icon name={itemIcon(item())} size="compact" />
                                          {categoryLabel(item())}
                                        </Badge>
                                        <span class="mailbox-item__agent">{presentation().source}</span>
                                        <Show when={item().taskTitle && item().taskTitle !== item().subject}>
                                          <span class="mailbox-item__task">{item().taskTitle}</span>
                                        </Show>
                                        <Show when={item().evidenceLocators.length > 0}>
                                          <span class="mailbox-item__evidence">
                                            {t("mailbox.evidence_count", {
                                              count: item().evidenceLocators.length.toLocaleString(localeTag()),
                                            })}
                                          </span>
                                        </Show>
                                      </div>
                                    </Collapsible.Trigger>
                                  </h3>
                                  <div class="mailbox-item__actions">
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      tone="neutral"
                                      class="mailbox-item__open-task"
                                      data-ui="mailbox-open-task"
                                      aria-disabled={
                                        (openingMessageID() !== null ||
                                          mailboxActionPending(item().id, "read") ||
                                          deletePending()) ||
                                        undefined
                                      }
                                      aria-busy={
                                        (openingMessageID() === item().id || mailboxActionPending(item().id, "read")) ||
                                        undefined
                                      }
                                      title={t("mailbox.open_task")}
                                      aria-label={`${t("mailbox.open_task")}: ${itemLabel()}${item().taskTitle && item().taskTitle !== item().subject ? ` (${item().taskTitle})` : ""}`}
                                      onClick={() => {
                                        if (openingMessageID() === null && !mailboxActionPending(item().id, "read") && !deletePending()) {
                                          runOpenTask(item())
                                        }
                                      }}
                                    >
                                      <Icon name="nav-forward" />
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      tone="neutral"
                                      class={view() === "archived" ? "mailbox-item__restore" : "mailbox-item__archive"}
                                      data-ui={view() === "archived" ? "mailbox-restore" : "mailbox-archive"}
                                      data-id={item().id}
                                      aria-disabled={
                                        (deletePending() ||
                                          openingMessageID() === item().id ||
                                          mailboxActionPending(item().id, view() === "archived" ? "restore" : "archive")) ||
                                        undefined
                                      }
                                      aria-busy={
                                        mailboxActionPending(item().id, view() === "archived" ? "restore" : "archive") ||
                                        undefined
                                      }
                                      title={
                                        view() === "archived"
                                          ? t("archive.restore", { title: itemLabel(), project: group().name })
                                          : t("archive.title")
                                      }
                                      aria-label={
                                        view() === "archived"
                                          ? t("archive.restore", { title: itemLabel(), project: group().name })
                                          : `${t("archive.title")}: ${itemLabel()}`
                                      }
                                      onClick={() => {
                                        const action = view() === "archived" ? "restore" : "archive"
                                        if (!deletePending() && openingMessageID() !== item().id && !mailboxActionPending(item().id, action)) {
                                          void applyAction(item(), action)
                                        }
                                      }}
                                    >
                                      <Icon name={view() === "archived" ? "archive-restore" : "archive"} />
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      tone="danger"
                                      class="mailbox-item__delete"
                                      data-ui="mailbox-delete"
                                      data-id={item().id}
                                      aria-disabled={
                                        (deletePending() ||
                                          openingMessageID() === item().id ||
                                          mailboxActionPending(item().id, "read")) ||
                                        undefined
                                      }
                                      aria-busy={deletingMessageIDs().has(item().id) || undefined}
                                      title={t("mailbox.delete")}
                                      aria-label={`${t("mailbox.delete")}: ${itemLabel()}${item().taskTitle && item().taskTitle !== item().subject ? ` (${item().taskTitle})` : ""}`}
                                      onClick={() => {
                                        if (!deletePending() && openingMessageID() !== item().id && !mailboxActionPending(item().id, "read")) {
                                          void confirmDeleteMessages([item()])
                                        }
                                      }}
                                    >
                                      <Icon name="delete" />
                                    </Button>
                                  </div>
                                  <Collapsible.Content class="mailbox-item__content" role="region" aria-labelledby={triggerID}>
                                    <Show
                                      when={presentation().authored}
                                      fallback={
                                        <div class="mailbox-item__body mailbox-item__body--expanded">
                                          {presentation().summary}
                                        </div>
                                      }
                                    >
                                      <div
                                        class="mailbox-item__body mailbox-item__body--expanded mailbox-item__markdown md-content"
                                        innerHTML={renderMarkdown(item().body)}
                                      />
                                    </Show>
                                    <Show when={presentation().detail}>
                                      <div class="mailbox-item__meta">
                                        <span>{presentation().detail}</span>
                                      </div>
                                    </Show>
                                  </Collapsible.Content>
                                </Collapsible.Root>
                              )
                            }}
                          </For>
                        </div>
                      </Disclosure.Content>
                    </Disclosure.Root>
                  )
                }}
              </For>
            </div>
            <Show when={cursor()}>
              <div ref={(element) => { refs.continuationFooter = element }} class="mailbox-panel__load-more">
                <Show when={continuationIssue()}>
                  {(issue) => (
                    <Feedback tone="error" class="mailbox-panel__load-feedback" details={formatErrorDetails(issue().cause)}>
                      {t("mailbox.load_more_failed")}
                    </Feedback>
                  )}
                </Show>
                <Button
                  ref={(element) => { refs.continuationButton = element }}
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={continuationUnavailable() || undefined}
                  aria-busy={loadingMore() || undefined}
                  onClick={() => void refresh(true)}
                >
                  {loadingMore()
                    ? t(continuationIssue() ? "common.retrying" : "mailbox.loading")
                    : t(continuationIssue() ? "mailbox.retry_load_more" : "mailbox.load_more")}
                </Button>
              </div>
            </Show>
          </Show>
        </Show>
      </div>
    </section>
  )
}
