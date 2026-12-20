import type { OpenCorvusClient, Event } from "@opencorvus-ai/sdk"
import { renderToolFailureCause } from "@opencorvus-ai/transport-protocol"
import { setBoundedMapEntry } from "./adapters/http"
import type { ChannelAdapter } from "./adapter"
import type { SessionEntry } from "./contracts"
import type { VisionPipeline } from "./vision"
import type { SessionCoordinator } from "./session-coordinator"
import type { SharedSession } from "./shared-session"
import type { TaskBindings } from "./task-bindings"
import { readStoredImage, type Delivery } from "./delivery"
import { polishText, formatToolStatus } from "./message-formatter"

type PermissionAsked = {
  id: string
  sessionID: string
  toolName: string
  summary: string
}
type EventPermissionAsked = Extract<Event, { type: "permission.asked" }>
type EventMessageUpdated = Extract<Event, { type: "message.updated" }>
type EventMessagePartUpdated = Extract<Event, { type: "message.part.updated" }>
type EventTaskSettled = Extract<Event, { type: "task.settled" }>

export class EventConsumer {
  private readonly textBuffers = new Map<string, Map<string, string>>()
  private readonly userMessageIds = new Set<string>()
  private overlayMirrorBound = false

  constructor(
    private deps: {
      client: OpenCorvusClient
      signal: AbortSignal
      session: SessionCoordinator<SessionEntry>
      shared?: SharedSession
      bindings: TaskBindings
      delivery: Delivery
      adapters: () => ChannelAdapter[]
      vision: () => VisionPipeline | undefined
      directory: string
    },
  ) {}

