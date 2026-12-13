import { isDeepStrictEqual } from "node:util"
import { Bus } from "@/bus"
import { BusPublicationDeliveryReceiptTable, BusPublicationOutboxTable, BusPublicationOwnerTable } from "@/bus/bus.sql"
import { subscribeControlLeaseRelease } from "@/engine/control-lease"
import { ProjectTable } from "@/project/project.sql"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Database, NotFoundError, and, desc, eq, gt, inArray, lte, sql } from "@/storage/db"
import { isSettledReplyToUserMessage } from "./completed-reply"
import { SessionControl } from "./control"
import { SessionEventLog } from "./event-log"
import { SessionInbox } from "./inbox"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { MessageTable, SessionPromptOwnerTable } from "./session.sql"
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
  /** Max signed 32-bit timer delay supported by Node.js/Bun `setTimeout` (~24.85d). */
  export const MAX_SETTIMEOUT_DELAY_MS = 2_147_483_647

  export function subscribeExternalDatabase(listener: () => void): () => void {
    return SessionEventLog.subscribeExternalDatabaseWake(listener)
  }

  /** A receipt is only an invalidation. The ledger watches assistant activity
   * across projects. Transcript subscribers stay scoped to a single generation. */
  export function createPeerMessageReader(scope: "assistant" | { projectID: string; projectGeneration: string }) {
    const receipt = BusPublicationDeliveryReceiptTable
    const publication = BusPublicationOutboxTable
    const owner = BusPublicationOwnerTable
    const row = sql<number>`${receipt}.rowid`
    const tip = () => Database.use((db) =>
      db.select({ position: row }).from(receipt).orderBy(desc(row)).limit(1).get()?.position ?? 0,
    )
    const epoch = Database.physicalConnectionEpoch()
    let position = tip()
    return (onExternalCommit?: () => void): Array<{ sessionID: string; messageID?: string | null }> => {
      if (Database.physicalConnectionEpoch() !== epoch) throw new Error("Session stream database changed")
      onExternalCommit?.()
      const end = tip()
      if (end === position) return []
      if (end < position) throw new Error("Session stream receipt cursor invalidated")
      const changes = Database.use((db) =>
        db.selectDistinct({
          sessionID: sql<string>`coalesce(json_extract(${publication.properties}, '$.info.sessionID'),
            json_extract(${publication.properties}, '$.part.sessionID'), json_extract(${publication.properties}, '$.sessionID'))`,
          messageID: scope === "assistant" ? sql<null>`null` : sql<string | null>`case
            when json_extract(${publication.properties}, '$.info.role') = 'assistant'
              then json_extract(${publication.properties}, '$.info.id')
            when json_extract(${publication.properties}, '$.part.type') = 'tool'
              then json_extract(${publication.properties}, '$.part.messageID')
            end`,
        })
          .from(receipt)
          // Keep the new receipt range outermost. Otherwise SQLite can
          // start with every historical publication in this Project.
          .crossJoin(publication)
          .innerJoin(owner, eq(owner.occurrence_id, receipt.occurrence_id))
          .where(and(
            gt(row, position), lte(row, end), Bus.peerDeliveryCondition(),
            eq(publication.occurrence_id, receipt.occurrence_id),
            scope === "assistant" ? and(
              eq(publication.event_type, Message.Event.Updated.type),
              sql`json_extract(${publication.properties}, '$.info.role') = 'assistant'`,
            ) : and(
              eq(publication.project_id, scope.projectID), eq(owner.project_generation, scope.projectGeneration),
              inArray(publication.event_type, [
                Message.Event.Updated.type, Message.Event.Removed.type,
                Message.Event.PartUpdated.type, Message.Event.PartRemoved.type,
              ]),
            ),
          )).all(),
      )
      position = end
      return scope === "assistant" ? changes.map(({ sessionID }) => ({ sessionID })) : changes
    }
  }

  type PeerConversation = {
    projectID: string
    projectGeneration: string
    ownsSession: (sessionID: string) => boolean
    onWake: () => void
    onMessage?: (info: Message.Assistant) => void
    onPart: (part: Message.Part) => void
    onExternalCommit?: () => void
    onError: (error: unknown) => void
  }

  // Streamed Parts are committed before their process-local publication. They
  // have no outbox receipt. Observe only open peer turns and publish each new
  // committed value once through the process-wide protocol bridge.
  function peerConversationReader({ projectID, projectGeneration, onPart }: PeerConversation) {
    const listeners = new Set<PeerConversation>()
    const readChanges = createPeerMessageReader({ projectID, projectGeneration })
    const local = currentRuntimeProcessOccurrence().occurrenceID
    let previous = new Map<string, Message.Part>()
    const check = () => {
      try {
        const changes = readChanges(() => {
          for (const listener of listeners) listener.onExternalCommit?.()
        })
        if (!listeners.size) return
        const subscribers = [...listeners]
        const refresh = new Set<string>()
        const updates = new Map<string, { info: Message.Assistant; publish: (info: Message.Assistant) => void }>()
        const current = Database.transaction((db) => {
          const parts = new Map<string, Message.Part>()
          // A tool step can finish between two wakes. Its Message is then
          // absent from the open turns but still belongs to the live stream.
          for (const change of changes) {
            const { sessionID } = change
            if (!sessionID || refresh.has(sessionID)) continue
            const publish = subscribers.find((listener) => listener.onMessage && listener.ownsSession(sessionID))?.onMessage
            if (!publish) continue
            if (!change.messageID) {
              refresh.add(sessionID)
              continue
            }
            let message: Message.WithParts
            try {
              message = MessageStore.getInTransaction(db, { sessionID, messageID: change.messageID })
            } catch (error) {
              if (!NotFoundError.isInstance(error as Error)) throw error
              refresh.add(sessionID)
              continue
            }
            const { info } = message
            if (info.role !== "assistant" || info.summary || info.error || isSettledReplyToUserMessage(message, info.parentID)) {
              refresh.add(sessionID)
              continue
            }
            updates.set(info.id, { info, publish })
            for (const part of message.parts) parts.set(part.id, part)
          }
          const turns = db.select({ sessionID: MessageTable.session_id, messageID: MessageTable.id })
            .from(SessionPromptOwnerTable)
            .innerJoin(ProjectTable, eq(ProjectTable.id, SessionPromptOwnerTable.project_id))
            .innerJoin(MessageTable, eq(MessageTable.session_id, SessionPromptOwnerTable.session_id))
            .where(and(
              eq(SessionPromptOwnerTable.project_id, projectID),
              eq(ProjectTable.generation, projectGeneration),
              sql`${SessionPromptOwnerTable.owner_occurrence_id} <> ${local}`,
              sql`json_extract(${MessageTable.data}, '$.role') = 'assistant' AND json_extract(${MessageTable.data}, '$.time.completed') IS NULL`,
            )).all()
          for (const turn of turns) {
            if (updates.has(turn.messageID) || !subscribers.some((listener) => listener.ownsSession(turn.sessionID))) continue
            for (const part of MessageStore.getInTransaction(db, turn).parts) parts.set(part.id, part)
          }
          return parts
        })
        const prior = previous
        previous = current
        for (const listener of listeners) {
          // Task replay cursors are process-local. Any receipt still expires
          // their retained live range, including intermediate tool results.
          if (changes.some(({ sessionID }) =>
            sessionID && (!listener.onMessage || refresh.has(sessionID)) && listener.ownsSession(sessionID)
          )) listener.onWake()
        }
        for (const { info, publish } of updates.values()) {
          if (!refresh.has(info.sessionID)) publish(info)
        }
        for (const [id, part] of current) {
          if (!isDeepStrictEqual(prior.get(id), part)) onPart(part)
        }
      } catch (error) {
        for (const listener of listeners) listener.onError(error)
      }
    }
    return { listeners, check, stop: subscribeExternalDatabase(check) }
  }

  const peerConversations = new Map<string, ReturnType<typeof peerConversationReader>>()

  export function subscribePeerConversation(input: PeerConversation) {
    const key = JSON.stringify([Database.physicalConnectionEpoch(), input.projectID, input.projectGeneration])
    const reader = peerConversations.get(key) ?? peerConversationReader(input)
    peerConversations.set(key, reader)
    reader.listeners.add(input)
    reader.check()
    return () => {
      if (!reader.listeners.delete(input) || reader.listeners.size) return
      reader.stop()
      peerConversations.delete(key)
    }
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
        }, Math.min(remaining, MAX_SETTIMEOUT_DELAY_MS))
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
    let disposed = false
    const waiters = new Set<() => void>()
    const drainWaiters = () => {
      const pending = [...waiters]
      waiters.clear()
      for (const wake of pending) wake()
    }
    const triggerWake = () => {
      if (waiters.size > 0) {
        drainWaiters()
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
        if (disposed) return Promise.resolve()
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
            waiters.delete(finish)
            resolve()
          }
          waiters.add(finish)
          if (input.fallbackIntervalMs !== undefined && input.fallbackIntervalMs > 0) {
            timer = setTimeout(finish, Math.min(input.fallbackIntervalMs, MAX_SETTIMEOUT_DELAY_MS))
          }
        })
      },
      dispose() {
        if (disposed) return
        disposed = true
        unsubscribe()
        drainWaiters()
      },
    }
  }
}
