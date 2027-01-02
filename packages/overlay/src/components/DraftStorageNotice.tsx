import { Match, Switch } from "solid-js"
import { draftPersistenceError, draftStorageUpgrade, reportDraftFailure, retryDraftPersistence } from "../services/composer-draft"
import { formatErrorDetails } from "../services/diagnostics"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

export function DraftStorageNotice() {
  return (
    <Switch>
      <Match when={draftStorageUpgrade()}>
        {phase => (
          <Feedback tone="warning"
            actions={phase() === "reload" && (
              <Button type="button" variant="outline" size="sm" tone="neutral"
                onClick={() => window.location.reload()}>{t("common.reload")}</Button>
            )}>
            {phase() === "saving" ? t("chat.draft_upgrade_saving")
              : phase() === "unsaved" ? t("chat.draft_upgrade_unsaved") : t("chat.draft_upgrade_reload")}
          </Feedback>
        )}
      </Match>
      <Match when={draftPersistenceError()}>
        {failure => (
          <Feedback tone="warning" details={formatErrorDetails(failure().cause)}
            actions={<Button type="button" variant="outline" size="sm" tone="neutral"
              onClick={() => void retryDraftPersistence().catch(reportDraftFailure)}>{t("common.retry")}</Button>}>
            {t("chat.draft_storage_failed")}
          </Feedback>
        )}
      </Match>
    </Switch>
  )
}
