import type { CardNode } from "../store/card-tree"

export interface DialogInteractionCandidate {
  id: string
  type?: string
  status?: string
  time?: {
    created?: number
  }
}

export function collectDialogInteractions(cards: Record<string, CardNode> | null | undefined): DialogInteractionCandidate[] {
  if (!cards || typeof cards !== "object") return []
  const byID = new Map<string, DialogInteractionCandidate>()
  for (const card of Object.values(cards)) {
    const parts = Array.isArray(card?.parts) ? card.parts : []
    for (const part of parts) {
      if (part?.type !== "interaction-question" && part?.type !== "interaction-permission") continue
      const interaction = part?.interaction
      const id = typeof interaction?.id === "string" ? interaction.id : ""
      if (!id || byID.has(id)) continue
      byID.set(id, interaction)
    }
  }
  return [...byID.values()]
}

export function pickDialogInteraction<T extends DialogInteractionCandidate>(
  interactions: readonly T[] | null | undefined,
  dismissed: ReadonlySet<string>,
): T | null {
  if (!Array.isArray(interactions)) return null
  const pending = interactions.filter(
    (it) => it?.status === "pending" && (it.type === "permission" || it.type === "question"),
  )
  if (pending.length === 0) return null
  const sorted = [...pending].sort((a, b) => {
    const aT = Number(a.time?.created ?? 0)
    const bT = Number(b.time?.created ?? 0)
    return aT - bT
  })
  for (const it of sorted) {
    if (!dismissed.has(it.id)) return it
  }
  return null
}

export function pruneDismissedInteractions<T extends DialogInteractionCandidate>(
  dismissed: ReadonlySet<string>,
  interactions: readonly T[] | null | undefined,
): ReadonlySet<string> {
  if (dismissed.size === 0) return dismissed
  const stillPending = new Set<string>()
  if (Array.isArray(interactions)) {
    for (const it of interactions) {
      if (it?.status === "pending" && dismissed.has(it.id)) stillPending.add(it.id)
    }
  }
  if (stillPending.size === dismissed.size) return dismissed
  return stillPending
}
