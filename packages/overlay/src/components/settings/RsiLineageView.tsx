import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { revertRsiGeneration, type RsiOverviewResponse, type RsiPointerSummary } from "../../services/rsi-genome"
import { localeTag, t } from "../../utils/i18n"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { RsiInfoIcon } from "./RsiInfoIcon"

export default function RsiLineageView(props: {
  pointer: RsiPointerSummary
  lineage: RsiOverviewResponse["lineage"]
  compare: (commit: string, base: string) => void
  refresh: () => void
  focus?: string
}) {
  const [revertingID, setRevertingID] = createSignal<string>()
  const pending = () => Boolean(revertingID())
  const [message, setMessage] = createSignal<{ text: string; detail?: string; error?: boolean }>()
  let mounted = true
  onCleanup(() => {
    mounted = false
  })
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
    if (pending()) return
    const authority = captureApiAuthority(),
      target = props.pointer
    const current = () => mounted && isApiAuthorityCurrent(authority) && props.pointer.scopeKey === target.scopeKey
    setRevertingID(id)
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
        setMessage({ text: t("rsi.lineage.submitted", { id: op.operationID.slice(0, 8) }) })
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
      if (mounted) setRevertingID()
    }
  }

  return (
    <section class="rsi-lineage-section" aria-label={t("rsi.lineage.title")}>
      <Show when={message()}>
        {(m) => (
          <Feedback tone={m().error ? "error" : "info"} details={m().detail}>
            {m().text}
          </Feedback>
        )}
      </Show>
      <div class="rsi-lineage-list">
        <For each={rows()}>
          {(a) => {
            const active = () => a.id === props.pointer.deployment.activationID
            return (
              <div class="rsi-lineage-row">
                <div class="rsi-lineage-row__main">
                  <div class="rsi-genome-item-title">
                    <span class="rsi-lineage-time">{new Date(a.time).toLocaleString(localeTag())}</span>
                    <Show when={active()}>
                      <Badge tone="ok" size="sm">
                        {t("rsi.generation.active")}
                      </Badge>
                    </Show>
                    <RsiInfoIcon
                      label={t("rsi.info.activation_details")}
                      heading={t("rsi.lineage.title")}
                      entries={[
                        { label: t("rsi.info.activation_id"), value: a.id.slice(0, 12), mono: true },
                        {
                          label: t("rsi.info.commit_change"),
                          value: a.priorCommit
                            ? `${a.priorCommit.slice(0, 8)} → ${a.commitSha.slice(0, 8)}`
                            : a.commitSha.slice(0, 8),
                          mono: true,
                        },
                      ]}
                    />
                  </div>
                </div>
                <div class="rsi-genome-item-actions">
                  <Show when={a.priorCommit}>
                    {(base) => (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        tone="neutral"
                        onClick={() => props.compare(a.commitSha, base())}
                      >
                        {t("rsi.generation.view_diff")}
                      </Button>
                    )}
                  </Show>
                  <Show when={a.priorID && a.priorCommit !== a.commitSha && !active()}>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      tone="neutral"
                      aria-disabled={pending() || undefined}
                      aria-busy={revertingID() === a.id || undefined}
                      onClick={() => {
                        if (!pending()) void revert(a.id)
                      }}
                    >
                      {t("rsi.lineage.revert")}
                    </Button>
                  </Show>
                </div>
              </div>
            )
          }}
        </For>
      </div>
    </section>
  )
}
