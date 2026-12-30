import { describe, expect, test } from "bun:test"
import { collectObservedScrollChildren } from "../src/utils/dom-utils"
import { createVcsRefreshGate } from "../src/components/changes-read"

type FakeElement = {
  id: string
  display: string
  managed?: boolean
  children: FakeElement[]
  getAttribute: (name: string) => string | null
}

function fakeNode(id: string, display: string, children: FakeElement[] = [], managed = false): FakeElement {
  return {
    id,
    display,
    managed,
    children,
    getAttribute: (name) => (name === "data-follow-size" && managed ? "managed" : null),
  }
}

describe("Round 3 non-UI scroll observation and VCS refresh contracts", () => {
  test("R3-01: collectObservedScrollChildren unwraps nested display:contents wrappers to return layout-generating boxes", () => {
    const historyDisclosure = fakeNode("side-chat-history", "block")
    const turn1 = fakeNode("side-chat-turn-1", "block")
    const turn2 = fakeNode("side-chat-turn-2", "block")
    const virtualManaged = fakeNode("virtual-list", "block", [], true)
    const nestedContents = fakeNode("nested-scope", "contents", [turn1, turn2])
    const quotationScope = fakeNode("quotation-scope", "contents", [historyDisclosure, nestedContents, virtualManaged])
    const emptyState = fakeNode("empty-state", "flex")
    const scrollRoot = fakeNode("side-chat-scroll", "block", [quotationScope, emptyState])

    const observed = collectObservedScrollChildren(
      scrollRoot as unknown as Element,
      (el) => (el as unknown as FakeElement).display,
    )

    expect(observed.map((el) => (el as unknown as FakeElement).id)).toEqual([
      "side-chat-history",
      "side-chat-turn-1",
      "side-chat-turn-2",
      "empty-state",
    ])
  })

  test("R3-10: createVcsRefreshGate performs one authoritative mutation refresh and coalesces external SSE bursts", () => {
    let clock = 1000
    let mutating = true
    let refreshes = 0
    const timers = new Map<number, { due: number; fn: () => void }>()
    let nextHandle = 1

    const gate = createVcsRefreshGate({
      isMutating: () => mutating,
      onRefresh: () => {
        refreshes += 1
      },
      now: () => clock,
      schedule: (callback, delayMs) => {
        const handle = nextHandle++
        timers.set(handle, { due: clock + delayMs, fn: callback })
        return handle as unknown as ReturnType<typeof setTimeout>
      },
      cancel: (handle) => {
        timers.delete(handle as unknown as number)
      },
      echoWindowMs: 450,
      coalesceMs: 120,
    })

    const advanceTo = (targetMs: number) => {
      clock = targetMs
      for (const [handle, entry] of [...timers.entries()]) {
        if (entry.due <= clock) {
          timers.delete(handle)
          entry.fn()
        }
      }
    }

    // SSE arriving while write is in flight defers to the post-mutation authoritative refresh.
    gate.notifySseEvent()
    expect(refreshes).toBe(0)

    // Mutation settles and triggers exactly one synchronous authoritative refresh.
    mutating = false
    gate.refreshAfterMutation()
    expect(refreshes).toBe(1)

    // Watcher self-echo inside echo window merges into the authoritative refresh.
    clock = 1200
    gate.notifySseEvent()
    advanceTo(1400)
    expect(refreshes).toBe(1)

    // External multi-file SSE burst outside echo window coalesces to one clean refresh.
    clock = 1600
    gate.notifySseEvent()
    clock = 1640
    gate.notifySseEvent()
    clock = 1680
    gate.notifySseEvent()
    expect(refreshes).toBe(1)
    advanceTo(1720)
    expect(refreshes).toBe(2)

    gate.dispose()
  })
})
