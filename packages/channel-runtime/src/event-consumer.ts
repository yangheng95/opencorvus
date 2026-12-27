import type { OpenCorvusClient, Event } from "@opencorvus-ai/sdk"
import { renderToolFailureCause } from "@opencorvus-ai/transport-protocol"
import { deliveryDiagnostic, type ChannelAdapter } from "./adapter"
import type { SessionEntry } from "./contracts"
import { visionDiagnostic, type VisionPipeline } from "./vision"
import type { SessionCoordinator } from "./session-coordinator"
import type { SharedSession } from "./shared-session"
import type { ChannelRuntimeOptions } from "./contracts"
import { readStoredImage, type Delivery } from "./delivery"
import { deadline } from "./adapters/http"
import { formatToolStatus, isNativeTool } from "./message-formatter"

type EventMessageUpdated = Extract<Event, { type: "message.updated" }>
type EventMessagePartUpdated = Extract<Event, { type: "message.part.updated" }>
const mirrorCapacity = 256
type PendingMirror = {
  sessionID: string
  channel: string
  destinations?: SessionEntry[]
}

export class EventConsumer {
  private ready = false
  private replay?: Promise<void>
  private readonly pendingMirrors = new Map<string, PendingMirror>()
  private overflow?: { sessionID: string; first: string }
  private retired = false
  private readonly mirrorBindings = new Map<string, Promise<SessionEntry[]>>()

  constructor(
    private deps: {
      client: OpenCorvusClient
      signal: AbortSignal
      session: SessionCoordinator<SessionEntry>
      shared?: SharedSession
      wake: () => Promise<void>
      options: Readonly<ChannelRuntimeOptions>
      delivery: Delivery
      adapters: () => ChannelAdapter[]
      vision: () => VisionPipeline | undefined
    },
  ) {}

  retireMirror() {
    this.retired = true
    this.ready = false
    this.pendingMirrors.clear()
    this.overflow = undefined
    this.mirrorBindings.clear()
  }

  async reconcileShared(ready = false) {
    if (this.retired) return
    if (ready) this.ready = true
    const sessionID = this.deps.shared?.id
    if (
      !this.ready ||
      (!this.pendingMirrors.size && !this.overflow) ||
      !sessionID ||
      !this.deps.options.mirrorChannel ||
      !this.deps.adapters().some((adapter) => adapter.platform === "slack" && adapter.startThread)
    )
      return
    if (this.replay) return this.replay
    this.replay = this.replayShared(sessionID).finally(() => {
      this.replay = undefined
    })
    return this.replay
  }

  private async replayShared(sessionID: string) {
    const { data, error, response } = await this.deps.client.session.messages(
      { sessionID },
      { signal: deadline(30_000, this.deps.signal) },
    )
    if (error || !data)
      throw new Error(`Cannot read persisted shared messages (${response?.status ?? "transport error"})`)
    // Preserve the observed startup set in persisted order. Once the set is
    // full, one cursor represents the remaining suffix in the message store.
    const channel = this.deps.options.mirrorChannel
    if (!channel || this.retired) return
    const gap = this.overflow
    let suffix = false
    for (const { info, parts } of data) {
      this.deps.signal.throwIfAborted()
      if (this.retired || this.deps.shared?.id !== sessionID) return
      if (info.sessionID !== sessionID) continue
      if (gap?.sessionID === sessionID && gap.first === info.id) suffix = true
      if (!suffix && !this.pendingMirrors.has(info.id)) continue
      if (info.role === "assistant" && info.time.completed === undefined) continue
      if (suffix && !this.pendingMirrors.has(info.id)) {
        if (this.pendingMirrors.size >= mirrorCapacity) return
        this.pendingMirrors.set(info.id, { sessionID, channel })
        gap!.first = info.id
      }
      const empty =
        !(info.role === "assistant" && info.error) && !parts.some((part) => part.type === "text" && part.text.trim())
      await this.mirrorMessage(sessionID, info.id, true, empty)
      if (!this.findSessions(sessionID).length) return
    }
    if (suffix && this.overflow === gap) this.overflow = undefined
  }

  private rememberMirror(sessionID: string, messageID: string, channel: string) {
    const current = this.pendingMirrors.get(messageID)
    if (current?.sessionID === sessionID && current.channel === channel) return current
    if (this.overflow || this.pendingMirrors.size >= mirrorCapacity) {
      this.overflow ??= { sessionID, first: messageID }
      return
    }
    const attempt: PendingMirror = { sessionID, channel }
    this.pendingMirrors.set(messageID, attempt)
    return attempt
  }

