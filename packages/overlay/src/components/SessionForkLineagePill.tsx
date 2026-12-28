import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import {
  compactWorktreeBranchLabel,
  listConversationForks,
  type ForkedSessionResponse,
} from "../services/session-fork"
import type { WorkLedgerChatRow, WorkLedgerItemRow } from "../services/work-ledger"
import { formatLocalizedSessionTitle, formatLocalizedSessionTitleParts } from "../utils/session-title"
import { localeTag, t, tc } from "../utils/i18n"
import { formatErrorSummary } from "../utils/error-details"
import { relativeTime } from "../utils/time"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"
import { Tooltip } from "./ui/Tooltip"

function extractForkExperience(
  session: ForkedSessionResponse,
  fallback: "chat" | "work",
): "chat" | "work" {
  const conversation =
    session.metadata && typeof session.metadata === "object"
      ? (session.metadata as Record<string, unknown>).conversation
      : undefined
  const experience =
    conversation && typeof conversation === "object"
      ? (conversation as Record<string, unknown>).experience
      : undefined
  return experience === "chat" || experience === "work" ? experience : fallback
}

function isWorktreeFork(session: ForkedSessionResponse): boolean {
  const fork =
    session.metadata && typeof session.metadata === "object"
      ? (session.metadata as Record<string, unknown>).fork
      : undefined
  return Boolean(fork && typeof fork === "object" && (fork as Record<string, unknown>).isolation === "worktree")
}

