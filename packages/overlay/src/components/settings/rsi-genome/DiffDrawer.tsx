import { createMemo, Show } from "solid-js"
import { formatErrorDetails } from "../../../services/diagnostics"
import { RsiInfoIcon } from "../RsiInfoIcon"
import { t } from "../../../utils/i18n"
import { Button } from "../../ui/Button"
import { Feedback } from "../../ui/Feedback"
import { handleInlineFormEscape } from "../inline-form-escape"
import { type GenomeModel } from "./controller"
import { shortSha } from "./presentation"

export function DiffDrawer(input: { model: GenomeModel }) {
  const { readyData, diffState, closeDiff } = input.model
  const diff = createMemo(() => {
    const state = diffState()
    return state.status === "ready" ? state.diff : undefined
  })
  const title = () => {
    const state = diffState()
    if (state.status === "idle") return
    const commit = state.status === "ready" ? state.diff.commitSha : state.commitSha
    return readyData()?.recentGenerations.find((gen) => gen.commitSha === commit)?.title
  }
  const error = createMemo(() => {
    const state = diffState()
    return state.status === "error" ? state : undefined
  })
  return (
    <div
      class="rsi-genome-drawer"
      data-ui="rsi-diff-viewer"
      tabIndex={-1}
      onKeyDown={(event) => handleInlineFormEscape(event, closeDiff)}
    >
      <div class="rsi-genome-drawer-head">
        <div class="rsi-genome-item-title">
          <strong>{title() || t("rsi.generation.diff_heading")}</strong>
          <Show when={diff()}>
            {(result) => (
              <RsiInfoIcon
                label={t("rsi.info.version_details")}
                entries={[
                  {
                    label: t("rsi.info.commit_change"),
                    value: `${shortSha(result().baseCommitSha)} → ${shortSha(result().commitSha)}`,
                    mono: true,
                  },
                ]}
              />
            )}
          </Show>
        </div>
        <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={closeDiff}>
          {t("common.close")}
        </Button>
      </div>
      <Show when={diffState().status === "loading"}>
        <Feedback>{t("rsi.generation.diff_loading")}</Feedback>
      </Show>
      <Show when={error()}>
        {(err) => (
          <Feedback tone="error" details={formatErrorDetails(err().error)}>
            {t("rsi.action_failed")}
          </Feedback>
        )}
      </Show>
      <Show when={diff()}>
        {(result) => (
          <pre class="rsi-genome-code-block">{result().diffText.trim() || t("rsi.generation.diff_empty")}</pre>
        )}
      </Show>
    </div>
  )
}
