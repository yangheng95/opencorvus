import { Show } from "solid-js"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

export function ComposerReferenceFeedback(props: { error?: string; loading?: boolean; onRetry?: () => void }) {
  return (
    <Show when={props.error}>
      {(error) => (
        <Feedback
          tone="error"
          details={error()}
          actions={
            <Show when={props.onRetry}>
              {(retry) => (
                <Button
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  type="button"
                  aria-disabled={props.loading || undefined}
                  aria-busy={props.loading || undefined}
                  onClick={() => {
                    if (!props.loading) retry()()
                  }}
                >
                  {t(props.loading ? "common.retrying" : "common.retry")}
                </Button>
              )}
            </Show>
          }
        >
          {t("chat.references.catalog_unavailable")}
        </Feedback>
      )}
    </Show>
  )
}
