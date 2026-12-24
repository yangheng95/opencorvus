import { createMemo, createSignal, Show } from "solid-js"
import type { InteractionData } from "../services/interaction-reply"
import { captureApiAuthority } from "../services/api"
import { currentTraceDirectory } from "../services/trace-directory"
import { pauseAutoScrollForReading } from "../utils/dom-utils"
import { t } from "../utils/i18n"
import { interactionResponseText, permissionRequestTitle } from "../utils/transcript"
import { Disclosure } from "./ui/Disclosure"
import { Icon } from "./ui/Icon"
import { PermissionOperation } from "./PermissionOperation"

/** Read the original Tool input and structured scope on approval and history surfaces. */
export function PermissionRequestContent(props: {
  interaction: InteractionData
  compact?: boolean
  revealRegion?: () => HTMLElement | undefined
}) {
  let rootElement: HTMLDivElement | undefined
  let detailsTrigger: HTMLElement | undefined
  let compactTrigger: HTMLElement | undefined
  const payload = () => props.interaction.payload
  const heading = () => props.compact ? t("permission.history") : t("interaction.icon.permission")
  const title = () => permissionRequestTitle(payload()?.toolName, heading())
  const requestedMode = createMemo(() => {
    const mode = payload()?.mode
    if (mode !== "ask" && mode !== "workspace_auto" && mode !== "full_access") return
    return t("permission.mode_at_request", { mode: t(`permissions.mode_${mode}`) })
  })
  const effect = () => payload()?.effectClass ?? ""
  const label = createMemo(() => {
    switch (effect()) {
      case "read_local":
        return t("permission.effect.read_local")
      case "write_local":
        return t("permission.effect.write_local")
      case "process":
        return t("permission.effect.process")
      case "network_read":
        return t("permission.effect.network_read")
      case "external_effect":
        return t("permission.effect.external_effect")
      case "credential_release":
        return t("permission.effect.credential_release")
      case "destructive":
        return t("permission.effect.destructive")
      default:
        return effect()
    }
  })
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const scope = createMemo(() => JSON.stringify(payload()?.scope, null, 2))
  const Operation = () => (
    <PermissionOperation source={{
      authority: captureApiAuthority(),
      sessionID: props.interaction.sessionID,
      directory: props.interaction.directory || currentTraceDirectory(),
      messageID: payload()?.tool?.messageID,
      callID: payload()?.tool?.callID,
      toolName: payload()?.toolName,
      scope: payload()?.scope,
    }} />
  )
  const Heading = () => (
    <>
      <span class="interaction-card__icon" role="img" aria-label={heading()}>
        <Icon name="interaction-permission" size="medium" />
      </span>
      <span class="permission-request__title">{title()}</span>
      <span class="permission-request__effect">{label()}</span>
      <Show when={requestedMode()}>{(mode) => <span class="permission-request__mode">{mode()}</span>}</Show>
    </>
  )
  const DetailsContent = () => (
    <Disclosure.Content>
      <Show when={props.compact && historyOpen()}>
        <p>{interactionResponseText(props.interaction)}</p>
        <Operation />
      </Show>
      <pre tabIndex={0} aria-label={t("permission.exact_scope")}>
        {scope()}
      </pre>
    </Disclosure.Content>
  )
  const revealExpanded = (trigger: HTMLElement | undefined) => {
    if (!trigger) return
    pauseAutoScrollForReading(trigger, props.revealRegion?.() ?? rootElement)
  }
  return (
    <div ref={rootElement} class="permission-request" data-compact={props.compact ? "true" : undefined} data-effect={effect()}>
      <Show
        when={props.compact}
        fallback={
          <>
            <div class="permission-request__heading">
              <Heading />
            </div>
            <p class="permission-request__hint">{t("permission.review_hint")}</p>
            <Operation />
            <Disclosure.Root
              class="permission-request__details"
              onOpenChange={(open) => {
                if (open) revealExpanded(detailsTrigger)
              }}
            >
              <Disclosure.Trigger ref={detailsTrigger}>{t("permission.exact_scope")}</Disclosure.Trigger>
              <DetailsContent />
            </Disclosure.Root>
          </>
        }
      >
        <Disclosure.Root
          onOpenChange={(open) => {
            setHistoryOpen(open)
            if (open) revealExpanded(compactTrigger)
          }}
        >
          <Disclosure.Trigger
            ref={compactTrigger}
            class="permission-request__heading"
            aria-label={[title(), label(), requestedMode(), t("permission.exact_scope")].filter(Boolean).join(" · ")}
          >
            <Heading />
          </Disclosure.Trigger>
          <DetailsContent />
        </Disclosure.Root>
      </Show>
    </div>
  )
}
