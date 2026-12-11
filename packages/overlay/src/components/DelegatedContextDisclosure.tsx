import { Show, type JSX } from "solid-js"
import { conversationDisclosureExpanded, setConversationDisclosureExpanded } from "../store/conversation-ui"
import { t } from "../utils/i18n"
import { pauseAutoScrollForReading } from "../utils/dom-utils"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

export function DelegatedContextDisclosure(props: { id: string; kind: "message" | "control" | "input" | "compaction"; children: JSX.Element }) {
  const expanded = () => conversationDisclosureExpanded(props.id)
  const label = () => t(
    props.kind === "compaction" ? "transcript.compaction_context"
      : props.kind === "control" ? "transcript.control_context"
      : props.kind === "input" ? "transcript.input_context" : "transcript.delegated_context",
  )
  return (
    <section class="msg-delegated-context" data-expanded={expanded() ? "true" : "false"}>
      <Button
        type="button"
        variant="ghost"
        size="mini"
        tone="neutral"
        data-chrome="context-disclosure"
        data-ui="delegated-context-toggle"
        aria-expanded={expanded()}
        aria-label={label()}
        onClick={(event) => {
          event.stopPropagation()
          if (!expanded()) pauseAutoScrollForReading(event.currentTarget)
          setConversationDisclosureExpanded(props.id, !expanded())
        }}
      >
        <span class="msg-disclosure-leading msg-delegated-context__icon" aria-hidden="true">
          <Show
            when={expanded()}
            fallback={
              <>
                <span class="msg-disclosure-leading__idle">
                  <Icon name="git-branch" size="compact" />
                </span>
                <span class="msg-disclosure-leading__hover">
                  <Icon name="chevron-down" size="compact" />
                </span>
              </>
            }
          >
            <Icon name="chevron-up" size="compact" />
          </Show>
        </span>
        <span class="msg-delegated-context__label">{label()}</span>
      </Button>
      <Show when={expanded()}>
        <div class="msg-delegated-context__body">{props.children}</div>
      </Show>
    </section>
  )
}
