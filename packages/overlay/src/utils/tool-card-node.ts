import type { ToolPart } from "@opencorvus-ai/sdk"
import type { CardNode } from "./card-tree"
import { selectedConversationDirectory } from "../store/board"
import { describeToolPart, displayToolArguments, toolNameKey } from "./tool"
import { requireTimelineOrderKeyDomain } from "./timeline-order"

const TODO_CARD_TITLE_KEYS: Record<string, string> = {
  todo: "tool.card.todos",
  todoupdate: "tool.card.todos",
  updateplan: "tool.card.plan",
}

function positiveFiniteTimestamp(value: unknown): number | undefined {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : undefined
}

function requireNonEmptyString(value: unknown, label: string): string {
  const text = typeof value === "string" ? value.trim() : ""
  if (!text) throw new Error(`${label} missing`)
  return text
}

function requirePositiveFiniteTimestamp(value: unknown, label: string): number {
  const timestamp = positiveFiniteTimestamp(value)
  if (timestamp === undefined) throw new Error(`${label} missing positive timestamp`)
  return timestamp
}

/** Build a transient CardNode for a tool part so every tool shares the same card chrome. */
export function toolToCardNode(part: ToolPart): CardNode {
  const id = requireNonEmptyString(part?.id, "tool part id")
  const toolName = requireNonEmptyString(part?.tool, `tool part ${id} tool`)
  const state = part.state
  const status = describeToolPart(part)?.status
  const key = toolNameKey(toolName)
  const args = displayToolArguments(toolName, state?.input, state, selectedConversationDirectory())
  const title = TODO_CARD_TITLE_KEYS[key] || toolName
  const time = requirePositiveFiniteTimestamp(state?.time?.start, `tool part ${id} start time`)
  const end = state?.time && "end" in state.time ? state.time.end : undefined
  const timeCompleted = positiveFiniteTimestamp(end)
  if (end !== undefined && timeCompleted === undefined) {
    throw new Error(`tool part ${id} end time missing positive timestamp`)
  }
  if (timeCompleted !== undefined && timeCompleted <= time) {
    throw new Error(`tool part ${id} end time must be later than start time`)
  }
  const orderKey = requireTimelineOrderKeyDomain(part?.orderKey, `tool part ${id}`, "part")
  return {
    id,
    kind: "tool",
    stage: key,
    ...(status === "cancelled" ? { status: "completed" as const, terminalReason: "aborted" as const } : { status }),
    title,
    subtitle: args || undefined,
    parts: [],
    childIDs: [],
    toolPart: part,
    orderKey,
    time,
    ...(timeCompleted !== undefined ? { timeCompleted } : {}),
  }
}
