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

/** A review is a selection of existing requests. It never grants a capability. */
export type PermissionReviewItem = { id: string; callID: string; scope: Record<string, unknown> }

export function permissionReviewItems(current: InteractionData, pending: readonly InteractionData[]): PermissionReviewItem[] {
  const owner = current.payload
  const key = owner?.scope?.grant_key
  if (!current.sessionID || !owner?.tool?.messageID || !owner.toolName || !owner.effectClass ||
    typeof key !== "string" || !key || !owner.scope?.grant_pattern) return []

  const items: PermissionReviewItem[] = []
  const calls = new Set<string>()
  for (const request of pending) {
    const payload = request.payload
    const scope = payload?.scope
    const tool = payload?.tool
    if (request.type !== "permission" || request.status !== "pending" || !request.id ||
      request.sessionID !== current.sessionID || request.directory?.trim() !== current.directory?.trim() ||
      (request.replyEndpoint ?? "interaction") !== (current.replyEndpoint ?? "interaction") ||
      !tool?.callID || tool.messageID !== owner.tool.messageID ||
      payload.toolName !== owner.toolName || payload.effectClass !== owner.effectClass || payload.mode !== owner.mode ||
      payload.activity_reconciliation || !payload.choices?.includes("allow_once") ||
      scope?.grant_key !== key || !scope.grant_pattern || scope.provider_kind !== owner.scope.provider_kind ||
      scope.provider_id !== owner.scope.provider_id || scope.provider_digest !== owner.scope.provider_digest) continue
    if (calls.has(tool.callID)) return []
    calls.add(tool.callID)
    items.push({ id: request.id, callID: tool.callID, scope })
  }
  return items.length > 1 && items.some(item => item.id === current.id && item.callID === owner.tool?.callID)
    ? items : []
}
