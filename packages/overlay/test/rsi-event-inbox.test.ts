import { describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { RSI_INBOX_BROADCAST_CHANNEL, groupedEvents } from "../src/services/rsi-event-inbox"
import {
  canonicalMutationSignature,
  createRetryIdempotencyPool,
  shouldPreserveIdempotencyKeyOnError,
  type RsiEvent,
} from "../src/services/rsi-genome"

function makeEvent(seq: number, overrides: Partial<RsiEvent> = {}): RsiEvent {
  return {
    seq,
    kind: "activate",
    scope: { scope: "project", projectID: "alpha" },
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
        scope: { scope: "project", projectID: "beta" },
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

describe("W11 retry-safe RSI mutation idempotency & cross-tab channel", () => {
  test("canonicalizes object key order and isolates signatures across authority revisions and expected deployments", () => {
    const sigA = canonicalMutationSignature(1, "POST", "evolve", {
      mode: "evolve",
      expected: { revision: 4, activationID: "act-1", scopeKey: "global", commitSha: "factory" },
      targetModules: ["skill", "prompt"],
    })
    const sigB = canonicalMutationSignature(1, "POST", "evolve", {
      targetModules: ["skill", "prompt"],
      expected: { commitSha: "factory", scopeKey: "global", activationID: "act-1", revision: 4 },
      mode: "evolve",
    })
    const sigNewRev = canonicalMutationSignature(1, "POST", "evolve", {
      mode: "evolve",
      expected: { revision: 5, activationID: "act-2", scopeKey: "global", commitSha: "factory" },
      targetModules: ["skill", "prompt"],
    })
    const sigNewAuth = canonicalMutationSignature(2, "POST", "evolve", {
      mode: "evolve",
      expected: { revision: 4, activationID: "act-1", scopeKey: "global", commitSha: "factory" },
      targetModules: ["skill", "prompt"],
    })
    expect(sigA).toBe(sigB)
    expect(sigA === sigNewRev).toBe(false)
    expect(sigA === sigNewAuth).toBe(false)
  })

  test("preserves keys across transient failures, releases on settlement/4xx, expires after TTL, and bounds LRU size", () => {
    let seq = 0
    const pool = createRetryIdempotencyPool({ maxEntries: 2, ttlMs: 1_000, makeKey: () => `key-${++seq}` })
    const sig1 = canonicalMutationSignature(1, "POST", "evolve", { mode: "curate" })
    const sig2 = canonicalMutationSignature(1, "PATCH", "policy", { autoEvolveEnabled: true })
    const sig3 = canonicalMutationSignature(1, "POST", "rollback", { targetActivationID: "factory" })

    const k1 = pool.acquire(sig1, 100)
    expect(pool.acquire(sig1, 500)).toBe(k1) // retry within TTL reuses exact key
    expect(pool.acquire(sig1, 1_600)).toBe("key-2") // expired key rotates cleanly

    pool.release(sig1)
    expect(pool.acquire(sig1, 1_700)).toBe("key-3") // released after success/4xx gets fresh key

    // Bounded LRU evicts oldest entry past maxEntries
    pool.acquire(sig2, 1_800)
    pool.acquire(sig3, 1_900)
    expect(pool.size()).toBe(2)

    // Network/5xx errors preserve key; deterministic 4xx releases key
    expect(shouldPreserveIdempotencyKeyOnError(new TypeError("Failed to fetch"))).toBe(true)
    expect(shouldPreserveIdempotencyKeyOnError(new ApiError(503, "global/rsi/evolve", { message: "Service Unavailable" }, {}, "POST"))).toBe(true)
    expect(shouldPreserveIdempotencyKeyOnError(new ApiError(409, "global/rsi/evolve", { message: "Conflict" }, {}, "POST"))).toBe(false)
    expect(shouldPreserveIdempotencyKeyOnError(new ApiError(400, "global/rsi/evolve", { message: "Bad Request" }, {}, "POST"))).toBe(false)
    expect(RSI_INBOX_BROADCAST_CHANNEL).toBe("opencorvus-rsi-inbox")
  })
})
