import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { captureApiAuthority } from "../services/api"
import { commitReviewToChangeGroups, loadCommitReview } from "../services/diff"
import { FileChangesView } from "./FileChangesView"
import { ChangeLineStats } from "./DiffView.stats"
import { applyVcsStash, dropVcsStash, loadVcsLog, loadVcsStashes, pushVcsStash } from "../services/meta"
import { canSaveVcsStash } from "../services/vcs-commit-controller"
import { formatErrorDetails } from "../utils/error-details"
import { formatGitTimestamp } from "../utils/git"
import { localeTag, t } from "../utils/i18n"
import { guardNativeFormEnter, isPlainEscapeKey } from "../utils/keyboard"
import { Button } from "./ui/Button"
import { Checkbox } from "./ui/Checkbox"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

export type GitMutation = (
  write: (directory: string) => Promise<unknown>,
  confirm?: { label: string; message: string; opener?: HTMLElement | null; tone?: "accent" | "danger" },
) => Promise<boolean>

export function GitDrawers(props: {
  directory: string
  revision: number
  run: GitMutation
  busy: boolean
  status?: readonly { untracked?: boolean }[]
  selectedCommit?: string
  onSelectCommit: (revision: string | undefined) => void
}) {
  const [drawer, setDrawer] = createSignal<"history" | "stash">(props.selectedCommit ? "history" : undefined)
  const [message, setMessage] = createSignal("")
  const [include, setInclude] = createSignal(false)
  const triggerRefs: Partial<Record<"history" | "stash", HTMLButtonElement>> = {}
  let drawersRef: HTMLDivElement | undefined
  let stashInputRef: HTMLInputElement | undefined
  let logController: AbortController | undefined
  let stashController: AbortController | undefined
  let focusFrame = 0
  let disposed = false
  const [pendingStashFocus, setPendingStashFocus] = createSignal<
    { rowIndex: number; targetOid?: string; mode: "apply" | "remove" | "save"; beforeRevision: number } | undefined
  >(undefined)
  onCleanup(() => {
    disposed = true
    if (focusFrame) window.cancelAnimationFrame(focusFrame)
    focusFrame = 0
    logController?.abort()
    logController = undefined
    stashController?.abort()
    stashController = undefined
  })
  const toggleDrawer = (kind: "history" | "stash") => {
    const next = drawer() === kind ? undefined : kind
    if (next !== "history") {
      props.onSelectCommit(undefined)
      logController?.abort()
      logController = undefined
    }
    if (next !== "stash") {
      stashController?.abort()
      stashController = undefined
    }
    setDrawer(next)
    if (focusFrame) {
      window.cancelAnimationFrame(focusFrame)
      focusFrame = 0
    }
    if (next === "stash") {
      focusFrame = window.requestAnimationFrame(() => {
        focusFrame = 0
        if (!disposed && drawer() === "stash" && stashInputRef?.isConnected) stashInputRef.focus()
      })
    }
  }
  const closeDrawerAndRestoreFocus = () => {
    const active = drawer()
    if (!active) return
    props.onSelectCommit(undefined)
    logController?.abort()
    logController = undefined
    stashController?.abort()
    stashController = undefined
    setDrawer(undefined)
    if (focusFrame) {
      window.cancelAnimationFrame(focusFrame)
      focusFrame = 0
    }
    focusFrame = window.requestAnimationFrame(() => {
      focusFrame = 0
      if (disposed) return
      const target = triggerRefs[active]
      if (target?.isConnected && !target.disabled) target.focus()
    })
  }
  const canSave = () => !props.busy && canSaveVcsStash(props.status, include())
  const key = (kind: string) =>
    drawer() === kind && JSON.stringify([captureApiAuthority().revision, props.directory, props.revision])
  const [log, { refetch: refetchLog }] = createResource(
    () => key("history"),
    async () => {
      const directory = props.directory
      const authority = captureApiAuthority()
      logController?.abort()
      const controller = new AbortController()
      logController = controller
      try {
        return {
          directory,
          authorityRevision: authority.revision,
          items: await loadVcsLog(directory, controller.signal, authority),
        }
      } finally {
        if (logController === controller) logController = undefined
      }
    },
  )
  const [stashes, { refetch: refetchStashes }] = createResource(
    () => key("stash"),
    async () => {
      const directory = props.directory
      const authority = captureApiAuthority()
      stashController?.abort()
      const controller = new AbortController()
      stashController = controller
      try {
        return {
          directory,
          authorityRevision: authority.revision,
          items: await loadVcsStashes(directory, controller.signal, authority),
        }
      } finally {
        if (stashController === controller) stashController = undefined
      }
    },
  )
  const date = (stamp: string) => formatGitTimestamp(stamp, localeTag())
  type LogItem = Awaited<ReturnType<typeof loadVcsLog>>[number]
  type StashItem = Awaited<ReturnType<typeof loadVcsStashes>>[number]
  const [logStore, setLogStore] = createStore<{ items: LogItem[] | undefined }>({ items: undefined })
  const [stashStore, setStashStore] = createStore<{ items: StashItem[] | undefined }>({ items: undefined })
  createEffect(() => {
    const data = log.error ? undefined : log.latest
    const next =
      data?.directory === props.directory && data.authorityRevision === captureApiAuthority().revision
        ? data.items
        : undefined
    setLogStore("items", reconcile(next, { key: "hash" }))
  })
  createEffect(() => {
    const data = stashes.error ? undefined : stashes.latest
    const next =
      data?.directory === props.directory && data.authorityRevision === captureApiAuthority().revision
        ? data.items
        : undefined
    setStashStore("items", reconcile(next, { key: "oid" }))
  })
  const logItems = () => logStore.items
  const stashItems = () => stashStore.items
  const failed = () => (drawer() === "stash" ? stashes.error : log.error)
  const drawerBusy = () => (drawer() === "stash" ? stashes.loading : log.loading)
  const loading = () =>
    drawer() === "stash"
      ? stashes.loading && stashItems() === undefined
      : log.loading && logItems() === undefined
  createEffect(() => {
    const pending = pendingStashFocus()
    if (!pending) return
    if (drawer() !== "stash") {
      setPendingStashFocus(undefined)
      return
    }
    if (props.busy) return
    if (pending.mode !== "save") {
      if (stashes.loading) return
      const items = stashItems()
      if (items === undefined) return
      if (pending.mode === "remove") {
        const removed = !items.some((entry) => entry.oid === pending.targetOid)
        if (!removed && props.revision <= pending.beforeRevision) return
      } else if (props.revision <= pending.beforeRevision) {
        return
      }
    }
    setPendingStashFocus(undefined)
    if (focusFrame) window.cancelAnimationFrame(focusFrame)
    focusFrame = window.requestAnimationFrame(() => {
      focusFrame = 0
      if (disposed || drawer() !== "stash") return
      const active = document.activeElement
      if (active && active !== document.body && active.isConnected && drawersRef?.contains(active) === false) return
      if (pending.mode === "save") {
        if (stashInputRef?.isConnected && !stashInputRef.disabled) {
          stashInputRef.focus({ preventScroll: true })
          return
        }
      }
      if (pending.mode === "apply" && pending.targetOid) {
        const appliedAction = drawersRef?.querySelector<HTMLButtonElement>(
          `[data-ui="git-stash-record"][data-stash-oid="${CSS.escape(pending.targetOid)}"] button[data-stash-op="apply"]:not(:disabled)`,
        )
        if (appliedAction?.isConnected) {
          appliedAction.focus({ preventScroll: true })
          return
        }
      }
      const rows = Array.from(drawersRef?.querySelectorAll<HTMLElement>('[data-ui="git-stash-record"]') ?? [])
      if (rows.length > 0) {
        const nextRow = rows[Math.min(Math.max(0, pending.rowIndex), rows.length - 1)]
        const nextAction = nextRow?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        if (nextAction?.isConnected) {
          nextAction.focus({ preventScroll: true })
          return
        }
      }
      if (stashInputRef?.isConnected && !stashInputRef.disabled) {
        stashInputRef.focus({ preventScroll: true })
      }
    })
  })
  const retryActiveDrawer = () => {
    if (drawerBusy() || props.busy) return
    if (drawer() === "stash") void refetchStashes()
    else if (drawer() === "history") void refetchLog()
  }

  return (
    <div
      ref={drawersRef}
      class="git-drawers"
      onKeyDown={(event) => {
        if (!drawer() || event.defaultPrevented || !isPlainEscapeKey(event)) return
        event.preventDefault()
        event.stopPropagation()
        if (props.busy) return
        if (drawer() === "stash" && event.target === stashInputRef && message()) {
          setMessage("")
          return
        }
        closeDrawerAndRestoreFocus()
      }}
    >
      <div class="git-drawer-tabs">
        <For each={["history", "stash"] as const}>
          {(kind) => (
            <Button
              ref={(element) => {
                triggerRefs[kind] = element
              }}
              type="button"
              size="sm"
              variant="ghost"
              tone="neutral"
              data-ui={kind === "history" ? "git-log-section" : "git-stash-section"}
              aria-expanded={drawer() === kind}
              onClick={() => toggleDrawer(kind)}
            >
              <Icon name={drawer() === kind ? "chevron-down" : "chevron"} size="compact" />
              {t(kind === "history" ? "git_review.history" : "git_review.stash")}
            </Button>
          )}
        </For>
      </div>
      <Show when={drawer()}>
        <div class="git-drawer-content">
          <Show when={drawer() === "stash"}>
            <form
              class="git-form"
              onKeyDown={(event) => {
                guardNativeFormEnter(event)
              }}
              onSubmit={async (event) => {
                event.preventDefault()
                if (!canSave()) return
                const beforeRevision = props.revision
                const active = document.activeElement
                const ownedFocus = Boolean(active && drawersRef?.contains(active))
                if (
                  await props.run((dir) =>
                    pushVcsStash(dir, { message: message().trim(), includeUntracked: include() }),
                  ) &&
                  !disposed
                ) {
                  setMessage("")
                  if (ownedFocus && drawer() === "stash") {
                    setPendingStashFocus({ rowIndex: 0, mode: "save", beforeRevision })
                  }
                }
              }}
            >
              <input
                ref={stashInputRef}
                class="dock-input"
                data-ui="git-stash-message"
                autocomplete="off"
                disabled={props.busy}
                aria-label={t("git_review.message")}
                placeholder={t("git_review.message")}
                value={message()}
                onInput={(event) => setMessage(event.currentTarget.value)}
              />
              <Checkbox data-ui="git-stash-include" checked={include()} disabled={props.busy} onChange={setInclude}>
                {t("git_review.include")}
              </Checkbox>
              <Button
                type="submit"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="git-stash-save"
                disabled={!canSave()}
                aria-busy={props.busy || undefined}
              >
                {t("git_review.save")}
              </Button>
            </form>
          </Show>
          <Show
            when={!failed() && !loading()}
            fallback={
              <Show when={failed()} fallback={<p class="empty-hint">{t("common.loading")}</p>}>
                {(error) => (
                  <Feedback
                    tone="error"
                    data-ui="git-drawer-error"
                    details={formatErrorDetails(error())}
                    actions={
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        data-ui="git-drawer-retry"
                        aria-disabled={props.busy || drawerBusy() || undefined}
                        aria-busy={drawerBusy() || undefined}
                        onClick={retryActiveDrawer}
                      >
                        <Icon name={drawerBusy() ? "loading" : "refresh"} size="compact" />
                        {t(drawerBusy() ? "common.retrying" : "common.retry")}
                      </Button>
                    }
                  >
                    {t("diff.load_failed")}
                  </Feedback>
                )}
              </Show>
            }
          >
            <Show
              when={drawer() === "history"}
              fallback={
                <For each={stashItems()} fallback={<p class="empty-hint">{t("git_review.no_stash")}</p>}>
                  {(stash, stashIndex) => (
                    <div class="git-record" data-ui="git-stash-record" data-stash-oid={stash.oid}>
                      <strong>{stash.ref} · {stash.oid.slice(0, 10)}</strong> {stash.message}
                      <div class="git-form">
                        <time>{date(stash.date)}</time>
                        <For each={["apply", "pop", "drop"] as const}>
                          {(op) => (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              tone={op === "drop" ? "danger" : "neutral"}
                              data-stash-op={op}
                              aria-disabled={props.busy || undefined}
                              aria-busy={props.busy || undefined}
                              onClick={(event) => {
                                if (props.busy) return
                                const rowIndex = stashIndex()
                                const targetOid = stash.oid
                                const beforeRevision = props.revision
                                const opener = event.currentTarget
                                void props
                                  .run(
                                    (dir) =>
                                      op === "drop"
                                        ? dropVcsStash(dir, { ref: stash.ref, expectedOid: stash.oid })
                                        : applyVcsStash(dir, { ref: stash.ref, expectedOid: stash.oid, pop: op === "pop" }),
                                    op === "apply"
                                      ? undefined
                                      : {
                                          label: t("git_review." + op),
                                          message: t("git_review.confirm_" + op, {
                                            ref: `${stash.ref} · ${stash.oid.slice(0, 10)}`,
                                            message: stash.message,
                                          }),
                                          opener,
                                          tone: op === "drop" ? "danger" : undefined,
                                        },
                                  )
                                  .then((ok) => {
                                    if (!disposed && drawer() === "stash" && (ok || op === "apply")) {
                                      setPendingStashFocus({
                                        rowIndex,
                                        targetOid,
                                        mode: op === "apply" ? "apply" : "remove",
                                        beforeRevision,
                                      })
                                    }
                                  })
                              }}
                            >
                              {t("git_review." + op)}
                            </Button>
                          )}
                        </For>
                      </div>
                    </div>
                  )}
                </For>
              }
            >
              <For each={logItems()} fallback={<p class="empty-hint">{t("git_review.no_history")}</p>}>
                {(entry) => (
                  <button type="button" class="git-record" data-commit={entry.hash} disabled={props.busy}
                    aria-pressed={props.selectedCommit === entry.hash}
                    onClick={() => props.onSelectCommit(props.selectedCommit === entry.hash ? undefined : entry.hash)}>
                    <code title={entry.hash}>{entry.shortHash}</code> {entry.subject}
                    <For each={entry.refs}>{(ref) => <span class="git-ref">{ref}</span>}</For>
                    <span class="git-record-author">
                      <span title={entry.email}>{entry.author}</span> · <time>{date(entry.date)}</time>
                    </span>
                  </button>
                )}
              </For>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  )
}