  private async mirrorMessage(sessionID: string, messageID: string, bind: boolean, empty = false) {
    const channel = sessionID === this.deps.shared?.id ? this.deps.options.mirrorChannel : undefined
    if (channel && this.retired) return
    const bound = this.findSessions(sessionID)
    if (!bind && !bound.length && !this.pendingMirrors.has(messageID)) return
    const streaming = !bind && !this.pendingMirrors.has(messageID)
    const attempt = channel ? this.rememberMirror(sessionID, messageID, channel) : undefined
    if (channel && !attempt) return
    let sessions = attempt?.destinations ?? bound
    if (!sessions.length && bind && attempt) {
      sessions = await this.bindOverlayMirrorIfNeeded(sessionID)
    }
    if (!sessions.length) return
    // Pin the exact destinations until the server acknowledges enqueue. A
    // partial success can safely retry the whole set using server deduplication.
    if (attempt) {
      if (this.pendingMirrors.get(messageID) !== attempt) return
      attempt.destinations = sessions
    }
    const results = await Promise.all(sessions.map((entry) => this.deps.delivery.mirrorMessage(entry, messageID)))
    const settled = results.every(
      (status) => status === "queued" || status === "duplicate" || (status === "incomplete" && (streaming || empty)),
    )
    if (settled && attempt && this.pendingMirrors.get(messageID) === attempt) {
      this.pendingMirrors.delete(messageID)
    }
    if (results.includes("queued") || results.includes("duplicate")) await this.deps.wake()
  }

  private findSessions(sessionId: string) {
    return this.deps.session.findSessions(sessionId)
  }

  /**
   * In shared mode, when no Slack thread is bound to the shared session yet
   * (e.g. overlay sends a prompt before any Slack message arrives), create a
   * dedicated mirror thread in SLACK_CHANNEL_ID and bind it.  Called lazily on
   * the first event that needs a Slack target.
   */
  private async bindOverlayMirrorIfNeeded(sessionId: string): Promise<SessionEntry[]> {
    const existing = this.findSessions(sessionId)
    if (existing.length) return existing
    const joining = this.mirrorBindings.get(sessionId)
    if (joining) return joining
    const binding = this.createMirrorThread(sessionId)
    this.mirrorBindings.set(sessionId, binding)
    try {
      return await binding
    } finally {
      if (this.mirrorBindings.get(sessionId) === binding) this.mirrorBindings.delete(sessionId)
    }
  }

  private async createMirrorThread(sessionId: string): Promise<SessionEntry[]> {
    const channel = this.deps.options.mirrorChannel
    if (!channel || this.retired) return []

    const adapter = this.deps.adapters().find((a) => a.platform === "slack")
    if (!adapter?.startThread) return []

    try {
      const ts = await adapter.startThread(channel, "[Overlay Console] Session started")
      this.deps.signal.throwIfAborted()
      if (!this.mirrorBindings.has(sessionId) || sessionId !== this.deps.shared?.id) return []
      const entry: SessionEntry = { sessionId, adapter, channel, thread: ts }
      this.deps.session.bind(`overlay-mirror:${sessionId}`, entry)
      console.log(`[ChannelRuntime] Overlay mirror thread created: ${channel}:${ts} for session ${sessionId}`)
      return [entry]
    } catch (err) {
      console.warn("[ChannelRuntime] Failed to create overlay mirror thread:", deliveryDiagnostic(err))
      return []
    }
  }

  /**
   * Upload screenshot attachment and optionally run vision analysis in parallel.
   * Use event payload attachments when present; fetch message parts only when the event omitted attachments.
   */
  private async processScreenshot(
    sessions: SessionEntry[],
    part: Extract<EventMessagePartUpdated["properties"]["part"], { type: "tool" }>,
  ): Promise<void> {
    if (part.state.status !== "completed") return
    const { title, metadata } = part.state
    const diffPercent =
      typeof metadata?.diffPercent === "number" && Number.isFinite(metadata.diffPercent) ? metadata.diffPercent : undefined
    try {
      let attachments = part.state.attachments
      if (attachments === undefined) {
        const result = await this.deps.client.session.message(
          { sessionID: part.sessionID, messageID: part.messageID },
          { signal: this.deps.signal },
        )
        if (result.error || !result.data) throw new Error("Failed to read screenshot message")
        const source = result.data.parts.find((candidate) => candidate.id === part.id)
        if (source?.type !== "tool" || source.state.status !== "completed") return
        attachments = source.state.attachments
      }
      for (const att of attachments ?? []) {
        const image = await readStoredImage(this.deps.client, att, this.deps.signal)
        if (!image) continue
        const { buffer } = image

        // Skip vision for oversized screenshots (would timeout or OOM the API)
        const tooLarge = buffer.length >= 7 * 1024 * 1024
        if (tooLarge) {
          console.log(
            `[ChannelRuntime] Vision skipped: screenshot too large (${(buffer.length / 1024 / 1024).toFixed(1)}MB > 7MB)`,
          )
        }

        // Missing difference metadata cannot establish that the screen was unchanged.
        const visionDiffThreshold = this.deps.options.visionDiffThreshold ?? 2
        const lowDiff = diffPercent !== undefined && diffPercent < visionDiffThreshold
        if (lowDiff) {
          console.log(
            `[ChannelRuntime] Vision skipped: low screen change (${diffPercent.toFixed(1)}% < ${visionDiffThreshold}% threshold)`,
          )
        }

        // Run upload and vision analysis in parallel
        const uploadPromise = Promise.allSettled(
          sessions.map(({ adapter, channel, thread }) =>
            this.deps.delivery.deliverImage(adapter, channel, thread, image, title),
          ),
        )

        const vision = this.deps.vision()
        const shouldVision = vision && !tooLarge && !lowDiff
        const visionPromise = shouldVision
          ? vision.analyze(buffer.toString("base64"), undefined, this.deps.signal).catch((err) => {
              const report = this.deps.options.onDiagnostic ?? console.warn
              report(JSON.stringify({ source: "vision", ...visionDiagnostic(err) }))
              return null
            })
          : Promise.resolve(null)

        const [uploads, visionResult] = await Promise.all([uploadPromise, visionPromise])
        if (visionResult) {
          const { description } = visionResult
          await Promise.all(
            sessions.map(({ adapter, channel, thread }, index) => {
              if (uploads[index]?.status !== "fulfilled") return
              return this.deps.delivery.safeSend(adapter, channel, thread, description)
            }),
          )
        }
        for (const upload of uploads) if (upload.status === "rejected") throw upload.reason
      }
    } catch (err) {
      console.error("[ChannelRuntime] processScreenshot error:", deliveryDiagnostic(err))
    }
  }

