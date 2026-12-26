import { describe, expect, test } from "bun:test"
import {
  pickDialogInteraction,
  pruneDismissedInteractions,
  type DialogInteractionCandidate,
} from "../src/utils/interaction-dialog"

describe("interaction-dialog selection and dismissal pruning", () => {
  test("picks the oldest non-dismissed pending permission or question interaction", () => {
    const items: DialogInteractionCandidate[] = [
      { id: "q-2", type: "question", status: "pending", time: { created: 200 } },
      { id: "p-1", type: "permission", status: "pending", time: { created: 100 } },
      { id: "p-done", type: "permission", status: "answered", time: { created: 50 } },
    ]
    expect(pickDialogInteraction(items, new Set())?.id).toBe("p-1")
    expect(pickDialogInteraction(items, new Set(["p-1"]))?.id).toBe("q-2")
    expect(pickDialogInteraction(items, new Set(["p-1", "q-2"]))).toBeNull()
  })

  test("prunes settled or removed dismissed IDs even when no active dialog interaction remains", () => {
    const dismissed = new Set(["p-1", "q-2", "removed-3"])
    const settledOnly: DialogInteractionCandidate[] = [
      { id: "p-1", type: "permission", status: "answered", time: { created: 100 } },
      { id: "q-2", type: "question", status: "pending", time: { created: 200 } },
    ]

    const kept = pruneDismissedInteractions(dismissed, settledOnly)
    expect([...kept]).toEqual(["q-2"])
    expect(pruneDismissedInteractions(kept, settledOnly)).toBe(kept)

    const cleared = pruneDismissedInteractions(kept, [
      { id: "q-2", type: "question", status: "answered", time: { created: 200 } },
    ])
    expect(cleared.size).toBe(0)
  })
})
