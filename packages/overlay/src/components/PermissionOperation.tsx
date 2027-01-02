import { createEffect, createMemo, createResource, For, onCleanup, Show } from "solid-js"
import type { Part } from "@opencorvus-ai/sdk"
import { apiJson, type ApiAuthority } from "../services/api"
import { directoryScopedPath } from "../services/task-path"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

export type PermissionOperationSource = {
  authority: ApiAuthority
  directory: string
  sessionID?: string | null
  messageID?: string | null
  callID?: string | null
  reviewCallIDs?: readonly string[]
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
    const { authority, directory, sessionID, messageID, callID, toolName, reviewCallIDs } = props.source
    return JSON.stringify([authority.revision, directory, sessionID, messageID, callID, toolName, reviewCallIDs])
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
        if (message.info.id !== messageID || message.info.sessionID !== sessionID) throw new Error("Permission Message identity conflict")
        const calls = source.reviewCallIDs ?? [callID]
        const parts = Map.groupBy(message.parts.filter(part => part.type === "tool"), part => part.callID)
        const operations = calls.map(id => {
          const matches = parts.get(id)
          const part = matches?.[0]
          if (matches?.length !== 1 || !part || part.sessionID !== sessionID || part.messageID !== messageID ||
              part.tool !== source.toolName) throw new Error("Permission Tool identity conflict")
          const input = part.state.input
          if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Missing original Tool input")
          const args = input as Record<string, unknown>
          if (!source.reviewCallIDs && source.toolName === "bash" && typeof args.command === "string") return args.command
          if (!source.reviewCallIDs && source.toolName === "apply_patch" && typeof args.patchText === "string") return args.patchText
          return JSON.stringify(input, null, 2)
        })
        return { key, status: "ready" as const, operations }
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
          <For each={accepted()?.operations}>
            {(text, index) => {
              const label = () => props.source.reviewCallIDs
                ? t("permission.review_item", { number: (index() + 1).toLocaleString(localeTag()) })
                : t("permission.requested_operation")
              return (
                <div class="permission-request__input">
                  <div class="permission-request__label">{label()}</div>
                  <pre tabIndex={0} aria-label={label()}>{text}</pre>
                </div>
              )
            }}
          </For>
        </Show>
      </Show>
    </div>
  )
}