  private takeText(messageID: string) {
    const parts = this.textBuffers.get(messageID)
    this.textBuffers.delete(messageID)
    if (!parts) return
    return [...parts.keys()]
      .sort()
      .map((id) => parts.get(id))
      .join("\n")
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
    // Already bound — just look up what SessionCoordinator has
    if (this.overlayMirrorBound) return this.findSessions(sessionId)

    const channel = process.env.SLACK_CHANNEL_ID
    if (!channel) return []

    const adapter = this.deps.adapters().find((a) => a.platform === "slack")
    if (!adapter?.startThread) return []

    // Set flag before await to prevent concurrent calls from creating multiple threads
    this.overlayMirrorBound = true
    try {
      const ts = await adapter.startThread(channel, "[Overlay Console] Session started")
      this.deps.signal.throwIfAborted()
      const entry: SessionEntry = { sessionId, adapter, channel, thread: ts }
      this.deps.session.bind(`overlay-mirror:${sessionId}`, entry)
      console.log(`[ChannelRuntime] Overlay mirror thread created: ${channel}:${ts} for session ${sessionId}`)
      return [entry]
    } catch (err) {
      this.overlayMirrorBound = false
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
        const visionDiffThreshold = Number(process.env.OPENCORVUS_MONITOR_DIFF_THRESHOLD) || 2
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
    // Task turn settlement is the single delivery edge when a Task settles to
    // idle. Push its summary back to every channel thread bound to the Task.
    if (event.type === "task.settled") {
      const info = (event as EventTaskSettled).properties
      const sessions = await this.deps.bindings.findTaskBindingsForEvent(info.taskID)
      if (sessions.length === 0) return
      const msg = info.summary ? `Task update: ${info.summary}` : "Task settled"
      for (const session of sessions) {
        await this.deps.delivery.safeSend(session.adapter, session.channel, session.thread, msg)
      }
      return
    }

    if (event.type === "permission.asked") {
      const asked = (event as EventPermissionAsked).properties as PermissionAsked
      const sessions = this.findSessions(asked.sessionID)
      if (sessions.length === 0) return
      const pending = await this.deps.client.permission.list(
        { directory: this.deps.directory },
        { throwOnError: true, signal: this.deps.signal },
      )
      const current = pending.data?.find((request) => request.id === asked.id && request.sessionID === asked.sessionID)
      if (!current) return
      this.deps.delivery.mirrorSessions(
        "system",
        `Permission requested: ${current.toolName} — ${current.summary}`,
        asked.sessionID,
        sessions,
      )
      for (const session of sessions) {
        await this.deps.delivery.safeSend(
          session.adapter,
          session.channel,
          session.thread,
          `Permission requested: ${current.toolName} — ${current.summary}. Waiting for operator reply.`,
        )
      }
      console.log(`[ChannelRuntime] Permission request ${asked.id} is waiting for operator reply`)
      return
    }

    // Track user message IDs so we can skip their parts
    if (event.type === "message.updated") {
      const info = (event as EventMessageUpdated).properties.info

      if (info.role === "user") {
        // Track on first event only; message.updated fires twice for the same user message
        const isNew = !this.userMessageIds.has(info.id)
        this.userMessageIds.add(info.id)

        if (this.userMessageIds.size > 500) this.userMessageIds.delete(this.userMessageIds.values().next().value!)
        const userText = this.takeText(info.id)
        if (isNew && info.sessionID === this.deps.shared?.id) {
          if (userText) {
            let sessions = this.findSessions(info.sessionID)
            if (sessions.length === 0) sessions = await this.bindOverlayMirrorIfNeeded(info.sessionID)
            for (const session of sessions) {
              await this.deps.delivery.safeSend(
                session.adapter,
                session.channel,
                session.thread,
                `> ${userText.trim()}`,
              )
            }
          }
        }
        return
      }

      // Flush buffered text when assistant message (one agentic step) completes
      if (info.role === "assistant" && info.time.completed) {
        const text = this.takeText(info.id)
        if (info.parentID) {
          this.userMessageIds.delete(info.parentID)
          this.textBuffers.delete(info.parentID)
        }
        let sessions = this.findSessions(info.sessionID)
        if (sessions.length === 0 && info.sessionID === this.deps.shared?.id) {
          sessions = await this.bindOverlayMirrorIfNeeded(info.sessionID)
        }
        if (sessions.length === 0) return

        if (text) {
          const polished = polishText(text)
          if (polished) {
            this.deps.delivery.mirrorSessions("assistant", polished, info.sessionID, sessions)
            for (const session of sessions) {
              await this.deps.delivery.safeSend(session.adapter, session.channel, session.thread, polished)
            }
          }
          console.log(`[ChannelRuntime] Sent text for ${info.sessionID} (${polished.length} chars)`)
        }

        if (info.error) {
          const errObj = info.error as Record<string, unknown>
          const errMsg = typeof errObj?.error === "string" ? errObj.error : JSON.stringify(info.error)
          this.deps.delivery.mirrorSessions("system", `Error: ${errMsg}`, info.sessionID, sessions)
          for (const session of sessions) {
            await this.deps.delivery.safeSend(session.adapter, session.channel, session.thread, `Error: ${errMsg}`)
          }
        }
      }
    }

    if (event.type === "message.part.updated") {
      const part = (event as EventMessagePartUpdated).properties.part

      if (this.userMessageIds.has(part.messageID)) return
      if (part.type === "text") {
        if (!this.findSessions(part.sessionID).length && part.sessionID !== this.deps.shared?.id) return
        const parts = this.textBuffers.get(part.messageID) ?? new Map<string, string>()
        parts.set(part.id, part.text)
        setBoundedMapEntry(this.textBuffers, part.messageID, parts, 200)
        return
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
          const statusMsg = formatToolStatus(toolName, toolInput)
          if (statusMsg) {
            this.deps.delivery.mirrorSessions("assistant", statusMsg, part.sessionID, sessions)
            for (const session of sessions) {
              await this.deps.delivery.safeSend(session.adapter, session.channel, session.thread, statusMsg)
            }
          }
        }

        if (part.state?.status === "error") {
          const statusMsg = formatToolStatus(toolName, toolInput) ?? `\`${toolName}\``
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
