import { isDeepStrictEqual } from "node:util"
import { Bus } from "@/bus"
import { GlobalBus } from "@/bus/global"
import { peerMessageReader } from "@/bus/peer-change"
import { subscribeControlLeaseRelease } from "@/engine/control-lease"
import { ProjectTable } from "@/project/project.sql"
import { Project } from "@/project/project"
import { ProtocolStore } from "@/protocol/store"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Database, NotFoundError, and, eq, sql } from "@/storage/db"
import { isSettledReplyToUserMessage } from "./completed-reply"
import { SessionEventLog } from "./event-log"
import { SessionInbox } from "./inbox"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { MessageTable, SessionPromptOwnerTable, unfinishedLocalAssistantSql } from "./session.sql"
import { SessionRuntimeContractStore } from "./runtime-contract"
import { SessionStatus } from "./status"

type SessionWakeSource =
  | "event_log"
  | "deleted"
  | "inbox"
  | "runtime_contract"
  | "status"
  | "message_updated"
  | "control_lease_release"
  | "external_db"

type SessionWakeNotification = { source: SessionWakeSource }

/**
 * Single authoritative multi-source wake coordinator for session Standby
 * waiting, peer-owner observation, and cursor-resumable `HarnessPort` streams.
 *
 * Guarantees idempotent listener teardown, race-free check-after-subscribe,
 * bounded deadline re-arming, and abort cleanup across all session wake paths.
 */
export namespace SessionWakeHub {
  export type IdleWait = {
    isReady: () => boolean
    finish: () => void
  }
  /** Recheck a peer that can exit without publishing a final database change. */
  export const PEER_LIVENESS_INTERVAL_MS = 250
  /** Max signed 32-bit timer delay supported by Node.js/Bun `setTimeout` (~24.85d). */
  export const MAX_SETTIMEOUT_DELAY_MS = 2_147_483_647

  export function subscribeExternalDatabase(listener: () => void): () => void {
    return SessionEventLog.subscribeExternalDatabaseWake(listener)
  }

