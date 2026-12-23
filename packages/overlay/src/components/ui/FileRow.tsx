import { Show, type JSX } from "solid-js"
import { Icon, type IconName } from "./Icon"
import { ResolvedSlot } from "./ResolvedSlot"

export interface FileRowContentProps {
  name: JSX.Element
  icon: IconName
  detail?: JSX.Element
  prefix?: JSX.Element
  trailing?: JSX.Element
  expandable?: boolean
  expanded?: boolean
}

/**
 * Shared visual content for project files. Explorer owns tree interaction and
 * Review owns diff/listbox interaction; this primitive owns their one row
 * grammar so the same file cannot look like two unrelated controls.
 */
export function FileRowContent(props: FileRowContentProps): JSX.Element {
  return (
    <>
      <span class="oc-file-row__chevron" data-open={props.expanded ? "true" : "false"} aria-hidden="true">
        <Show when={props.expandable}>
          <Icon name="chevron" size="compact" />
        </Show>
      </span>
      <Icon name={props.icon} class="oc-file-row__icon" aria-hidden="true" />
      <span class="oc-file-row__copy">
        <ResolvedSlot slot={props.prefix}>
          {(content) => <span class="oc-file-row__prefix">{content()}</span>}
        </ResolvedSlot>
        <span class="oc-file-row__name">{props.name}</span>
        <ResolvedSlot slot={props.detail}>
          {(content) => <span class="oc-file-row__detail">{content()}</span>}
        </ResolvedSlot>
      </span>
      <ResolvedSlot slot={props.trailing}>
        {(content) => <span class="oc-file-row__trailing">{content()}</span>}
      </ResolvedSlot>
    </>
  )
}
