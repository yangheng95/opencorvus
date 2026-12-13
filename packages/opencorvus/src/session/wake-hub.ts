import { Bus } from "@/bus"
import { subscribeControlLeaseRelease } from "@/engine/control-lease"
import { SessionControl } from "./control"
import { SessionEventLog } from "./event-log"
import { SessionInbox } from "./inbox"
import { Message } from "./message"
import { SessionRuntimeContractStore } from "./runtime-contract"
import { SessionStatus } from "./status"

export type SessionWakeSource =
  | "event_log"
  | "control"
  | "inbox"
  | "runtime_contract"
  | "status"
  | "message_updated"
  | "control_lease_release"
  | "external_db"

export type SessionWakeNotification =
  | { source: "message_updated"; message: Message.Info }
  | { source: Exclude<SessionWakeSource, "message_updated"> }

/**
 * Single authoritative multi-source wake coordinator for session Standby
 * waiting, peer-owner observation, and cursor-resumable `HarnessPort` streams.
 *
 * Guarantees idempotent listener teardown, race-free check-after-subscribe,
 * bounded deadline re-arming, and abort cleanup across all session wake paths.
 */
export namespace SessionWakeHub {
  export function subscribeExternalDatabase(listener: () => void): () => void {
    return SessionEventLog.subscribeExternalDatabaseWake(listener)
  }

  export function subscribe(input: {
    sessionID: string
    sources: readonly SessionWakeSource[]
    ignoredControlID?: string
    onWake: (notification: SessionWakeNotification) => void
  }): () => void {
    const unsubscribers: Array<() => void> = []
    const requested = new Set(input.sources)

    if (requested.has("event_log")) {
      unsubscribers.push(SessionEventLog.subscribeWake(input.sessionID, () => input.onWake({ source: "event_log" })))
    }
    if (requested.has("control")) {
      unsubscribers.push(SessionControl.subscribeWake(input.sessionID, () => input.onWake({ source: "control" })))
    }
    if (requested.has("inbox")) {
      unsubscribers.push(SessionInbox.subscribeWake(input.sessionID, () => input.onWake({ source: "inbox" })))
    }
    if (requested.has("runtime_contract")) {
      unsubscribers.push(
        SessionRuntimeContractStore.subscribeWake(input.sessionID, () => input.onWake({ source: "runtime_contract" })),
      )
    }
    if (requested.has("status")) {
      unsubscribers.push(
        Bus.subscribe(SessionStatus.Event.Status, (event) => {
          if (event.properties.sessionID === input.sessionID) {
            input.onWake({ source: "status" })
          }
        }),
      )
    }
    if (requested.has("message_updated")) {
      unsubscribers.push(
        Bus.subscribe(Message.Event.Updated, (event) => {
          if (event.properties.info.sessionID === input.sessionID) {
            input.onWake({ source: "message_updated", message: event.properties.info })
          }
        }),
      )
    }
    if (requested.has("control_lease_release") && input.ignoredControlID !== undefined) {
      unsubscribers.push(
        subscribeControlLeaseRelease("session_control", input.ignoredControlID, () =>
          input.onWake({ source: "control_lease_release" }),
        ),
      )
    }
    if (requested.has("external_db")) {
      unsubscribers.push(SessionEventLog.subscribeExternalDatabaseWake(() => input.onWake({ source: "external_db" })))
    }

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      for (const unsubscribe of unsubscribers) unsubscribe()
    }
  }

  /**
   * Wait until `isReady` returns true, `wakeAt` elapses, or `abort` fires.
   * Subscribes before the initial `isReady()` probe so concurrent mutations
   * committed while subscribing can never be missed.
   */
  export function waitUntil(input: {
    sessionID: string
    sources: readonly SessionWakeSource[]
    ignoredControlID?: string
    abort?: AbortSignal
    wakeAt?: number
    isReady: (notification?: SessionWakeNotification) => boolean
  }): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (input.abort?.aborted) {
        resolve()
        return
      }

      let settled = false
      let unsubscribe = () => {}
      let wakeTimer: ReturnType<typeof setTimeout> | undefined

      const onAbort = () => settle()
      const settle = (error?: unknown) => {
        if (settled) return
        settled = true
        unsubscribe()
        if (wakeTimer !== undefined) {
          clearTimeout(wakeTimer)
          wakeTimer = undefined
        }
        input.abort?.removeEventListener("abort", onAbort)
        if (error === undefined) resolve()
        else reject(error)
      }

      const check = (notification?: SessionWakeNotification) => {
        if (settled) return
        try {
          if (input.isReady(notification)) {
            settle()
          }
        } catch (error) {
          settle(error)
        }
      }

      unsubscribe = subscribe({
        sessionID: input.sessionID,
        sources: input.sources,
        ignoredControlID: input.ignoredControlID,
        onWake: check,
      })
      input.abort?.addEventListener("abort", onAbort, { once: true })

      const scheduleWakeDeadline = () => {
        if (settled || input.wakeAt === undefined) return
        const remaining = input.wakeAt - Date.now()
        if (remaining <= 0) {
          settle()
          return
        }
        wakeTimer = setTimeout(() => {
          wakeTimer = undefined
          if (Date.now() >= input.wakeAt!) settle()
          else scheduleWakeDeadline()
        }, remaining)
      }
      scheduleWakeDeadline()

      check()
    })
  }

  /**
   * Reusable edge-latched wake waiter for loop-driven observers (such as
   * waiting on a peer prompt owner). Any wake emitted between iterations is
   * latched so the next `waitNext()` returns immediately without losing edges.
   */
  export function createSignalWaiter(input: {
    sessionID: string
    sources: readonly SessionWakeSource[]
    ignoredControlID?: string
    fallbackIntervalMs?: number
  }): {
    waitNext(): Promise<void>
    dispose(): void
  } {
    let pendingWake = false
    let resolveWake: (() => void) | undefined
    const triggerWake = () => {
      if (resolveWake) {
        const wake = resolveWake
        resolveWake = undefined
        wake()
      } else {
        pendingWake = true
      }
    }
    const unsubscribe = subscribe({
      sessionID: input.sessionID,
      sources: input.sources,
      ignoredControlID: input.ignoredControlID,
      onWake: triggerWake,
    })

    return {
      waitNext() {
        if (pendingWake) {
          pendingWake = false
          return Promise.resolve()
        }
        return new Promise<void>((resolve) => {
          let settled = false
          let timer: ReturnType<typeof setTimeout> | undefined
          const finish = () => {
            if (settled) return
            settled = true
            if (timer !== undefined) clearTimeout(timer)
            if (resolveWake === finish) resolveWake = undefined
            resolve()
          }
          resolveWake = finish
          if (input.fallbackIntervalMs !== undefined && input.fallbackIntervalMs > 0) {
            timer = setTimeout(finish, input.fallbackIntervalMs)
          }
        })
      },
      dispose() {
        unsubscribe()
        if (resolveWake) {
          const wake = resolveWake
          resolveWake = undefined
          wake()
        }
      },
    }
  }
}
