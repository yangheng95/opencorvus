import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { PollFailure, PollRetry } from "./poll-retry"
import { admitConversations } from "../adapter-lifecycle"
import { providerReceipt, providerFailure } from "../adapter"
import type { ChannelAdapter, IncomingMessage, MessageHandler } from "../adapter"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { base, deadline } from "./http"

type SyncResponse = {
  next_batch?: string
  rooms?: {
    join?: Record<
      string,
      {
        timeline?: {
          events?: Array<{
            event_id?: string
            type?: string
            sender?: string
            content?: {
              msgtype?: string
              body?: string
              [key: string]: unknown
            }
          }>
        }
      }
    >
  }
}

type UploadResponse = {
  content_uri?: string
}

export class MatrixAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", prepare: this.prepareImage.bind(this), send: this.uploadImage.bind(this) } as const
  readonly platform = "matrix"
  readonly durableIngress = true
  private handler?: MessageHandler
  private homeserver: string
  private token: string
  private readonly initialSince?: string
  private since?: string
  private readonly stateFile?: string
  private userId?: string
  private running = false
  private abortController?: AbortController
  private lifetime?: AbortSignal
  private failure?: (error: unknown) => void
  onFailure(handler: (error: unknown) => void) {
    this.failure = handler
  }

  private startPromise?: Promise<void>
  private loop?: Promise<void>

  constructor(opts: { homeserver: string; token: string; since?: string; stateFile?: string }) {
    this.homeserver = base(opts.homeserver)
    this.token = opts.token
    this.initialSince = opts.since
    this.since = opts.since
    this.stateFile = opts.stateFile
  }

  private accountStateFile(userId: string): string | undefined {
    if (!this.stateFile) return undefined
    const parsed = path.parse(this.stateFile)
    const ownerHash = createHash("sha256").update(`${this.homeserver}\0${userId}`).digest("hex").slice(0, 24)
    return path.join(parsed.dir, `${parsed.name}.${ownerHash}${parsed.ext || ".json"}`)
  }

  private async readCursorFile(file: string, userId: string): Promise<string | undefined> {
    try {
      const raw = await readFile(file, "utf8")
      const parsed = JSON.parse(raw) as { homeserver?: unknown; userId?: unknown; next_batch?: unknown }
      if (
        parsed.homeserver === this.homeserver &&
        parsed.userId === userId &&
        typeof parsed.next_batch === "string" &&
        parsed.next_batch.trim().length > 0
      ) {
        return parsed.next_batch
      }
    } catch {
      // Missing or unreadable state file falls back to the configured initial seed.
    }
    return undefined
  }

  private async loadPersistedCursor(userId: string): Promise<string | undefined> {
    if (!this.stateFile) return undefined
    const accountFile = this.accountStateFile(userId)
    if (accountFile) {
      const owned = await this.readCursorFile(accountFile, userId)
      if (owned) return owned
    }
    return this.readCursorFile(this.stateFile, userId)
  }

  private async persistCursor(userId: string, nextBatch: string, stopSignal: AbortSignal): Promise<void> {
    const targetFile = this.accountStateFile(userId)
    if (!targetFile || stopSignal.aborted || this.lifetime !== stopSignal || this.userId !== userId) return
    const dir = path.dirname(targetFile)
    const temp = `${targetFile}.${randomUUID()}.tmp`
    await mkdir(dir, { recursive: true })
    try {
      await writeFile(
        temp,
        JSON.stringify({ homeserver: this.homeserver, userId, next_batch: nextBatch }),
        "utf8",
      )
      if (stopSignal.aborted || this.lifetime !== stopSignal || this.userId !== userId) {
        await unlink(temp).catch(() => undefined)
        return
      }
      await rename(temp, targetFile)
    } catch (error) {
      await unlink(temp).catch(() => undefined)
      throw error
    }
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }

  async start(parent?: AbortSignal): Promise<void> {
    if (this.running) return
    if (this.startPromise) return this.startPromise
    const controller = new AbortController()
    this.abortController = controller
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
    this.lifetime = signal
    let startup!: Promise<void>
    startup = (async () => {
      try {
        const rawUserId = await this.whoami(signal)
        const userId = typeof rawUserId === "string" ? rawUserId.trim() : ""
        if (!userId) throw new Error("Matrix whoami failed: missing user_id")
        if (signal.aborted || this.abortController !== controller) return
        const persisted = await this.loadPersistedCursor(userId)
        if (signal.aborted || this.abortController !== controller) return
        this.userId = userId
        this.since = persisted ?? this.initialSince
        this.running = true
        this.loop = this.syncLoop(userId, signal).catch((error) => {
          if (!signal.aborted) {
            this.running = false
            this.failure?.(error)
          }
        })
        console.log("[Matrix] Sync loop started")
      } catch (err) {
        if (this.abortController === controller) this.abortController = undefined
        throw err
      }
    })().finally(() => {
      if (this.startPromise === startup) this.startPromise = undefined
    })
    this.startPromise = startup
    return startup
  }

  async stop(): Promise<void> {
    this.running = false
    this.abortController?.abort()
    this.abortController = undefined
    this.lifetime = undefined
    this.since = this.initialSince
    this.userId = undefined
    const startup = this.startPromise
    if (startup) await startup.catch(() => undefined)
    const loop = this.loop
    this.loop = undefined
    // Sync loop may reject when running flag becomes false — expected during shutdown
    if (loop) await loop.catch(() => undefined)
  }

  async sendMessage(channel: string, thread: string, text: string) {
    const result = await this.send(channel, {
      msgtype: "m.text",
      body: text,
      "m.relates_to": thread
        ? {
            "m.in_reply_to": {
              event_id: thread,
            },
          }
        : undefined,
    })
    return providerReceipt(result.event_id)
  }

  async startThread(channel: string, text: string): Promise<string> {
    const data = await this.send(channel, {
      msgtype: "m.text",
      body: text,
    })
    const id = data.event_id
    if (!id) throw new Error("matrix missing thread identity")
    return String(id)
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, imageBuffer, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const uploaded = await fetch(
      `${this.homeserver}/_matrix/media/v3/upload?filename=${encodeURIComponent(filename)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/octet-stream",
        },
        body: Uint8Array.from(imageBuffer),
        signal: deadline(30_000, this.lifetime),
      },
    )
    if (!uploaded.ok) throw await providerFailure(uploaded, "Matrix upload", true)
    const data = (await uploaded.json()) as UploadResponse
    if (!data.content_uri) throw new Error("Matrix upload failed: missing content_uri")

    return async () => {
      const result = await this.send(channel, {
        msgtype: "m.image",
        body: title ?? filename,
        url: data.content_uri,
        info: {
          size: imageBuffer.length,
        },
        "m.relates_to": thread
          ? {
              "m.in_reply_to": {
                event_id: thread,
              },
            }
          : undefined,
      })
      return providerReceipt(result.event_id)
    }
  }

  private async send(channel: string, payload: Record<string, unknown>) {
    const txn = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const res = await fetch(
      `${this.homeserver}/_matrix/client/v3/rooms/${encodeURIComponent(channel)}/send/m.room.message/${txn}`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: deadline(30_000, this.lifetime),
      },
    )
    if (!res.ok) throw await providerFailure(res, "Matrix send")
    return (await res.json()) as { event_id?: string }
  }

  private async syncLoop(userId: string, stopSignal: AbortSignal) {
    const retry = new PollRetry(stopSignal)
    while (this.running && !stopSignal.aborted) {
      const params = new URLSearchParams()
      params.set("timeout", "25000")
      params.set("filter", JSON.stringify({ room: { timeline: { limit: 50 } } }))
      if (this.since) params.set("since", this.since)

      const res = await fetch(`${this.homeserver}/_matrix/client/v3/sync?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${this.token}`,
        },
        signal: AbortSignal.any([stopSignal, AbortSignal.timeout(35_000)]),
      }).catch(() => undefined) // Network failure or shutdown abort → exit or retry
      if (!this.running || stopSignal.aborted) {
        await res?.body?.cancel?.().catch(() => undefined)
        break
      }
      if (!res || !res.ok) {
        await retry.wait(res ? new PollFailure(res) : undefined)
        continue
      }

      const data = (await res.json().catch(() => undefined)) as SyncResponse | undefined
      if (!data) {
        await retry.wait()
        continue
      }
      if (!this.handler) {
        await retry.wait()
        continue
      }
      const messages: IncomingMessage[] = []

      for (const [channel, room] of Object.entries(data.rooms?.join ?? {})) {
        if (!this.running || stopSignal.aborted) break
        for (const event of room.timeline?.events ?? []) {
          if (!this.running || stopSignal.aborted) break
          if (event.type !== "m.room.message") continue
          if (event.sender === this.userId) continue
          if (!event.event_id || !event.sender) continue
          const msgtype = event.content?.msgtype
          if (msgtype !== "m.text" && msgtype !== "m.notice") continue
          const text = (event.content?.body ?? "").trim()
          if (!text) continue
          const relates = event.content?.["m.relates_to"] as
            | {
                rel_type?: string
                event_id?: string
                "m.in_reply_to"?: {
                  event_id?: string
                }
              }
            | undefined
          const thread =
            (relates?.rel_type === "m.thread" ? relates.event_id : undefined) ??
            relates?.["m.in_reply_to"]?.event_id ??
            event.event_id
          messages.push({
            id: event.event_id,
            platform: this.platform,
            channel,
            thread,
            replyTo: event.event_id,
            user: event.sender,
            text,
          })
        }
      }
      const admitted = await admitConversations(messages, this.handler, stopSignal)
      if (!this.running || stopSignal.aborted) break
      if (!admitted) {
        await retry.wait()
        continue
      }
      retry.reset()
      if (data.next_batch && data.next_batch !== this.since) {
        this.since = data.next_batch
        await this.persistCursor(userId, data.next_batch, stopSignal).catch((error) => {
          console.warn("[Matrix] Failed to persist sync cursor:", error)
        })
      }
    }
  }

  private async whoami(stopSignal?: AbortSignal): Promise<string> {
    const timeout = AbortSignal.timeout(15_000)
    const signal = stopSignal ? AbortSignal.any([stopSignal, timeout]) : timeout
    const res = await fetch(`${this.homeserver}/_matrix/client/v3/account/whoami`, {
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      signal,
    })
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => undefined)
      throw new Error(`Matrix whoami failed: ${res.status}`)
    }
    const data: unknown = await res.json().catch(() => undefined)
    const userId = isRecord(data) && typeof data.user_id === "string" ? data.user_id.trim() : ""
    if (!userId) {
      throw new Error("Matrix whoami failed: missing user_id")
    }
    return userId
  }
}
