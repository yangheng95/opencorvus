import { createMemo, createSignal, Show } from "solid-js"
import type { InteractionData } from "../services/interaction-reply"
import type { PermissionReviewItem } from "../services/interaction-contract"
import { captureApiAuthority } from "../services/api"
import { currentTraceDirectory } from "../services/trace-directory"
import { pauseAutoScrollForReading } from "../utils/dom-utils"
import { t } from "../utils/i18n"
import { describePermissionGrantScope, permissionGrantScopeHint, permissionGrantScopeSummary, reusableGrantChoices } from "../utils/permission-grant-scope"
import { interactionResponseText, permissionRequestTitle } from "../utils/transcript"
import { Disclosure } from "./ui/Disclosure"
import { Icon } from "./ui/Icon"
import { PermissionOperation } from "./PermissionOperation"

/** Read the original Tool input and structured scope on approval and history surfaces. */
export function PermissionRequestContent(props: {
  interaction: InteractionData
  review?: readonly PermissionReviewItem[]
  compact?: boolean
  revealRegion?: () => HTMLElement | undefined
  onOperationReadyChange?: (ready: boolean) => void
}) {
  let rootElement: HTMLDivElement | undefined
  let detailsTrigger: HTMLElement | undefined
  let detailsContent: HTMLDivElement | undefined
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
  const grantScope = createMemo(() => describePermissionGrantScope(payload()?.scope))
  const offered = createMemo(() => reusableGrantChoices(payload()?.choices ?? []))
  const grantScopeHint = createMemo(() => permissionGrantScopeHint(payload()?.scope, offered()))
  const grantSummary = createMemo(() => permissionGrantScopeSummary(payload()?.scope))
  const scopeLabel = createMemo(() =>
    grantScope().broad ? t("permission.matching_scope") : t("permission.exact_scope"),
  )
  const scope = createMemo(() => JSON.stringify(props.review?.map(item => item.scope) ?? payload()?.scope, null, 2))
  const Operation = () => (
    <PermissionOperation
      source={{
        authority: captureApiAuthority(),
        sessionID: props.interaction.sessionID,
        directory: props.interaction.directory || currentTraceDirectory(),
        messageID: payload()?.tool?.messageID,
        callID: payload()?.tool?.callID,
        reviewCallIDs: props.review?.map(item => item.callID),
        toolName: payload()?.toolName,
        scope: payload()?.scope,
      }}
      onReadyChange={props.compact ? undefined : props.onOperationReadyChange}
    />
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
    <Disclosure.Content ref={detailsContent}>
      <Show when={props.compact && historyOpen()}>
        <p>{interactionResponseText(props.interaction)}</p>
        <Show when={grantSummary()}>{(summary) => <p>{summary()}</p>}</Show>
        <Operation />
      </Show>
      <pre tabIndex={0} aria-label={scopeLabel()}>
        {scope()}
      </pre>
    </Disclosure.Content>
  )
  const revealExpanded = (trigger: HTMLElement | undefined) => {
    if (!trigger) return
    pauseAutoScrollForReading(trigger, props.revealRegion?.() ?? rootElement)
    window.requestAnimationFrame(() => {
      detailsContent?.scrollIntoView({ block: "nearest" })
    })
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
            <p class="permission-request__hint">{t(props.review ? "permission.review_group_hint" : "permission.review_hint")}</p>
            <Show when={!props.review && grantScopeHint()}>
              {(hint) => (
                <p class="permission-request__hint" data-ui="permission-grant-scope-hint">
                  {hint()}
                </p>
              )}
            </Show>
            <Operation />
            <Disclosure.Root
              class="permission-request__details"
              data-ui="permission-technical-details"
              onOpenChange={(open) => {
                if (open) revealExpanded(detailsTrigger)
              }}
            >
              <Disclosure.Trigger ref={detailsTrigger}>{scopeLabel()}</Disclosure.Trigger>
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
            aria-label={[title(), label(), requestedMode(), scopeLabel()].filter(Boolean).join(" · ")}
          >
            <Heading />
          </Disclosure.Trigger>
          <DetailsContent />
        </Disclosure.Root>
      </Show>
    </div>
  )
}
