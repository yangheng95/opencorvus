import { Show, type JSX } from "solid-js"
import { conversationDisclosureExpanded, setConversationDisclosureExpanded } from "../store/conversation-ui"
import { t } from "../utils/i18n"
import { delegatedContextScopeNoteKey, type ContextKind } from "../utils/message-origin"
import { pauseAutoScrollForReading } from "../utils/dom-utils"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

export function DelegatedContextDisclosure(props: { id: string; kind: ContextKind | "control" | "input"; children: JSX.Element }) {
  let section!: HTMLElement
  const expanded = () => conversationDisclosureExpanded(props.id)
  const scopeNoteKey = () => delegatedContextScopeNoteKey(props.kind)
  const label = () => t(
    props.kind === "compaction" ? "transcript.compaction_context"
      : props.kind === "automation" ? "transcript.automation_context"
      : props.kind === "control" ? "transcript.control_context"
      : props.kind === "input" ? "transcript.input_context" : "transcript.delegated_context",
  )
  return (
    <section ref={section} class="msg-delegated-context" data-expanded={expanded() ? "true" : "false"}>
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
          if (!expanded()) pauseAutoScrollForReading(event.currentTarget, section)
          setConversationDisclosureExpanded(props.id, !expanded())
        }}
      >
        <span class="msg-disclosure-leading msg-delegated-context__icon" aria-hidden="true">
          <Icon name={props.kind === "automation" ? "scheduled" : "git-branch"} size="compact" />
        </span>
        <span class="msg-delegated-context__label">{label()}</span>
        <span class="msg-disclosure-chevron" aria-hidden="true">
          <Icon name="chevron" size="compact" />
        </span>
      </Button>
      <Show when={expanded()}>
        <div class="msg-delegated-context__body">
          <Show when={scopeNoteKey()}>
            {(noteKey) => (
              <p class="msg-delegated-context__scope-note" data-ui="compaction-scope-note">
                {t(noteKey())}
              </p>
            )}
          </Show>
          {props.children}
        </div>
      </Show>
    </section>
  )
}
