import { createMemo, createResource, createSignal, Show } from "solid-js"
import type { InteractionData } from "./InteractionCard"
import type { Part } from "@opencorvus-ai/sdk"
import { apiJson, captureApiAuthority } from "../services/api"
import { directoryScopedPath } from "../services/task-path"
import { currentTraceDirectory } from "../services/trace-directory"
import { t } from "../utils/i18n"
import { permissionRequestTitle } from "../utils/transcript"
import { Disclosure } from "./ui/Disclosure"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

/** Read the original Tool input and structured scope on approval and history surfaces. */
export function PermissionRequestContent(props: { interaction: InteractionData; compact?: boolean }) {
  const payload = () => props.interaction.payload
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
  const [operation, { refetch }] = createResource(
    () => (!props.compact || historyOpen()) && {
      authority: captureApiAuthority(),
      sessionID: props.interaction.sessionID,
      directory: props.interaction.directory || currentTraceDirectory(),
      tool: payload()?.tool,
      toolName: payload()?.toolName,
    },
    async (source) => {
      const { sessionID, directory, tool } = source
      if (!sessionID || !directory || !tool) throw new Error("Missing original permission Tool identity")
      const message = await apiJson<{ info: { id: string; sessionID: string }; parts: Part[] }>(
        directoryScopedPath(
          `session/${encodeURIComponent(sessionID)}/message/${encodeURIComponent(tool.messageID)}`,
          directory,
        ),
        { authority: source.authority },
      )
      const matches = message.parts.filter((part) => part.type === "tool" && part.callID === tool.callID)
      const part = matches[0]
      if (message.info.id !== tool.messageID || message.info.sessionID !== sessionID || matches.length !== 1 ||
          part?.type !== "tool" || part.sessionID !== sessionID || part.messageID !== tool.messageID ||
          part.tool !== source.toolName) throw new Error("Permission Tool identity conflict")
      const input = part.state.input
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Missing original Tool input")
      const args = input as Record<string, unknown>
      if (source.toolName === "bash" && typeof args.command === "string") return args.command
      if (source.toolName === "apply_patch" && typeof args.patchText === "string") return args.patchText
      return JSON.stringify(input, null, 2)
    },
  )
  const scope = createMemo(() => JSON.stringify(payload()?.scope, null, 2))
  const Operation = () => (
    <div class="permission-request__operation">
      <div class="permission-request__label">{t("permission.requested_operation")}</div>
      <Show when={!operation.loading} fallback={<p role="status">{t("common.loading")}</p>}>
        <Show when={!operation.error} fallback={
          <Feedback tone="error" actions={<Button variant="outline" tone="neutral" size="mini" onClick={() => void refetch()}>{t("common.retry")}</Button>}>
            {t("permission.operation_unavailable")}
          </Feedback>
        }>
          <pre tabIndex={0} aria-label={t("permission.requested_operation")}>{operation()}</pre>
        </Show>
      </Show>
    </div>
  )
  const Heading = () => (
    <>
      <span class="interaction-card__icon" role="img" aria-label={t("interaction.icon.permission")}>
        <Icon name="interaction-permission" size="medium" />
      </span>
      <span class="permission-request__title">{permissionRequestTitle(payload()?.toolName)}</span>
      <span class="permission-request__effect">{label()}</span>
    </>
  )
  const DetailsContent = () => (
    <Disclosure.Content>
      <Show when={props.compact && historyOpen()}><Operation /></Show>
      <pre tabIndex={0} aria-label={t("permission.exact_scope")}>
        {scope()}
      </pre>
    </Disclosure.Content>
  )
  return (
    <div class="permission-request" data-compact={props.compact ? "true" : undefined} data-effect={effect()}>
      <Show
        when={props.compact}
        fallback={
          <>
            <div class="permission-request__heading">
              <Heading />
            </div>
            <p class="permission-request__hint">{t("permission.review_hint")}</p>
            <Operation />
            <Disclosure.Root class="permission-request__details">
              <Disclosure.Trigger>{t("permission.exact_scope")}</Disclosure.Trigger>
              <DetailsContent />
            </Disclosure.Root>
          </>
        }
      >
        <Disclosure.Root onOpenChange={setHistoryOpen}>
          <Disclosure.Trigger
            class="permission-request__heading"
            aria-label={`${permissionRequestTitle(payload()?.toolName)} · ${label()} · ${t("permission.exact_scope")}`}
          >
            <Heading />
          </Disclosure.Trigger>
          <DetailsContent />
        </Disclosure.Root>
      </Show>
    </div>
  )
}
