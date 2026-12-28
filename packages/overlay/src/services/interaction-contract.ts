export interface InteractionQuestion {
  header?: string
  question?: string
  multiple?: boolean
  custom?: boolean
  options?: Array<{ value: string; label: string; description?: string; disabled?: boolean }>
}

export interface InteractionData {
  id: string
  type: string
  title?: string
  body?: string
  status: string
  response?: Record<string, unknown>
  sessionID?: string
  payload?: {
    mode?: string
    toolName?: string
    effectClass?: string
    scope?: Record<string, unknown>
    tool?: { messageID: string; callID: string }
    choices?: Array<PermissionDecision | "deny">
    questions?: InteractionQuestion[]
    activity_reconciliation?: {
      ingress_id: string
      request_id: string
      assistant_message_id: string
    }
    expiry?: { timeExpires: number }
    automatic?: {
      answers?: string[][]
      timeoutMs?: number
      timeExpires?: number
    }
  }
  replyEndpoint?: InteractionReplyEndpoint
  directory?: string
}

/** Both deadlines are absolute request facts. Only an automatic answer has a choice to announce. */
export function questionDeadline(interaction: InteractionData) {
  if (interaction.type !== "question") return
  const { expiry, automatic } = interaction.payload ?? {}
  const timeExpires = expiry ? expiry.timeExpires : automatic?.timeExpires
  if (timeExpires === undefined || !Number.isFinite(timeExpires)) return
  return expiry
    ? { kind: "expiry" as const, timeExpires }
    : { kind: "automatic" as const, timeExpires, answer: automatic?.answers?.[0]?.[0] }
}

export type InteractionReplyEndpoint = "interaction" | "question" | "permission"
export type InteractionReplyTarget = { id: string; directory: string }
export type PermissionDecision = "allow_once" | "allow_task" | "allow_project"
