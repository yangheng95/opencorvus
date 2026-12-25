import { awaitWithAbort } from "@/util/abort"
import { runErrorObject } from "../run-error"
import type { OpenCorvusClient, FilePartInput, OutputFormat } from "@opencorvus-ai/sdk"
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { local, t } from "../interactive/i18n"

export { enqueue } from "./inbox"

export type Policy = {
  preset?: "read-only" | "auto" | "full-access"
  permissionMode?: "ask" | "workspace_auto" | "full_access"
  sandbox?: "read-only" | "workspace-write" | "full-access"
}

export async function configure(sdk: OpenCorvusClient, sessionID: string, options: Policy, signal: AbortSignal) {
  if (!options.preset && !options.permissionMode && !options.sandbox) return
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
  ).catch((error) => {
    if (error.name === "SessionSecurityTransitionConflict") error.data.message = t("modeBusy")
    throw error
  })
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
  maxSteps?: number
  appendSystemPrompt?: string
  format?: OutputFormat
}

export function validateSubmission(command?: string, schema?: unknown) {
  if (command && schema)
    throw new Error(local("Cannot combine --command and --output-schema", "命名命令不能与 --output-schema 同时使用"))
}

export async function submit(sdk: OpenCorvusClient, input: Submission, signal: AbortSignal) {
  const { sessionID, messageID, agent, model, variant, text, files, command, format } = input
  validateSubmission(command, format)
  const common = {
    sessionID,
    messageID,
    agent,
    variant,
    maxSteps: input.maxSteps,
    appendSystemPrompt: input.appendSystemPrompt,
  }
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
  if (reply.info.role !== "assistant") throw new Error(t("noAssistant"))
  return { info: reply.info, parts: reply.parts }
}

export type Interruption =
  | { outcome: "accepted" | "already_settled" | "occurrence_changed" }
  | { outcome: "transport_failed" | "uncertain"; error: string }

export function interruptionMessage(result: Interruption) {
  switch (result.outcome) {
    case "accepted":
      return local("Interruption accepted", "已接受中断请求")
    case "already_settled":
      return local("The turn already ended", "该轮次已结束")
    case "occurrence_changed":
      return local("A different turn is active", "当前执行的是另一轮输入")
    case "uncertain":
      return local("Interruption settlement uncertain · ", "中断结果未确定 · ") + result.error
    case "transport_failed":
      return local("Interruption failed · ", "中断请求失败 · ") + result.error
  }
}

export async function interrupt(
  sdk: OpenCorvusClient,
  sessionID: string,
  expectedInputMessageID: string,
  signal = AbortSignal.timeout(10_000),
): Promise<Interruption> {
  try {
    const accepted = await runRequest(
      "session.abort",
      awaitWithAbort(sdk.session.abort({ sessionID, expectedInputMessageID }, { signal }), signal),
    )
    if (accepted) return { outcome: "accepted" }
    // Peer-aware activity distinguishes a settled input from a successor.
    const tree = await runRequest("session.conversation", awaitWithAbort(sdk.session.conversation({ sessionID }, { signal }), signal))
    return { outcome: tree.board.status === "active" ? "occurrence_changed" : "already_settled" }
  } catch (cause) {
    return { outcome: signal.aborted ? "uncertain" : "transport_failed", error: String(runErrorObject(cause).data.message) }
  }
}