  export const createPeerMessageReader = peerMessageReader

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
            if (info.role !== "assistant" || info.copySources || info.summary || info.error || isSettledReplyToUserMessage(message, info.parentID)) {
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
              unfinishedLocalAssistantSql(),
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
          // Task replay cursors are process-local. Any peer change expires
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

  type Subscription = {
    sessionID: string
    projectID?: string
    directory?: string
    sources: readonly SessionWakeSource[]
    waitingControlID?: string
  }

  export function subscribe(input: Subscription & {
    onWake: (notification: SessionWakeNotification) => void
  }): () => void {
    using subscriptions = new DisposableStack()
    const requested = new Set(input.sources)

    if (requested.has("event_log")) {
      subscriptions.defer(SessionEventLog.subscribeWake(input.sessionID, () => input.onWake({ source: "event_log" })))
    }
    if (requested.has("deleted")) {
      subscriptions.defer(ProtocolStore.subscribeEvents(
        () => input.onWake({ source: "deleted" }),
        { aggregate: "session", sessionID: input.sessionID, types: ["session.deleted"] },
      ))
      if (input.projectID) {
        const targetProjectID = input.projectID
        const onGlobalEvent = (event: import("@/bus/global").GlobalEvent) => {
          if (event.payload?.type !== "project.deleted") return
          const props = event.payload.properties as { id?: unknown } | undefined
          if (props?.id === targetProjectID) input.onWake({ source: "deleted" })
        }
        GlobalBus.on("event", onGlobalEvent)
        subscriptions.defer(() => GlobalBus.off("event", onGlobalEvent))
      }
    }
    if (requested.has("inbox")) {
      subscriptions.defer(SessionInbox.subscribeWake(input.sessionID, () => input.onWake({ source: "inbox" })))
    }
    if (requested.has("runtime_contract")) {
      subscriptions.defer(
        SessionRuntimeContractStore.subscribeWake(input.sessionID, () => input.onWake({ source: "runtime_contract" })),
      )
    }
    if (requested.has("status")) {
      if (input.directory) {
        const targetDirectory = input.directory
        const onStatus = (envelope: import("@/bus/global").GlobalEvent) => {
          const props = envelope.payload?.properties as { sessionID?: unknown } | undefined
          if (props?.sessionID === input.sessionID) {
            input.onWake({ source: "status" })
          }
        }
        GlobalBus.on("event", onStatus, {
          matches: (envelope) =>
            envelope.payload?.type === SessionStatus.Event.Status.type &&
            typeof envelope.directory === "string" &&
            (envelope.directory === targetDirectory || Project.samePath(envelope.directory, targetDirectory)),
        })
        subscriptions.defer(() => GlobalBus.off("event", onStatus))
      } else {
        subscriptions.defer(
          Bus.subscribe(SessionStatus.Event.Status, (event) => {
            if (event.properties.sessionID === input.sessionID) {
              input.onWake({ source: "status" })
            }
          }),
        )
      }
    }
    if (requested.has("message_updated")) {
      if (input.directory) {
        const targetDirectory = input.directory
        const onMessage = (envelope: import("@/bus/global").GlobalEvent) => {
          const props = envelope.payload?.properties as { info?: { sessionID?: unknown } } | undefined
          if (props?.info?.sessionID === input.sessionID) {
            input.onWake({ source: "message_updated" })
          }
        }
        GlobalBus.on("event", onMessage, {
          matches: (envelope) =>
            envelope.payload?.type === Message.Event.Updated.type &&
            typeof envelope.directory === "string" &&
            (envelope.directory === targetDirectory || Project.samePath(envelope.directory, targetDirectory)),
        })
        subscriptions.defer(() => GlobalBus.off("event", onMessage))
      } else {
        subscriptions.defer(
          Bus.subscribe(Message.Event.Updated, (event) => {
            if (event.properties.info.sessionID === input.sessionID) {
              input.onWake({ source: "message_updated" })
            }
          }),
        )
      }
    }
    if (requested.has("control_lease_release") && input.waitingControlID !== undefined) {
      subscriptions.defer(
        subscribeControlLeaseRelease("session_control", input.waitingControlID, () =>
          input.onWake({ source: "control_lease_release" }),
        ),
      )
    }
    if (requested.has("external_db")) {
      subscriptions.defer(SessionEventLog.subscribeExternalDatabaseWake(() => input.onWake({ source: "external_db" })))
    }

    const active = subscriptions.move()
    return () => active.dispose()
  }

  /**
   * Wait until `isReady` returns true, `wakeAt` elapses, or `abort` fires.
   * Subscribes before the initial `isReady()` probe so concurrent mutations
   * committed while subscribing can never be missed.
   */
  export function waitUntil(input: Subscription & {
    abort?: AbortSignal
    wakeAt?: number
    isReady: (notification?: SessionWakeNotification) => boolean
    onIdle?: (wait: IdleWait) => void
  }): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const signal = input.abort && AbortSignal.any([input.abort])
      if (signal?.aborted) {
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
        signal?.removeEventListener("abort", onAbort)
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

      unsubscribe = subscribe({ ...input, onWake: check })
      signal?.addEventListener("abort", onAbort, { once: true })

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
      try {
        if (!settled) input.onIdle?.({
          isReady: () => settled || input.isReady(),
          finish: () => settle(),
        })
      } catch (error) {
        settle(error)
      }
    })
  }

  /**
   * Reusable edge-latched wake waiter for loop-driven observers (such as
   * waiting on a peer prompt owner). Any wake emitted between iterations is
   * latched so the next `waitNext()` returns immediately without losing edges.
   */
  export function createSignalWaiter(input: Subscription & { fallbackIntervalMs?: number }): {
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
    const unsubscribe = subscribe({ ...input, onWake: triggerWake })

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