  async handleEvent(event: Event): Promise<void> {
    const sharedID = this.deps.shared?.id
    const channel = this.deps.options.mirrorChannel
    if (sharedID && channel) {
      if (event.type === "message.updated" && event.properties.info.sessionID === sharedID) {
        if (this.retired) return
        const info = event.properties.info
        if (info.role === "assistant" && info.time.completed === undefined) return
        if (!this.ready) {
          this.rememberMirror(sharedID, info.id, channel)
          return
        }
        await this.replay
        if (this.retired || sharedID !== this.deps.shared?.id) return
        return this.mirrorMessage(sharedID, info.id, true)
      }
      if (event.type === "message.part.updated" && event.properties.part.sessionID === sharedID) {
        if (!this.ready) return
        await this.replay
        if (this.retired || sharedID !== this.deps.shared?.id) return
      }
    }
    if (event.type === "session.deleted") {
      const sessionID = event.properties.info.id
      if (sessionID === this.deps.shared?.id) {
        this.pendingMirrors.clear()
        this.overflow = undefined
      }
      this.deps.session.release(sessionID)
      this.mirrorBindings.delete(sessionID)
      return
    }
    if (
      event.type === "task.stop.settled" ||
      event.type === "interaction.requested" ||
      event.type === "task.settled" ||
      event.type === "permission.asked" ||
      event.type === "question.asked"
    )
      return this.deps.wake()

    if (event.type === "message.updated") {
      const info = (event as EventMessageUpdated).properties.info

      if (info.role === "assistant" && info.time.completed !== undefined) {
        await this.mirrorMessage(info.sessionID, info.id, true)
      }
    }

    if (event.type === "message.part.updated") {
      const part = (event as EventMessagePartUpdated).properties.part

      if (part.type === "text") {
        // A late part can follow the completion notification. Only persisted completed
        // messages can be enqueued, and the server owns replay identity per destination.
        return this.mirrorMessage(part.sessionID, part.messageID, false)
      }
      let sessions = this.findSessions(part.sessionID)
      if (sessions.length === 0 && part.sessionID === this.deps.shared?.id) {
        sessions = await this.bindOverlayMirrorIfNeeded(part.sessionID)
      }
      if (sessions.length === 0) return

      // Post tool progress for key tools so remote channel users can see what happened.
      if (part.type === "tool") {
        const toolName = part.tool
        const toolInput = part.state?.input

        if (part.state?.status === "completed") {
          if (isNativeTool(toolName)) {
            await this.processScreenshot(sessions, part)
          }

          // Use the same operation description for progress and failures.
          const statusMsg = formatToolStatus(toolName, toolInput, {
            OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT: this.deps.options.debugToolInput,
          })
          if (statusMsg) {
            this.deps.delivery.mirrorSessions("assistant", statusMsg, part.sessionID, sessions)
            for (const session of sessions) {
              await this.deps.delivery.safeSend(session.adapter, session.channel, session.thread, statusMsg)
            }
          }
        }

        if (part.state?.status === "error") {
          const statusMsg =
            formatToolStatus(toolName, toolInput, {
              OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT: this.deps.options.debugToolInput,
            }) ?? `\`${toolName}\``
          const err = renderToolFailureCause(part.state.failure)
          this.deps.delivery.mirrorSessions("system", `${statusMsg} failed: ${err}`, part.sessionID, sessions)
          for (const session of sessions) {
            await this.deps.delivery.safeSend(
              session.adapter,
              session.channel,
              session.thread,
              `${statusMsg} failed: ${err}`,
            )
          }
        }
      }
    }
  }
}
