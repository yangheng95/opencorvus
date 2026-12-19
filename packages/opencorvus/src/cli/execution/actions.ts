import type { OpenCorvusClient, FilePartInput, OutputFormat } from "@opencorvus-ai/sdk"
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { t } from "../interactive/i18n"

export { enqueue } from "./inbox"

export type Policy = {
  preset?: "read-only" | "auto" | "full-access"
  permissionMode?: "ask" | "workspace_auto" | "full_access"
  sandbox?: "read-only" | "workspace-write" | "full-access"
}

export async function configure(sdk: OpenCorvusClient, sessionID: string, options: Policy, signal: AbortSignal) {
  if (!options.preset && !options.permissionMode && !options.sandbox) return
  // Security is evaluated on every tool invocation, including attached turns.
  const status = (await runRequest("session.status", sdk.session.status({}, { signal })))[sessionID]
  if (status?.type === "streaming" || status?.type === "retry") throw new Error(t("modeBusy"))
  return runRequest(
    "session.config.update",
    sdk.session.config.update(
      {
        sessionID,
        // A newly selected preset replaces prior explicit session fields unless
        // the caller supplies them together with this preset.
        ...(options.preset && { security_preset: options.preset, permission_mode: null, sandbox: null }),
        ...(options.permissionMode && { permission_mode: options.permissionMode }),
        ...(options.sandbox && { sandbox: { mode: options.sandbox } }),
      },
      { signal },
    ),
  )
}

export type Submission = {
  sessionID: string
  messageID: string
  text: string
  files: FilePartInput[]
  agent?: string
  model?: string
  variant?: string
  command?: string
  format?: OutputFormat
}

export async function submit(sdk: OpenCorvusClient, input: Submission, signal: AbortSignal) {
  const { sessionID, messageID, agent, model, variant, text, files, command, format } = input
  const common = { sessionID, messageID, agent, variant }
  if (command)
    return runRequest(
      "session.command",
      sdk.session.command(
        {
          ...common,
          command,
          arguments: text,
          model,
          parts: files.length ? files : undefined,
        },
        { signal },
      ),
    )
  const selection = model ? parseModelReference(model) : undefined
  const reply = await runRequest(
    "session.prompt",
    sdk.session.prompt(
      {
        ...common,
        model: selection,
        format,
        parts: text.trim() ? [...files, { type: "text", text }] : files,
      },
      { signal },
    ),
  )
  if (reply.info.role !== "assistant") throw new Error("Turn completed without an assistant reply")
  return { info: reply.info, parts: reply.parts }
}

export function interrupt(sdk: OpenCorvusClient, sessionID: string, clearInbox?: boolean) {
  return runRequest(
    "session.abort",
    sdk.session.abort(clearInbox === undefined ? { sessionID } : { sessionID, clearInbox }, {
      signal: AbortSignal.timeout(10000),
    }),
  )
}
