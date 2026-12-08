import { createResource, Show } from "solid-js"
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
}

/** Approval and retained history read the same original Tool input. */
export function PermissionOperation(props: { source: PermissionOperationSource }) {
  const [operation, { refetch }] = createResource(
    () => props.source,
    async (source) => {
      const { sessionID, directory, messageID, callID } = source
      if (!sessionID || !directory || !messageID || !callID) throw new Error("Missing original permission Tool identity")
      const message = await apiJson<{ info: { id: string; sessionID: string }; parts: Part[] }>(
        directoryScopedPath(
          `session/${encodeURIComponent(sessionID)}/message/${encodeURIComponent(messageID)}`,
          directory,
        ),
        { authority: source.authority },
      )
      const matches = message.parts.filter((part) => part.type === "tool" && part.callID === callID)
      const part = matches[0]
      if (message.info.id !== messageID || message.info.sessionID !== sessionID || matches.length !== 1 ||
          part?.type !== "tool" || part.sessionID !== sessionID || part.messageID !== messageID ||
          part.tool !== source.toolName) throw new Error("Permission Tool identity conflict")
      const input = part.state.input
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Missing original Tool input")
      const args = input as Record<string, unknown>
      if (source.toolName === "bash" && typeof args.command === "string") return args.command
      if (source.toolName === "apply_patch" && typeof args.patchText === "string") return args.patchText
      return JSON.stringify(input, null, 2)
    },
  )
  return (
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
}
