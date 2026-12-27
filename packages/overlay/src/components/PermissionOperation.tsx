import { createEffect, createMemo, createResource, onCleanup, Show } from "solid-js"
import type { Part } from "@opencorvus-ai/sdk"
import { apiJson, type ApiAuthority } from "../services/api"
import { directoryScopedPath } from "../services/task-path"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

export type PermissionOperationSource = {
  authority: ApiAuthority
  directory: string
  sessionID?: string | null
  messageID?: string | null
  callID?: string | null
  toolName?: string | null
  scope?: Record<string, unknown> | null
}

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === "AbortError"
}

/** Approval and retained history read the same original Tool input. */
export function PermissionOperation(props: {
  source: PermissionOperationSource
  onReadyChange?: (ready: boolean) => void
}) {
  const escalationReason = () => {
    const { scope, toolName } = props.source
    if (toolName !== "bash" || scope?.provider_kind !== "builtin") return
    const resource = scope.resource as Record<string, unknown> | undefined
    if (resource?.sandbox_permissions === "require_escalated" && typeof resource.justification === "string") {
      return resource.justification
    }
  }
  const requestKey = createMemo(() => {
    const { authority, directory, sessionID, messageID, callID, toolName } = props.source
    return JSON.stringify([authority.revision, directory, sessionID ?? "", messageID ?? "", callID ?? "", toolName ?? ""])
  })
  let activeRequest: AbortController | undefined
  onCleanup(() => activeRequest?.abort(new DOMException("Permission operation view unmounted", "AbortError")))
  const [operation, { refetch }] = createResource(
    requestKey,
    async (key) => {
      activeRequest?.abort(new DOMException("Permission operation read superseded", "AbortError"))
      const controller = new AbortController()
      activeRequest = controller
      const source = props.source
      const { sessionID, directory, messageID, callID } = source
      try {
        if (!sessionID || !directory || !messageID || !callID) throw new Error("Missing original permission Tool identity")
        const message = await apiJson<{ info: { id: string; sessionID: string }; parts: Part[] }>(
          directoryScopedPath(
            `session/${encodeURIComponent(sessionID)}/message/${encodeURIComponent(messageID)}`,
            directory,
          ),
          { authority: source.authority, signal: controller.signal },
        )
        const matches = message.parts.filter((part) => part.type === "tool" && part.callID === callID)
        const part = matches[0]
        if (message.info.id !== messageID || message.info.sessionID !== sessionID || matches.length !== 1 ||
            part?.type !== "tool" || part.sessionID !== sessionID || part.messageID !== messageID ||
            part.tool !== source.toolName) throw new Error("Permission Tool identity conflict")
        const input = part.state.input
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Missing original Tool input")
        const args = input as Record<string, unknown>
        const text = source.toolName === "bash" && typeof args.command === "string" ? args.command
          : source.toolName === "apply_patch" && typeof args.patchText === "string" ? args.patchText
          : JSON.stringify(input, null, 2)
        return { key, status: "ready" as const, text }
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return undefined
        return { key, status: "failed" as const, error }
      } finally {
        if (activeRequest === controller) activeRequest = undefined
      }
    },
  )
  // Never read `operation()` or `operation.latest` while `state === "pending"` — doing so
  // suspends ancestor `<Suspense>` boundaries (such as the settings page loader) and resets scroll/focus.
  const settled = () => operation.state === "ready" || operation.state === "refreshing"
  const accepted = () => (settled() && operation.latest?.key === requestKey() ? operation.latest : undefined)
  const pendingInitial = () => operation.state === "unresolved" || operation.state === "pending"
  createEffect(() => {
    props.onReadyChange?.(!pendingInitial() && accepted()?.status === "ready")
  })
  onCleanup(() => props.onReadyChange?.(false))
  return (
    <div class="permission-request__operation">
      <Show when={escalationReason()}>
        {(reason) => (
          <div class="permission-request__hint">
            <div class="permission-request__label">{t("permission.escalation_reason")}</div>
            <pre tabIndex={0} aria-label={t("permission.escalation_reason")}>{reason()}</pre>
          </div>
        )}
      </Show>
      <div class="permission-request__label">{t("permission.requested_operation")}</div>
      <Show when={!pendingInitial() || accepted()} fallback={<p role="status">{t("common.loading")}</p>}>
        <Show when={accepted()?.status === "ready"} fallback={
          <Feedback
            tone="error"
            actions={
              <Button
                type="button"
                variant="outline"
                tone="neutral"
                size="mini"
                aria-disabled={operation.loading || undefined}
                aria-busy={operation.loading || undefined}
                onClick={() => {
                  if (!operation.loading) void refetch()
                }}
              >
                {t("common.retry")}
              </Button>
            }
          >
            {t("permission.operation_unavailable")}
          </Feedback>
        }>
          <pre tabIndex={0} aria-label={t("permission.requested_operation")}>{accepted()?.text}</pre>
        </Show>
      </Show>
    </div>
  )
}
