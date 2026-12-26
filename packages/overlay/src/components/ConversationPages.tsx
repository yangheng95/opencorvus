import { Show } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import type { ConversationCursor } from "../services/conversation-history-path"

// Retain only the cursors for returning to newer pages, never their message trees.
export function ConversationPages(props: {
  path: readonly ConversationCursor[]
  older?: ConversationCursor
  busy: boolean
  change: (path: ConversationCursor[]) => void
}) {
  return <Show when={props.path.length || props.older}>
    <div class="conversation-delivery-pages">
      <Button
        type="button"
        variant="ghost"
        tone="neutral"
        size="mini"
        disabled={!props.path.length}
        aria-disabled={props.busy || undefined}
        aria-busy={props.busy || undefined}
        onClick={() => {
          if (!props.busy && props.path.length) props.change(props.path.slice(0, -1))
        }}
      >
        {t("artifact.file.previous")}
      </Button>
      <span>{(props.path.length + 1).toLocaleString(localeTag())}</span>
      <Button
        type="button"
        variant="ghost"
        tone="neutral"
        size="mini"
        disabled={!props.older}
        aria-disabled={props.busy || undefined}
        aria-busy={props.busy || undefined}
        onClick={() => {
          if (!props.busy && props.older) props.change([...props.path, props.older])
        }}
      >
        {t("artifact.file.next")}
      </Button>
    </div>
  </Show>
}