export function GitCommitReview(props: { directory: string; revision: string; onClose: () => void }) {
  const controller = new AbortController()
  let containerRef: HTMLDivElement | undefined
  onCleanup(() => controller.abort())
  const [review, { refetch }] = createResource(() => loadCommitReview(props.directory, props.revision, controller.signal))
  const handleClose = () => {
    const active = document.activeElement
    const hadFocus = Boolean(containerRef && active && containerRef.contains(active))
    const revision = props.revision
    const panel = containerRef?.closest<HTMLElement>(".right-dock-panel") ?? document
    props.onClose()
    if (!hadFocus) return
    window.requestAnimationFrame(() => {
      const current = document.activeElement
      if (current && current !== document.body && current.isConnected) return
      const record = panel.querySelector<HTMLButtonElement>(
        `button.git-record[data-commit="${CSS.escape(revision)}"]:not(:disabled)`,
      )
      if (record?.isConnected) {
        record.focus({ preventScroll: true })
        return
      }
      const historyToggle = panel.querySelector<HTMLButtonElement>('[data-ui="git-log-section"]:not(:disabled)')
      if (historyToggle?.isConnected) historyToggle.focus({ preventScroll: true })
    })
  }
  const groups = createMemo(() => {
    const comparison = review()
    return comparison ? commitReviewToChangeGroups(props.directory, comparison) : []
  })
  return (
    <div ref={containerRef} class="file-changes-view git-commit-review" data-ui="git-commit-review">
      <div class="git-form">
        <Button type="button" variant="outline" size="sm" tone="neutral" onClick={handleClose}>
          <Icon name="close" size="compact" />
          {t("common.close")} · {t("chat.git.commit")}
        </Button>
        <Show when={!review.error && review()?.base}>
          {parent => <code title={parent()}>{parent().slice(0, 12)} →</code>}
        </Show>
        <code title={props.revision}>{props.revision.slice(0, 12)}</code>
      </div>
      <Show when={!review.loading} fallback={<p class="empty-hint" role="status">{t("diff.loading")}</p>}>
        <Show when={review.error}>
          <Feedback tone="error" details={formatErrorDetails(review.error)} actions={
            <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => void refetch()}>
              {t("common.retry")}
            </Button>
          }>{t("diff.load_failed")}</Feedback>
        </Show>
        <Show when={!review.error && review()}>
          {comparison => (
            <Show
              when={groups().length > 0}
              fallback={
                <div class="changes-summary" role="status">
                  <span>{t("section.files")} · {comparison().files.toLocaleString(localeTag())}</span>
                  <span class="changes-total">
                    <ChangeLineStats additions={comparison().additions} deletions={comparison().deletions} labelled aggregate />
                  </span>
                </div>
              }
            >
              <FileChangesView
                groups={groups()}
                directory={props.directory}
                scopeKey={`commit:${props.directory}:${props.revision}`}
                emptyMessage={t("diff.empty_unchanged")}
                groupsSettled={!review.loading}
              />
            </Show>
          )}
        </Show>
      </Show>
    </div>
  )
}