export function SessionForkLineagePill(props: {
  item: () => WorkLedgerItemRow | null
  onSelectChat: (sessionID: string, directory: string, experience: "chat" | "work") => void | Promise<void>
}) {
  const chatRow = createMemo<WorkLedgerChatRow | null>(() => {
    const current = props.item()
    return current?.kind === "chat" ? current : null
  })
  const forkInfo = createMemo(() => chatRow()?.fork)
  const rawForkCount = createMemo(() => chatRow()?.forkCount ?? 0)
  const forkScopeKey = createMemo(() => JSON.stringify([
    captureApiAuthority().revision, chatRow()?.sessionID, chatRow()?.directory,
  ]))
  const [snapshot, setSnapshot] = createSignal<{ key: string; rows: ForkedSessionResponse[] }>()
  const visibleSnapshot = createMemo(() => snapshot()?.key === forkScopeKey() ? snapshot() : undefined)
  const children = () => visibleSnapshot()?.rows ?? []
  const forkCount = () => visibleSnapshot()?.rows.length ?? rawForkCount()

  const [menuOpen, setMenuOpen] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [loadError, setLoadError] = createSignal("")
  let activeFetch: AbortController | undefined
  let disposed = false

  function cancelFetch() {
    activeFetch?.abort()
    activeFetch = undefined
  }

  onCleanup(() => {
    disposed = true
    cancelFetch()
  })

  createEffect(
    on(
      forkScopeKey,
      () => {
        cancelFetch()
        setMenuOpen(false)
        setSnapshot(undefined)
        setLoadError("")
        setLoading(false)
      },
    ),
  )

  async function loadForks() {
    const row = chatRow()
    if (!row) return
    cancelFetch()
    const controller = new AbortController()
    activeFetch = controller
    const authority = captureApiAuthority()
    setLoading(true)
    setLoadError("")
    const scopeKey = forkScopeKey()
    try {
      const list = await listConversationForks({
        sessionID: row.sessionID,
        directory: row.directory,
        authority,
        signal: controller.signal,
      })
      if (disposed || controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      if (scopeKey !== forkScopeKey() || activeFetch !== controller) return
      setSnapshot({ key: scopeKey, rows: list.filter(child => child.time.archived === undefined) })
    } catch (error) {
      if (disposed || controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setLoadError(formatErrorSummary(error))
    } finally {
      if (activeFetch === controller) {
        activeFetch = undefined
        if (!disposed) setLoading(false)
      }
    }
  }

  createEffect(on(() => [rawForkCount(), chatRow()?.updated] as const, () => {
    if (menuOpen()) void loadForks()
    else setSnapshot(undefined)
  }, { defer: true }))

  function handleMenuOpenChange(open: boolean) {
    setMenuOpen(open)
    if (open) {
      void loadForks()
    } else {
      if (loading()) setSnapshot(undefined)
      cancelFetch()
      setLoading(false)
    }
  }

  const formattedCount = () => new Intl.NumberFormat(localeTag()).format(forkCount())
  const childrenCountLabel = () => tc("fork.lineage.children_count", forkCount(), { count: formattedCount() })

  return (
    <Show when={chatRow() && (forkInfo() || forkCount() > 0 || menuOpen())}>
      <div class="session-fork-lineage" data-ui="session-fork-lineage">
        <Show when={forkInfo()}>
          {(fork) => {
            const canNavigateParent = () => fork().sourceAvailable !== false
            const sourceLabel = () => {
              const title = fork().sourceTitle?.trim()
              if (title) return formatLocalizedSessionTitle(title)
              if (!canNavigateParent()) return t("fork.lineage.deleted_source_short")
              return fork().sourceSessionID.slice(0, 12)
            }
            return (
              <>
                <Tooltip.Root openDelay={200} closeDelay={60} placement="bottom-start" gutter={6} fitViewport>
                  <Show
                    when={canNavigateParent()}
                    fallback={
                      <Tooltip.Trigger
                        as="span"
                        tabIndex={0}
                        class="session-fork-lineage__pill"
                        data-ui="session-fork-parent-link"
                        data-available="false"
                        aria-label={t("fork.lineage.source_unavailable", { title: sourceLabel() })}
                      >
                        <Icon name="git-fork" size="compact" />
                        <span class="session-fork-lineage__label">
                          {t("fork.lineage.from_short", { title: sourceLabel() })}
                        </span>
                      </Tooltip.Trigger>
                    }
                  >
                    <Tooltip.Trigger
                      as={Button}
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      class="session-fork-lineage__pill"
                      data-ui="session-fork-parent-link"
                      data-available="true"
                      aria-label={t("fork.lineage.jump_to_source", { title: sourceLabel() })}
                      onClick={() => {
                        const row = chatRow()
                        if (!row) return
                        void props.onSelectChat(
                          fork().sourceSessionID,
                          fork().sourceDirectory || row.directory,
                          fork().sourceExperience || row.experience,
                        )
                      }}
                    >
                      <Icon name="git-fork" size="compact" />
                      <span class="session-fork-lineage__label">
                        {t("fork.lineage.from_short", { title: sourceLabel() })}
                      </span>
                    </Tooltip.Trigger>
                  </Show>
                  <Tooltip.Portal>
                    <Tooltip.Content class="card-meta-tooltip" data-ui="session-fork-parent-tooltip">
                      <span>
                        {canNavigateParent()
                          ? t("fork.lineage.jump_to_source", { title: sourceLabel() })
                          : t("fork.lineage.source_unavailable", { title: sourceLabel() })}
                      </span>
                    </Tooltip.Content>
                  </Tooltip.Portal>
                </Tooltip.Root>
                <Show when={fork().isolation === "worktree" && fork().worktreeBranch}>
                  <Badge
                    size="sm"
                    tone="neutral"
                    class="session-fork-lineage__worktree"
                    data-ui="session-fork-worktree-badge"
                    title={t("fork.lineage.worktree_branch_hint", { branch: fork().worktreeBranch! })}
                    aria-label={t("fork.lineage.worktree_branch_hint", { branch: fork().worktreeBranch! })}
                  >
                    <Icon name="git-branch" size="compact" />
                    <span>{compactWorktreeBranchLabel(fork().worktreeBranch!)}</span>
                  </Badge>
                </Show>
              </>
            )
          }}
        </Show>

        <Show when={forkCount() > 0 || menuOpen()}>
          <DropdownMenu.Root
            placement="bottom-start"
            gutter={6}
            fitViewport
            open={menuOpen()}
            onOpenChange={handleMenuOpenChange}
          >
            <DropdownMenu.Trigger
              as={Button}
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              class="session-fork-lineage__pill session-fork-lineage__children-trigger"
              data-ui="session-fork-children-trigger"
              title={childrenCountLabel()}
              aria-label={childrenCountLabel()}
            >
              <Icon name="git-fork" size="compact" />
              <span class="session-fork-lineage__label">
                {childrenCountLabel()}
              </span>
              <span class="session-fork-lineage__count" aria-hidden="true">
                {formattedCount()}
              </span>
              <Icon name="chevron-down" size="compact" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class="session-fork-children-menu" data-ui="session-fork-children-menu">
                <Show when={loading()}>
                  <div class="session-fork-children-menu__status" role="status">
                    <Icon name="loading" size="compact" />
                    <span>{t("fork.lineage.loading_children")}</span>
                  </div>
                </Show>
                <Show when={!loading() && loadError()}>
                  <div class="session-fork-children-menu__status" data-tone="error" role="alert">
                    <span>{loadError()}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="mini"
                      tone="neutral"
                      aria-disabled={loading() || undefined}
                      aria-busy={loading() || undefined}
                      onClick={() => {
                        if (!loading()) void loadForks()
                      }}
                    >
                      {t("common.retry")}
                    </Button>
                  </div>
                </Show>
                <Show when={!loading() && !loadError()}>
                  <For
                    each={children()}
                    fallback={
                      <div class="session-fork-children-menu__status" data-ui="session-fork-children-empty" role="status">
                        <span>{t("fork.lineage.no_children")}</span>
                      </div>
                    }
                  >
                    {(child) => {
                      const childTitle = () =>
                        child.title
                          ? formatLocalizedSessionTitleParts(child.title)
                          : { base: child.id, full: child.id }
                      return (
                        <DropdownMenu.Item
                          as="button"
                          type="button"
                          class="session-fork-children-menu__item"
                          data-ui="session-fork-child-item"
                          data-fork-session-id={child.id}
                          title={childTitle().full}
                          onSelect={() => {
                            const row = chatRow()
                            if (!row) return
                            void props.onSelectChat(
                              child.id,
                              child.directory,
                              extractForkExperience(child, row.experience),
                            )
                          }}
                        >
                          <Icon name={isWorktreeFork(child) ? "git-branch" : "git-fork"} size="compact" />
                          <span class="session-fork-children-menu__title">
                            <span class="session-fork-children-menu__title-base">{childTitle().base}</span>
                            <Show when={childTitle().suffix}>
                              {(suffix) => (
                                <>
                                  {" "}
                                  <span class="session-fork-children-menu__title-suffix">{suffix()}</span>
                                </>
                              )}
                            </Show>
                          </span>
                          <span class="session-fork-children-menu__time">{relativeTime(child.time.updated)}</span>
                        </DropdownMenu.Item>
                      )
                    }}
                  </For>
                </Show>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </Show>
      </div>
    </Show>
  )
}
