import type { OpenCorvusClient, Event } from "@opencorvus-ai/sdk"
import { renderToolFailureCause } from "@opencorvus-ai/transport-protocol"
import type { ChannelAdapter } from "./adapter"
import type { SessionEntry } from "./contracts"
import type { VisionPipeline } from "./vision"
import type { SessionCoordinator } from "./session-coordinator"
import type { SharedSession } from "./shared-session"
import type { ChannelRuntimeOptions } from "./contracts"
import { readStoredImage, type Delivery } from "./delivery"
import { formatToolStatus } from "./message-formatter"

type EventMessageUpdated = Extract<Event, { type: "message.updated" }>
type EventMessagePartUpdated = Extract<Event, { type: "message.part.updated" }>
export class EventConsumer {
  private readonly userMessageIds = new Set<string>()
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

  private async mirrorAssistant(sessionID: string, messageID: string, bind: boolean) {
    let sessions = this.findSessions(sessionID)
    if (!sessions.length && bind && sessionID === this.deps.shared?.id) {
      sessions = await this.bindOverlayMirrorIfNeeded(sessionID)
    }
    const results = await Promise.all(sessions.map((entry) => this.deps.delivery.mirrorAssistant(entry, messageID)))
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
    if (!channel) return []

    const adapter = this.deps.adapters().find((a) => a.platform === "slack")
    if (!adapter?.startThread) return []

    try {
      const ts = await adapter.startThread(channel, "[Overlay Console] Session started")
      this.deps.signal.throwIfAborted()
      if (!this.mirrorBindings.has(sessionId)) return []
      const entry: SessionEntry = { sessionId, adapter, channel, thread: ts }
      this.deps.session.bind(`overlay-mirror:${sessionId}`, entry)
      console.log(`[ChannelRuntime] Overlay mirror thread created: ${channel}:${ts} for session ${sessionId}`)
      return [entry]
    } catch (err) {
      console.warn("[ChannelRuntime] Failed to create overlay mirror thread:", err)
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
    const diffPercent = typeof metadata?.diffPercent === "number" ? metadata.diffPercent : undefined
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

        // Skip vision for trivial screen changes (cursor blinks, etc.)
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
              console.warn("[ChannelRuntime] Vision analysis failed:", err)
              return null
            })
          : Promise.resolve(null)

        const [uploads, visionResult] = await Promise.all([uploadPromise, visionPromise])
        for (const upload of uploads) if (upload.status === "rejected") throw upload.reason

        console.log(`[ChannelRuntime] Uploaded screenshot (${(buffer.length / 1024).toFixed(0)}KB)`)

        if (visionResult) {
          console.log(
            `[ChannelRuntime] Vision analysis (${visionResult.tokens.prompt + visionResult.tokens.completion} tokens): ${visionResult.description.slice(0, 120)}...`,
          )
        }
      }
    } catch (err) {
      console.error("[ChannelRuntime] processScreenshot error:", err)
    }
  }

  async handleEvent(event: Event): Promise<void> {
    if (event.type === "session.deleted") {
      const sessionID = event.properties.info.id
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

    // Track user message IDs so we can skip their parts
    if (event.type === "message.updated") {
      const info = (event as EventMessageUpdated).properties.info

      if (info.role === "user") {
        if (info.sessionID !== this.deps.shared?.id || this.userMessageIds.has(info.id)) return
        const { data, error } = await this.deps.client.session.message(
          { sessionID: info.sessionID, messageID: info.id },
          { signal: this.deps.signal },
        )
        if (error || !data) throw new Error("Cannot read persisted shared user message")
        const text = data.parts
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n")
          .trim()
        if (!text || this.userMessageIds.has(info.id)) return
        this.userMessageIds.add(info.id)
        if (this.userMessageIds.size > 500) this.userMessageIds.delete(this.userMessageIds.values().next().value!)
        try {
          let sessions = this.findSessions(info.sessionID)
          if (!sessions.length) sessions = await this.bindOverlayMirrorIfNeeded(info.sessionID)
          if (!sessions.length) this.userMessageIds.delete(info.id)
          for (const session of sessions)
            await this.deps.delivery.send(session.adapter, session.channel, session.thread, `> ${text}`)
        } catch (error) {
          this.userMessageIds.delete(info.id)
          throw error
        }
        return
      }

      if (info.role === "assistant" && info.time.completed !== undefined) {
        await this.mirrorAssistant(info.sessionID, info.id, true)
      }
    }

    if (event.type === "message.part.updated") {
      const part = (event as EventMessagePartUpdated).properties.part

      if (this.userMessageIds.has(part.messageID)) return
      if (part.type === "text") {
        // A late part can follow the completion notification. Only persisted completed
        // messages can be enqueued, and the server owns replay identity per destination.
        return this.mirrorAssistant(part.sessionID, part.messageID, false)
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
          const { metadata, attachments } = part.state
          if (toolName === "screen" || ((metadata?.browser || metadata?.computer) && attachments?.length)) {
            await this.processScreenshot(sessions, part)
          }

          // Post brief status for important tools (bash, edit, write, skill)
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
