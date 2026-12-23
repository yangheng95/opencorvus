import { createResource, createSignal, For, Show } from "solid-js"
import { applyVcsStash, dropVcsStash, loadVcsLog, loadVcsStashes, pushVcsStash } from "../services/meta"
import { canSaveVcsStash } from "../services/vcs-commit-controller"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Checkbox } from "./ui/Checkbox"
import { Icon } from "./ui/Icon"

export type GitMutation = (
  write: (directory: string) => Promise<unknown>,
  confirm?: { label: string; message: string },
) => Promise<boolean>

export function GitDrawers(props: {
  directory: string
  revision: number
  run: GitMutation
  busy: boolean
  status?: readonly { untracked?: boolean }[]
}) {
  const [drawer, setDrawer] = createSignal<"history" | "stash">()
  const [message, setMessage] = createSignal("")
  const [include, setInclude] = createSignal(false)
  const triggerRefs: Partial<Record<"history" | "stash", HTMLButtonElement>> = {}
  let stashInputRef: HTMLInputElement | undefined
  const toggleDrawer = (kind: "history" | "stash") => {
    const next = drawer() === kind ? undefined : kind
    setDrawer(next)
    if (next === "stash") {
      window.requestAnimationFrame(() => {
        if (drawer() === "stash" && stashInputRef?.isConnected) stashInputRef.focus()
      })
    }
  }
  const closeDrawerAndRestoreFocus = () => {
    const active = drawer()
    if (!active) return
    setDrawer(undefined)
    window.requestAnimationFrame(() => {
      const target = triggerRefs[active]
      if (target?.isConnected && !target.disabled) target.focus()
    })
  }
  const canSave = () => !props.busy && canSaveVcsStash(props.status, include())
  const key = (kind: string) => drawer() === kind && JSON.stringify([props.directory, props.revision])
  const [log] = createResource(
    () => key("history"),
    async () => ({ directory: props.directory, items: await loadVcsLog(props.directory) }),
  )
  const [stashes] = createResource(
    () => key("stash"),
    async () => ({ directory: props.directory, items: await loadVcsStashes(props.directory) }),
  )
  const date = (stamp: string) =>
    new Date(stamp).toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" })
  const logItems = () => {
    const data = log.error ? undefined : log.latest
    return data?.directory === props.directory ? data.items : undefined
  }
  const stashItems = () => {
    const data = stashes.error ? undefined : stashes.latest
    return data?.directory === props.directory ? data.items : undefined
  }
  const failed = () => (drawer() === "stash" ? stashes.error : log.error)
  const loading = () =>
    drawer() === "stash"
      ? stashes.loading && stashItems() === undefined
      : log.loading && logItems() === undefined

  return (
    <div class="git-drawers">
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
        <div
          class="git-drawer-content"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return
            event.preventDefault()
            event.stopPropagation()
            closeDrawerAndRestoreFocus()
          }}
        >
          <Show when={drawer() === "stash"}>
            <form
              class="git-form"
              onSubmit={async (event) => {
                event.preventDefault()
                if (!canSave()) return
                if (
                  await props.run((dir) =>
                    pushVcsStash(dir, { message: message().trim(), includeUntracked: include() }),
                  )
                )
                  setMessage("")
              }}
            >
              <input
                ref={stashInputRef}
                class="dock-input"
                aria-label={t("git_review.message")}
                placeholder={t("git_review.message")}
                value={message()}
                onInput={(event) => setMessage(event.currentTarget.value)}
              />
              <Checkbox checked={include()} onChange={setInclude}>
                {t("git_review.include")}
              </Checkbox>
              <Button type="submit" variant="outline" size="sm" tone="neutral" disabled={!canSave()}>
                {t("git_review.save")}
              </Button>
            </form>
          </Show>
          <Show
            when={!failed() && !loading()}
            fallback={<p class="empty-hint">{t(failed() ? "diff.load_failed" : "common.loading")}</p>}
          >
            <Show
              when={drawer() === "history"}
              fallback={
                <For each={stashItems()} fallback={<p class="empty-hint">{t("git_review.no_stash")}</p>}>
                  {(stash) => (
                    <div class="git-record">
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
                              disabled={props.busy}
                              onClick={() =>
                                void props.run(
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
                                      },
                                )
                              }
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
                  <div class="git-record">
                    <code title={entry.hash}>{entry.shortHash}</code> {entry.subject}
                    <For each={entry.refs}>{(ref) => <span class="git-ref">{ref}</span>}</For>
                    <div>
                      <span title={entry.email}>{entry.author}</span> · <time>{date(entry.date)}</time>
                    </div>
                  </div>
                )}
              </For>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  )
}
