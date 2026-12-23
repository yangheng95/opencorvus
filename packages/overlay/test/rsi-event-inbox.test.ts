import { describe, expect, test } from "bun:test"
import { groupedEvents } from "../src/services/rsi-event-inbox"
import type { RsiEvent } from "../src/services/rsi-genome"

function makeEvent(seq: number, overrides: Partial<RsiEvent> = {}): RsiEvent {
  return {
    seq,
    kind: "activate",
    scope: { scope: "project", scopeKey: "project:alpha", projectID: "alpha" },
    effectiveTier: 1,
    operationID: `op-${seq}`,
    correlationID: `corr-${seq}`,
    commitSha: `sha-${seq}`,
    activationID: `act-${seq}`,
    reasonCode: "activated",
    title: `Event ${seq}`,
    summary: "",
    createdAt: 1_700_000_000_000 + seq * 1000,
    ...overrides,
  } as RsiEvent
}

describe("rsi-event-inbox groupedEvents", () => {
  test("groups small project activations within 60s buckets preserving earliest-group semantics across out-of-order inputs", () => {
    const base = 1_700_000_000_000
    const events: RsiEvent[] = [
      makeEvent(1, { createdAt: base + 10_000 }),
      makeEvent(2, { createdAt: base + 55_000 }), // within 60s of event 1 (same bucket or adjacent)
      makeEvent(3, { createdAt: base + 125_000 }), // new group (> 60s from event 1)
      makeEvent(4, { createdAt: base + 65_000 }), // out-of-order: 55s after event 1 AND 60s before event 3 -> matches earliest (event 1)
      makeEvent(5, {
        scope: { scope: "project", scopeKey: "project:beta", projectID: "beta" },
        createdAt: base + 15_000,
      }),
      makeEvent(6, { kind: "stage", createdAt: base + 12_000 }), // pinned -> excluded from unpinned groups
      makeEvent(7, { effectiveTier: 3, createdAt: base + 20_000 }), // tier > 2 -> standalone group
    ]

    const grouped = groupedEvents(events)
    expect(grouped.map((g) => g.map((e) => e.seq))).toEqual([[7], [5], [1, 2, 4], [3]])
  })

  test("groups thousands of spaced activations in linear time without merging distinct windows", () => {
    const base = 1_700_000_000_000
    const events: RsiEvent[] = []
    for (let i = 0; i < 1500; i++) {
      const windowStart = base + i * 120_000
      events.push(makeEvent(i * 2 + 1, { createdAt: windowStart }))
      events.push(makeEvent(i * 2 + 2, { createdAt: windowStart + 30_000 }))
    }

    const grouped = groupedEvents(events)
    expect(grouped.length).toBe(1500)
    expect(grouped[0]!.map((e) => e.seq)).toEqual([2999, 3000])
    expect(grouped.at(-1)!.map((e) => e.seq)).toEqual([1, 2])
  })
})
