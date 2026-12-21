import type { Part } from "@opencorvus-ai/sdk"
import { localeTag, t } from "./i18n"
import {
  record,
  firstNonEmptyString,
  normalizeToolPartKind,
  parseToolInputValue,
  serializeToolField,
  normalizeToolStatus,
} from "./tool.values"

export function normalizeToolPartRecord(part: Part, previous?: unknown): Part
export function normalizeToolPartRecord(part: unknown, previous?: unknown): unknown
export function normalizeToolPartRecord(part: unknown, previous?: unknown): unknown {
  if (!record(part)) return part

  const kind = normalizeToolPartKind(part.type)
  if (!kind) return part

  const next = part
  const prev = record(previous) ? previous : {}
  const nextState = record(next.state) ? { ...next.state } : {}
  const prevState = record(prev.state) ? { ...prev.state } : {}
  const nextMeta = record(next.meta)
    ? next.meta
    : record(next.metadata)
      ? next.metadata
      : {}
  const prevMeta = record(prev.meta)
    ? prev.meta
    : record(prev.metadata)
      ? prev.metadata
      : {}

  const label =
    firstNonEmptyString(
      next.tool,
      next.toolName,
      next.name,
      nextMeta.tool_name,
      nextMeta.name,
      prev.tool,
      prev.toolName,
      prev.name,
      prevMeta.tool_name,
    ) || "tool"
  const callID = firstNonEmptyString(
    next.callID,
    next.toolUseID,
    next.tool_use_id,
    nextMeta.call_id,
    nextMeta.tool_use_id,
    prev.callID,
    prev.toolUseID,
    prev.tool_use_id,
    typeof next.id === "string" ? next.id : "",
  )

  const inputCandidate = nextState.input ?? next.input ?? next.arguments ?? next.args ?? prevState.input
  const outputCandidate = nextState.output ?? next.output ?? next.content ?? next.result ?? prevState.output
  const errorCandidate = nextState.error ?? next.error ?? next.stderr ?? prevState.error

  const input = inputCandidate === undefined ? undefined : parseToolInputValue(inputCandidate)
  const output = outputCandidate === undefined ? undefined : serializeToolField(outputCandidate)
  const error = errorCandidate === undefined ? undefined : serializeToolField(errorCandidate)

  let status =
    normalizeToolStatus(nextState.status) || normalizeToolStatus(next.status) || normalizeToolStatus(prevState.status)
  if (!status && kind === "tool_result") status = error ? "error" : "completed"
  if (!status && kind === "tool" && (output || error)) {
    status = error ? "error" : "completed"
  }

  const state: Record<string, unknown> = { ...prevState, ...nextState }
  if (input !== undefined) state.input = input
  if (output !== undefined) state.output = output
  if (error !== undefined) state.error = error
  if (status) state.status = status

  return {
    ...prev,
    ...next,
    type: "tool",
    tool: label,
    ...(callID ? { callID } : {}),
    state,
  }
}

export function toolInputProgress(label: string, chars = 0): string {
  if (!chars) return label
  return [label, t("tool.input_chars", { count: chars.toLocaleString(localeTag()) })].join(t("card.meta_separator"))
}
