import { Show } from "solid-js"
import type { SubagentSessionIdentity as SessionIdentity } from "../utils/subagent-presentation"

export function SubagentSessionIdentity(props: { identity: SessionIdentity }) {
  const displayName = () => props.identity.memberName || props.identity.agentID
  const titleText = () => {
    const parts = [
      props.identity.memberName,
      props.identity.capabilityLabel,
      props.identity.suffix ? props.identity.sessionID : undefined,
    ].filter(Boolean)
    return parts.length > 0 ? parts.join(" · ") : undefined
  }
  return (
    <span class="subagent-session-identity" title={titleText()}>
      <span class="subagent-session-identity__name">{displayName()}</span>
      <Show when={props.identity.capabilityLabel}>
        {(cap) => <span class="subagent-session-identity__capability">{cap()}</span>}
      </Show>
      <Show when={props.identity.suffix}>
        <span class="subagent-session-identity__suffix"> · {props.identity.suffix}</span>
      </Show>
    </span>
  )
}
