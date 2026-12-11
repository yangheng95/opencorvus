import { Show } from "solid-js"
import { t } from "../utils/i18n"
import { assistantFailureDisplay } from "../utils/assistant-error-display"
import { CardErrorReasonIndicator } from "./CardHeaderChrome"
import { Disclosure } from "./ui/Disclosure"

/** Render the original assistant failure beside the message that owns it. */
export function AssistantMessageFailure(props: {
  reason: string
  details?: string
  cardID?: string
  messageID?: string
  cancelled?: boolean
}) {
  const display = () => assistantFailureDisplay(props.reason, props.details)
  const diagnostic = () => props.cancelled
    ? [props.reason, props.details].filter(Boolean).join("\n\n")
    : props.details
  return (
    <div
      class="msg-tool-error msg-assistant-error"
      data-agent-error-card-id={props.cardID}
      data-agent-error-message-id={props.messageID}
      data-cancelled={props.cancelled ? "true" : undefined}
      role={props.cancelled ? "status" : "alert"}
    >
      <div class="msg-assistant-error__heading">
        <strong>{t(props.cancelled ? "card.cancelled_reason_title" : display().titleKey ?? "card.response_failed_title")}</strong>
        <Show when={props.messageID}>
          <CardErrorReasonIndicator reason={props.reason} details={props.details} cancelled={props.cancelled} />
        </Show>
      </div>
      <Show when={!props.cancelled}>
        <pre class="msg-assistant-error__reason" role="region" tabIndex={0}
          aria-label={t("card.error_reason_title")}>
          {display().reason}
        </pre>
      </Show>
      <Show when={diagnostic()}>
        {(details) => <>
          <div>{t(props.cancelled ? "card.cancelled_reason_hint" : "card.response_failed_hint")}</div>
          <Disclosure.Root class="msg-assistant-error__details" size="sm">
            <Disclosure.Trigger>{t(props.cancelled ? "common.details" : "card.error_reason_title")}</Disclosure.Trigger>
            <Disclosure.Content><pre>{details()}</pre></Disclosure.Content>
          </Disclosure.Root>
        </>}
      </Show>
    </div>
  )
}
