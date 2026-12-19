import { For, Show, createEffect, createSignal } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { revertRsiGeneration, type RsiOverviewResponse, type RsiPointerSummary } from "../../services/rsi-genome"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { Badge } from "../ui/Badge"

export default function RsiLineageView(props: {
  pointer: RsiPointerSummary
  lineage: RsiOverviewResponse["lineage"]
  compare: (commit: string, base: string) => void
  refresh: () => void
  focus?: string
}) {
  const [pending, setPending] = createSignal(false)
  const [message, setMessage] = createSignal<{ text: string; detail?: string; error?: boolean }>()
  createEffect(() => {
    props.pointer.scopeKey
    captureApiAuthority()
    setMessage()
  })
  const rows = () =>
    props.focus
      ? props.lineage.filter((a) => a.id === props.focus || a.id === props.pointer.deployment.activationID)
      : props.lineage
  async function revert(id: string) {
    const authority = captureApiAuthority(),
      target = props.pointer
    const current = () => isApiAuthorityCurrent(authority) && props.pointer.scopeKey === target.scopeKey
    setPending(true)
    setMessage()
    try {
      const op = await revertRsiGeneration({
        authority,
        scope: target.scope,
        projectID: target.projectID,
        expected: target.deployment,
        revertedActivationID: id,
        reason: t("rsi.lineage.reason", { id }),
      })
      if (current()) {
        setMessage({ text: t("rsi.lineage.submitted", { id: op.operationID }) })
        props.refresh()
      }
    } catch (error) {
      if (!current()) return
      const info =
        error instanceof ApiError
          ? (error.body as { error?: { code: string; affectedAssets?: string[]; subsequentActivations?: string[] } })
              ?.error
          : undefined
      setMessage({
        error: true,
        text:
          info?.code === "no_changes"
            ? t("rsi.reason.noChanges")
            : info?.code === "revert_dependency_conflict"
              ? t("rsi.lineage.conflict")
              : t("rsi.operation.refresh"),
        detail: [...(info?.affectedAssets ?? []), ...(info?.subsequentActivations ?? [])].join("\n"),
      })
      props.refresh()
    } finally {
      setPending(false)
    }
  }
  return (
    <section class="rsi-lineage-section" aria-label={t("rsi.lineage.title")}>
      <div class="rsi-subsection-head">
        <strong>{t("rsi.lineage.title")}</strong>
      </div>
      <Show when={message()}>
        {(m) => (
          <Feedback tone={m().error ? "error" : "info"} details={m().detail}>
            {m().text}
          </Feedback>
        )}
      </Show>
      <div class="rsi-lineage-list">
        <For each={rows()}>
          {(a) => (
            <div class="rsi-lineage-row">
              <div class="rsi-lineage-row__main">
                <div class="rsi-genome-item-title">
                  <code class="rsi-mono-pill" title={a.id}>
                    {a.id.slice(0, 8)}
                  </code>
                  <Show when={a.id === props.pointer.deployment.activationID}>
                    <Badge tone="ok">{t("rsi.generation.active")}</Badge>
                  </Show>
                  <code class="rsi-lineage-commit">
                    {a.priorCommit && a.priorCommit.slice(0, 8) + " → "}
                    {a.commitSha.slice(0, 8)}
                  </code>
                </div>
                <span class="rsi-genome-stat-meta">{new Date(a.time).toLocaleString(localeTag())}</span>
              </div>
              <div class="rsi-genome-item-actions">
                <Show when={a.priorCommit}>
                  {(base) => (
                    <Button size="sm" variant="ghost" tone="neutral" onClick={() => props.compare(a.commitSha, base())}>
                      {t("rsi.generation.view_diff")}
                    </Button>
                  )}
                </Show>
                <Show
                  when={a.priorID && a.priorCommit !== a.commitSha && a.id !== props.pointer.deployment.activationID}
                >
                  <Button
                    size="sm"
                    variant="outline"
                    tone="neutral"
                    disabled={pending()}
                    onClick={() => void revert(a.id)}
                  >
                    {t("rsi.lineage.revert")}
                  </Button>
                </Show>
              </div>
            </div>
          )}
        </For>
      </div>
    </section>
  )
}
