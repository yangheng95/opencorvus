import { splitProps, type JSX } from "solid-js"
import { t } from "../../utils/i18n"
import { Disclosure } from "./Disclosure"
import { ResolvedSlot } from "./ResolvedSlot"

export interface FeedbackProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children" | "title"> {
  title?: JSX.Element
  children: JSX.Element
  details?: JSX.Element
  actions?: JSX.Element
  tone?: "neutral" | "info" | "success" | "warning" | "error"
  class?: string
}

/** Inline state feedback. Diagnostics retain their complete original content. */
export function Feedback(props: FeedbackProps): JSX.Element {
  const [local, rest] = splitProps(props, ["title", "children", "details", "actions", "tone", "class"])
  return (
    <div
      {...rest}
      class={local.class ? `oc-feedback ${local.class}` : "oc-feedback"}
      data-tone={local.tone ?? "neutral"}
      role={local.tone === "error" ? "alert" : "status"}
      aria-live="polite"
      aria-atomic="true"
    >
      <div class="oc-feedback__copy">
        <ResolvedSlot slot={local.title}>
          {(content) => <strong class="oc-feedback__title">{content()}</strong>}
        </ResolvedSlot>
        <div class="oc-feedback__body">{local.children}</div>
        <ResolvedSlot slot={local.details}>
          {(content) => (
            <Disclosure.Root class="oc-feedback__details">
              <Disclosure.Trigger indicatorPosition="end">{t("common.details")}</Disclosure.Trigger>
              <Disclosure.Content class="oc-feedback__diagnostic">{content()}</Disclosure.Content>
            </Disclosure.Root>
          )}
        </ResolvedSlot>
      </div>
      <ResolvedSlot slot={local.actions}>
        {(content) => <div class="oc-feedback__actions">{content()}</div>}
      </ResolvedSlot>
    </div>
  )
}
