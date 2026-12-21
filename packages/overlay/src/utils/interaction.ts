// ── Interaction → CardNode seed pipeline ──
//
// An interaction (permission / question) is a prompt the
// backend raised from inside a specific session. The overlay renders it as
// part of the conversation timeline by producing one or more "card seeds"
// that tree-writer.upsertInteractionCard turns into CardNodes — direct,
// no Message wrapper. Per project rule 22 (no duplicate message
// abstraction); the seed has only the shape upsertInteractionCard reads.
//
// Routing: an interaction whose `sessionID` matches a known agent card
// is "claimed" by that card; interactions without sessionID (or whose
// session has no card yet) are "unclaimed" and surfaced separately.

import type { TaskBoard } from "../store/board"
import type { QuestionInteraction } from "./question-interaction"
import type { PermissionInteraction } from "./permission-interaction"
import type { InteractionPart } from "./message-part"
import { requireTimelineOrderKeyDomain } from "./timeline-order"

export interface InteractionCardSeed {
  info: {
    id: string
    orderKey: string
    role: string
    time: { created: number }
  }
  parts: InteractionPart[]
}

export type Interaction = TaskBoard["interactions"][number] | QuestionInteraction | PermissionInteraction

function interactionTime(id: string, phase: string, time: unknown): number {
  if (typeof time !== "number" || !Number.isSafeInteger(time) || time <= 0)
    throw new TypeError(`interaction ${id} ${phase} history missing time`)
  return time
}

/** Convert one interaction into the card seed(s) that render it.
 *
 *  - Pending permission/question → one seed carrying an `interaction-*`
 *    part so <CardParts> dispatches to <InteractionCard>.
 *  - Resolved permission/question → canonical request/response parts, formatted
 *    by the mounted renderer so locale changes retain their original identities.
 *  Unsupported history contracts are explicit errors. */
export function interactionToCardSeeds(interaction: Interaction): InteractionCardSeed[] {
  const id = interaction?.id
  if (typeof id !== "string" || !id.trim() || id.trim() !== id)
    throw new TypeError("interaction history missing interaction identity")
  if (interaction.type !== "question" && interaction.type !== "permission")
    throw new TypeError(`interaction ${id} has unsupported history type ${String(interaction.type)}`)
  const requestTime = interactionTime(id, "request", interaction.time?.created)
  const orderKey = requireTimelineOrderKeyDomain(interaction.orderKey, `interaction ${id} orderKey`, "interaction")
  const seed = (phase: InteractionPart["phase"], key: string, created: number): InteractionCardSeed => ({
    info: {
      id: phase === "pending" ? `ctx:interaction:${id}` : `ctx:interaction:${id}:${phase}`,
      orderKey: key,
      role: "system",
      time: { created },
    },
    parts: [{ type: `interaction-${interaction.type}`, interaction, phase, orderKey: key }],
  })
  if (interaction.status === "pending") return [seed("pending", orderKey, requestTime)]
  if (interaction.status === "expired" && interaction.type === "question") {
    const origin = interaction.response?.origin
    if (origin !== "deadline" && origin !== "infrastructure")
      throw new TypeError(`question ${id} has unknown expiry origin ${String(origin)}`)
  } else if (interaction.status !== "answered" && interaction.status !== "rejected") {
    throw new TypeError(`interaction ${id} has unsupported history status ${interaction.status}`)
  }
  const responseKey = requireTimelineOrderKeyDomain(
    interaction.responseOrderKey, `interaction ${id} responseOrderKey`, "interaction",
  )
  const resolved = interactionTime(id, "response", interaction.time?.resolved)
  return [seed("request", orderKey, requestTime), seed("response", responseKey, resolved)]
}

/** Split a list of interactions into per-session buckets (for interactions
 *  whose `sessionID` is a known agent session) and an orphan list for the
 *  rest. `knownSessionIDs` comes from the projected conversation sessions. */
export function partitionInteractions(
  interactions: Interaction[] | null | undefined,
  knownSessionIDs: ReadonlySet<string>,
): { bySession: Map<string, Interaction[]>; orphan: Interaction[] } {
  const bySession = new Map<string, Interaction[]>()
  const orphan: Interaction[] = []
  if (!Array.isArray(interactions)) return { bySession, orphan }
  for (const it of interactions) {
    const sid = typeof it?.sessionID === "string" ? it.sessionID : ""
    if (sid && knownSessionIDs.has(sid)) {
      const list = bySession.get(sid)
      if (list) list.push(it)
      else bySession.set(sid, [it])
    } else {
      orphan.push(it)
    }
  }
  return { bySession, orphan }
}
