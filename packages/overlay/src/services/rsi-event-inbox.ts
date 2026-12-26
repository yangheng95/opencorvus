import { createSignal } from "solid-js"
import { ApiError, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { apiPrincipal } from "./api-state"
import { openBrowserRecord, type BrowserRecord } from "./browser-record-storage"
import { fetchRsiEvents, type RsiEvent, type RsiEventPage } from "./rsi-genome"
import { AppLog } from "../utils/log"

interface Inbox {
  cursor: number
  items: RsiEvent[]
  gap?: { from: number; to: number; recovery: NonNullable<RsiEventPage["recovery"]> }
}
const empty = (): Inbox => ({ cursor: 0, items: [] })
const [inbox, setInbox] = createSignal(empty())
const [revision, setRevision] = createSignal(0)
export const rsiInbox = inbox
export const rsiRevision = revision
const [gatewayInstance, setGatewayInstance] = createSignal<string>()
export const rsiGatewayInstance = gatewayInstance
const [rsiSyncError, setSyncError] = createSignal(false)
export { rsiSyncError }
export const pinned = (e: RsiEvent) =>
  e.kind === "breaker" || e.kind === "stage" || e.kind === "supersede" || e.reasonCode === "quote_overrun"

export function groupedEvents(items: RsiEvent[]) {
  const groups: RsiEvent[][] = []
  const byProjectBucket = new Map<string, Map<number, { group: RsiEvent[]; order: number }>>()
  const windowMs = 60_000
  for (const e of items) {
    if (pinned(e)) continue
    const projectID = e.scope.projectID
    const small = Boolean(projectID) && e.kind === "activate" && (e.effectiveTier ?? 4) <= 2
    let matched: { group: RsiEvent[]; order: number } | undefined
    const bucket = Math.floor(e.createdAt / windowMs)
    if (small && projectID) {
      const buckets = byProjectBucket.get(projectID)
      if (buckets) {
        for (const key of [bucket - 1, bucket, bucket + 1]) {
          const entry = buckets.get(key)
          const first = entry?.group[0]
          if (!entry || !first) continue
          if (Math.abs(e.createdAt - first.createdAt) <= windowMs && (!matched || entry.order < matched.order)) {
            matched = entry
          }
        }
      }
    }
    if (matched) {
      matched.group.push(e)
    } else {
      const created = [e]
      const order = groups.length
      groups.push(created)
      if (small && projectID) {
        let buckets = byProjectBucket.get(projectID)
        if (!buckets) {
          buckets = new Map()
          byProjectBucket.set(projectID, buckets)
        }
        buckets.set(bucket, { group: created, order })
      }
    }
  }
  return groups.sort((a, b) => b.at(-1)!.seq - a.at(-1)!.seq)
}

const HISTORY_LIMIT = 256

function retainHistory(items: RsiEvent[]) {
  let remaining = HISTORY_LIMIT
  let start = items.length
  while (start > 0 && remaining > 0) {
    if (!pinned(items[--start]!)) remaining--
  }
  if (!start) return items
  const kept = items.slice(0, start).filter(pinned)
  return kept.length === start ? items : kept.concat(items.slice(start))
}

function consume(prior: Inbox, page: RsiEventPage, gap?: Inbox["gap"]) {
  let items = prior.items.slice()
  for (const e of page.events) {
    if (e.seq <= prior.cursor) continue
    if (e.operationID && e.kind !== "stage")
      items = items.filter((x) => x.kind !== "stage" || x.operationID !== e.operationID)
    if (pinned(e) || e.kind === "activate" || e.kind === "rollback") items.push(e)
  }
  if (page.recovery)
    items = items.filter((e) => e.kind !== "stage" || page.recovery!.some((s) => s.stagedOperationID === e.operationID))
  return { items: retainHistory(items), cursor: Math.max(prior.cursor, page.nextCursor), gap: gap ?? prior.gap }
}

export const RSI_INBOX_BROADCAST_CHANNEL = "opencorvus-rsi-inbox"

interface InboxBroadcastMessage {
  instance: string
  principal: string
  cursor: number
}

let active: ReturnType<typeof connect> | undefined
function connect(authority: ApiAuthority) {
  let record: BrowserRecord<Inbox> | undefined,
    instance = "",
    closed = false,
    busy = false,
    dirty = false,
    serial = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(RSI_INBOX_BROADCAST_CHANNEL) : undefined
  const current = () => !closed && isApiAuthorityCurrent(authority)
  function broadcast(cursor: number) {
    if (!channel || !instance || !current()) return
    try {
      const payload: InboxBroadcastMessage = {
        instance,
        principal: apiPrincipal(),
        cursor,
      }
      channel.postMessage(payload)
    } catch {
      // Ignore closed-channel errors during tab teardown.
    }
  }
  function syncInboxSignal(records: Inbox) {
    setInbox((prev) => {
      if (
        prev.cursor === records.cursor &&
        prev.gap?.to === records.gap?.to &&
        prev.items.length === records.items.length &&
        prev.items.every((e, i) => records.items[i]?.seq === e.seq)
      )
        return prev
      const existing = new Map(prev.items.map((item) => [item.seq, item]))
      return { ...records, items: records.items.map((item) => existing.get(item.seq) ?? item) }
    })
  }
  async function update(change: (prior: Inbox) => Inbox) {
    if (!record || !current()) return
    const seq = ++serial
    const { records } = await record.write((prior) => ({ records: current() ? change(prior) : prior, value: null }))
    if (current() && seq === serial) {
      syncInboxSignal(records)
      broadcast(records.cursor)
    }
  }
  async function pull() {
    const identity = instance || (await fetchRsiEvents(authority)).gatewayInstanceID
    if (!current()) return
    if (instance !== identity) {
      record?.close()
      record = undefined
      serial++
      setInbox(empty())
      const opened = await openBrowserRecord<Inbox>({
        name: JSON.stringify(["opencorvus-rsi", identity, apiPrincipal(), "all"]),
        store: "inbox",
        key: "feed",
        initialValue: empty,
      })
      if (!current()) {
        opened.close()
        return
      }
      instance = identity
      setGatewayInstance(identity)
      record = opened
    }
    const prior = await record!.read()
    if (!current()) return
    if (inbox().cursor !== prior.cursor) setRevision((n) => n + 1)
    if (retainHistory(prior.items) !== prior.items)
      await update((old) => ({ ...old, items: retainHistory(old.items) }))
    else syncInboxSignal(prior)
    let cursor = prior.cursor
    let gap: Inbox["gap"]
    while (current()) {
      let page: RsiEventPage
      try {
        page = await fetchRsiEvents(authority, cursor, !!gap)
      } catch (error) {
        const body =
          error instanceof ApiError
            ? (error.body as { error?: { code: string; retainedFrom: number; gap: { from: number; to: number } } })
            : null
        if (!(error instanceof ApiError && error.status === 410 && body?.error?.code === "event_cursor_expired"))
          throw error
        gap = { ...body.error.gap, recovery: [] }
        cursor = body.error.retainedFrom
        continue
      }
      if (page.gatewayInstanceID !== instance) {
        record?.close()
        record = undefined
        serial++
        instance = ""
        setGatewayInstance(page.gatewayInstanceID)
        setRevision((n) => n + 1)
        setInbox(empty())
        dirty = true
        return
      }
      if (gap) gap.recovery = page.recovery ?? []
      if (page.events.length || gap || page.nextCursor !== cursor || inbox().cursor !== prior.cursor)
        await update((old) => consume(old, page, gap))
      if (!current()) return
      if (page.events.length || gap) setRevision((n) => n + 1)
      gap = undefined
      cursor = page.nextCursor
      if (!page.hasMore) break
    }
  }
  let consecutiveSyncFailures = 0
  async function wake() {
    dirty = true
    if (busy || !current()) return
    busy = true
    clearTimeout(retry)
    try {
      while (dirty && current()) {
        dirty = false
        await pull()
      }
      if (current()) {
        consecutiveSyncFailures = 0
        setSyncError(false)
      }
    } catch (error) {
      if (current()) {
        consecutiveSyncFailures += 1
        setSyncError(true)
        const errorKind =
          error instanceof ApiError
            ? `HTTP ${error.status}`
            : error instanceof Error
              ? error.name
              : "unknown"
        const retryMs = Math.min(30_000, 4_000 * Math.pow(2, Math.max(0, consecutiveSyncFailures - 1)))
        AppLog.warn("rsi-events", "RSI evolution event synchronization interrupted", {
          phase: "pull",
          errorKind,
          attempt: consecutiveSyncFailures,
          retryMs,
        })
        retry = setTimeout(wake, retryMs)
      }
    } finally {
      busy = false
    }
  }
  const onPeerBroadcast = (event: MessageEvent<unknown>) => {
    if (!current() || !event.data || typeof event.data !== "object") return
    const payload = event.data as Partial<InboxBroadcastMessage>
    if (payload.principal !== apiPrincipal()) return
    if (instance && payload.instance && payload.instance !== instance) {
      void wake()
      return
    }
    if (!record) {
      void wake()
      return
    }
    void record
      .read()
      .then((stored) => {
        if (!current()) return
        if (inbox().cursor !== stored.cursor) setRevision((n) => n + 1)
        syncInboxSignal(stored)
        if (typeof payload.cursor === "number" && payload.cursor > stored.cursor) void wake()
      })
      .catch(() => {
        if (current()) void wake()
      })
  }
  channel?.addEventListener("message", onPeerBroadcast)
  window.addEventListener("focus", wake)
  return {
    wake,
    update,
    close() {
      closed = true
      clearTimeout(retry)
      channel?.removeEventListener("message", onPeerBroadcast)
      channel?.close()
      window.removeEventListener("focus", wake)
      record?.close()
    },
  }
}
export function bindInbox(authority: ApiAuthority) {
  active?.close()
  setGatewayInstance(undefined)
  active = connect(authority)
  void active.wake()
}
export function closeInbox() {
  active?.close()
  setGatewayInstance(undefined)
  active = undefined
  setInbox(empty())
  setSyncError(false)
}
export function wakeInbox() {
  void active?.wake()
}
export function dismissRsiEvents(events: RsiEvent[]) {
  void active
    ?.update((old) => ({ ...old, items: old.items.filter((item) => !events.some((e) => e.seq === item.seq)) }))
    .catch(() => setSyncError(true))
}
export function acknowledgeGap() {
  void active?.update((old) => ({ ...old, gap: undefined })).catch(() => setSyncError(true))
}
