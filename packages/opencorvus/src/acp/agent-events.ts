import {
  type AgentSideConnection,
  type AvailableCommand,
  type PermissionOption,
  type PlanEntry,
  type ToolCallContent,
} from "@agentclientprotocol/sdk"
import { decodeText, TextDecodingError } from "@opencorvus-ai/util/text-decoding"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { ACPSessionManager } from "./session"
import type { ACPConfig } from "./types"
import { Todo } from "@/session"
import { rawToolResultOutput } from "@/session/tool-result-normalization"
import { Instance } from "@/project/instance"
import { Command } from "@/command"
import { Filesystem } from "@/util/filesystem"
import { z } from "zod"
import type { Event, OpenCorvusClient, PermissionRequest, SessionMessageResponse, ToolPart } from "@opencorvus-ai/sdk"
import { renderToolFailureCause } from "@/session/tool-failure-cause"
import { toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import { AttachmentStore } from "@/storage/attachment-store"
import { decodeDataUrlBase64, decodeRawBase64Payload } from "@/session/text-mime"
import { durablePendingPermissionsForSession } from "@/permission/pending-projection"
import { log } from "./agent-usage"
import { toToolKind, toLocations, attachmentSourceUri, toolImageAttachmentContent, committedEditDiffs } from "./agent-content"

export function editorToolCallID(messageID: string, callID: string): string {
  return JSON.stringify([messageID, callID])
}

export class AcpEvents {
  protected connection: AgentSideConnection
  protected config: ACPConfig
  protected sdk: OpenCorvusClient
  protected sessionManager: ACPSessionManager
  protected eventAbort = new AbortController()
  protected eventStarted = false
  protected toolProgress = new Map<string, string | undefined>()
  protected readonly preparingAttachments = new Set<Promise<unknown>>()
  protected serverAttachments = new Map<string, () => Promise<void>>()
  protected permissionQueues = new Map<string, Promise<void>>()
  protected projectedPermissionRequests = new Set<string>()
  constructor(connection: AgentSideConnection, config: ACPConfig) {
    this.connection = connection
    this.config = config
    this.sdk = config.sdk
    this.sessionManager = new ACPSessionManager(this.sdk)
    const abortEvents = (reason: unknown) => { void this.close(reason) }
    // AgentSideConnection invokes its Agent factory before its internal
    // transport field is assigned. Bind on the next microtask, once the
    // official SDK constructor has finished establishing the connection.
    queueMicrotask(() => {
      if (connection.signal.aborted) abortEvents(connection.signal.reason)
      else
        connection.signal.addEventListener("abort", () => abortEvents(connection.signal.reason), {
          once: true,
        })
    })
    this.startEventSubscription()
  }

  private closing?: Promise<void>
  private subscription?: Promise<void>

  close(reason?: unknown): Promise<void> {
    return this.closing ??= this.release(reason)
  }

  private async release(reason?: unknown) {
    this.eventAbort.abort(reason)
    await Promise.allSettled(this.preparingAttachments)
    const attachments = [...this.serverAttachments.values()]
    this.serverAttachments.clear()
    await Promise.all([
      this.subscription,
      ...attachments.map(detach => detach().catch(error => log.error("ACP session release failed", { error }))),
    ])
  }

  protected startEventSubscription() {
    if (this.eventStarted) return
    this.eventStarted = true
    this.subscription = this.runEventSubscription().catch((error) => {
      if (this.eventAbort.signal.aborted) return
      log.error("event subscription failed", { error })
    })
  }

  protected async sleepBeforeReconnect(delayMs: number): Promise<void> {
    const signal = this.eventAbort.signal
    if (signal.aborted) return
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort)
        resolve()
      }, delayMs)
      ;(timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.()
      signal.addEventListener("abort", onAbort, { once: true })
    })
  }

  protected async runEventSubscription() {
    let backoffMs = 100
    while (!this.eventAbort.signal.aborted) {
      try {
        const events = await this.sdk.global.event({
          sseMaxRetryAttempts: 1,
          signal: this.eventAbort.signal,
        })
        if (this.eventAbort.signal.aborted) {
          await events.stream.return(undefined).catch(() => undefined)
          return
        }
        // This loop owns subscription hydration and reconnect backoff.
        try {
          await this.hydrateActiveSessions()
          for await (const event of events.stream) {
            if (this.eventAbort.signal.aborted) return
            backoffMs = 100
            const payload = event?.payload
            if (!payload) continue
            if (payload.type === "server.connected") {
              await this.hydrateActiveSessions()
              continue
            }
            await this.handleEvent(payload as Event, event.directory).catch((error) => {
              log.error("failed to handle event", { error, type: payload.type })
            })
          }
        } finally {
          await events.stream.return(undefined).catch(() => undefined)
        }
      } catch (error) {
        if (this.eventAbort.signal.aborted) return
        log.error("event subscription error, reconnecting", { error, backoffMs })
      }
      if (this.eventAbort.signal.aborted) return
      await this.sleepBeforeReconnect(backoffMs)
      backoffMs = Math.min(backoffMs * 2, 5_000)
    }
  }

  protected async projectAvailableCommands(sessionId: string): Promise<AvailableCommand[]> {
    const commands = await Command.catalog({ sessionID: sessionId })
    const availableCommands = commands.map(({ name, description, hints, arguments: args }): AvailableCommand => {
      const command = { name, description: description ?? "" }
      const placeholders = args?.map(({ name, required }) => (required ? `<${name}>` : `[${name}]`))
      const hint = placeholders?.join(" ") ?? (hints.length > 0 ? "[arguments]" : "")
      return hint ? { ...command, input: { hint } } : command
    })
    if (!availableCommands.some(({ name }) => name === "compact")) {
      availableCommands.push({ name: "compact", description: "compact the session" })
    }
    return availableCommands
  }

  protected async refreshAvailableCommandsForDirectory(directory?: string): Promise<void> {
    const normalizedDir = directory ? Filesystem.normalizeForCompare(directory) : undefined
    const sessions = this.sessionManager.active().filter((session) => {
      if (!this.serverAttachments.has(session.id)) return false
      if (!normalizedDir) return true
      return Filesystem.normalizeForCompare(session.cwd) === normalizedDir
    })
    for (const session of sessions) {
      if (this.eventAbort.signal.aborted) return
      const detach = this.serverAttachments.get(session.id)
      if (!detach) continue
      const availableCommands = await Instance.provide({
        directory: session.cwd,
        fn: () => this.projectAvailableCommands(session.id),
      })
      if (this.eventAbort.signal.aborted || this.serverAttachments.get(session.id) !== detach) continue
      await this.connection
        .sessionUpdate({
          sessionId: session.id,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands,
          },
        })
        .catch((error) => {
          log.error("failed to send available commands update", { error, sessionId: session.id })
        })
    }
  }

  protected async handleEvent(event: Event, directory?: string) {
    switch (event.type) {
      case "permission.asked": {
        await this.hydrateActiveSessions()
        return
      }

      case "mcp.prompts.changed": {
        await this.refreshAvailableCommandsForDirectory(directory)
        return
      }

      case "message.part.updated": {
        const props = event.properties
        const part = props.part
        const session = this.sessionManager.tryGet(part.sessionID)
        if (!session) return
        log.info("message part updated", {
          sessionID: session.id, messageID: part.messageID, partID: part.id, type: part.type,
          ...(part.type === "tool" && { status: part.state.status }),
        })

        if (part.type === "tool") await this.projectTool(part, session.cwd)
        return
      }

      case "message.part.delta": {
        const { sessionID, partType, messageID, delta } = event.properties
        const session = this.sessionManager.tryGet(sessionID)
        if (!session || (partType !== "text" && partType !== "reasoning")) return
        await this.connection
          .sessionUpdate({
            sessionId: session.id,
            update: {
              sessionUpdate: partType === "reasoning" ? "agent_thought_chunk" : "agent_message_chunk",
              messageId: messageID,
              content: { type: "text", text: delta },
            },
          })
          .catch((error) => {
            log.error("failed to send message delta to ACP", { partType, error })
          })
        return
      }
    }
  }

  protected projectPermissionRequest(permission: PermissionRequest, rootID: string): void {
    if (this.projectedPermissionRequests.has(permission.id)) return
    if (!this.sessionManager.tryGet(rootID)) return
    this.projectedPermissionRequests.add(permission.id)

    let generation = this.sessionManager.tryGet(rootID)
    const prev = this.permissionQueues.get(rootID) ?? Promise.resolve()
    const next = prev
      .then(async () => {
        // A queued request follows the attachment, including replacement during the read.
        const session = this.sessionManager.tryGet(rootID)
        generation = session
        if (!session) return
        const directory = session.cwd
        const current = (await this.pendingPermissions(rootID, directory))
          .find(request => request.id === permission.id && request.sessionID === permission.sessionID)
        if (!current || this.eventAbort.signal.aborted || this.sessionManager.tryGet(rootID) !== session) return
        const res = await this.connection.requestPermission({
          sessionId: rootID,
          _meta: { requestID: current.id },
          toolCall: {
            toolCallId: editorToolCallID(current.messageID, current.toolCallID),
            status: "pending",
            title: current.summary,
            rawInput: current.scope,
            kind: toToolKind(current.toolName),
            locations: toLocations(current.toolName, current.scope),
          },
          options: current.choices.map((decision) => {
            if (decision === "allow_once") {
              return { optionId: decision, kind: "allow_once", name: "Allow once" } satisfies PermissionOption
            }
            if (decision === "deny") {
              return { optionId: decision, kind: "reject_once", name: "Deny" } satisfies PermissionOption
            }
            return {
              optionId: decision,
              kind: "allow_always",
              name: decision === "allow_task" ? "Allow for this task" : "Always allow this exact scope",
            } satisfies PermissionOption
          }),
        })
        if (this.eventAbort.signal.aborted || this.sessionManager.tryGet(rootID) !== session) return
        if (res.outcome.outcome === "cancelled") {
          await this.cancelSessionTurn(rootID)
          return
        }
        if (res.outcome.outcome !== "selected") return
        await this.sdk.permission.reply({
          requestID: permission.id,
          decision: res.outcome.optionId as "allow_once" | "allow_task" | "allow_project" | "deny",
          actorID: "acp-operator",
          directory,
        }, { throwOnError: true })
      })
      .catch((error) => {
        log.error("failed to handle permission", { error, permissionID: permission.id, sessionID: permission.sessionID })
      })
      .finally(() => {
        // Deduplicate only queued and visible requests. The ledger owns the outcome across reconnects.
        this.projectedPermissionRequests.delete(permission.id)
        if (!this.eventAbort.signal.aborted && this.sessionManager.tryGet(rootID) !== generation)
          this.projectPermissionRequest(permission, rootID)
        if (this.permissionQueues.get(rootID) === next) {
          this.permissionQueues.delete(rootID)
        }
      })
    this.permissionQueues.set(rootID, next)
  }

  protected async cancelSessionTurn(sessionID: string): Promise<void> {
    const session = this.sessionManager.tryGet(sessionID)
    if (!session) return
    await this.sdk.session.abort(
      { sessionID, directory: session.cwd },
      { throwOnError: false, signal: this.eventAbort.signal },
    )
  }

  protected async hydrateActiveSessions() {
    await Promise.all(this.sessionManager.active().map(async ({ id, cwd }) => {
      try {
        for (const permission of await this.pendingPermissions(id, cwd)) this.projectPermissionRequest(permission, id)
      } catch (error) {
        if (!this.eventAbort.signal.aborted) log.error("ACP permission hydration failed", { sessionID: id, error })
      }
    }))
  }

  protected pendingPermissions(sessionID: string, directory: string) {
    return durablePendingPermissionsForSession({ sdk: this.sdk, sessionID, directory, signal: this.eventAbort.signal })
  }

  protected async processMessage(message: SessionMessageResponse, directory: string) {
    if (message.info.role !== "assistant" && message.info.role !== "user") return
    const sessionId = message.info.sessionID as string
    const messageId = message.info.id
    const infoRecord = message.info as Record<string, unknown>
    const author = typeof infoRecord["author"] === "string" ? infoRecord["author"] : undefined
    const extra = infoRecord["extra"]
    const wakeReason =
      extra && typeof extra === "object" && !Array.isArray(extra) && "wake_reason" in extra
        ? (extra as Record<string, unknown>)["wake_reason"]
        : undefined
    const provenanceMeta =
      author || wakeReason !== undefined
        ? {
            _meta: {
              opencorvus: {
                ...(author ? { author } : {}),
                ...(wakeReason !== undefined ? { wakeReason } : {}),
              },
            },
          }
        : {}

    for (const rawPart of message.parts) {
      const part = rawPart as Record<string, unknown>
      if (rawPart.type === "tool") {
        await this.projectTool(rawPart, directory, true)
      } else if (part["type"] === "text") {
        const textStr = part["text"] as string | undefined
        if (typeof textStr === "string") {
          await this.connection
            .sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: message.info.role === "user" ? "user_message_chunk" : "agent_message_chunk",
                messageId,
                content: {
                  type: "text",
                  text: textStr,
                },
                ...provenanceMeta,
              },
            })
            .catch((err) => {
              log.error("failed to send text to ACP", { error: err })
            })
        }
      } else if (part["type"] === "file") {
        // Read canonical originals directly; an empty resource is valid even
        // though the separate inline-media data URL contract requires bytes.
        const url = part["url"] as string | undefined
        const filename = (part["filename"] as string | undefined) ?? "file"
        const mime = (part["mime"] as string | undefined) || "application/octet-stream"
        const messageChunk = message.info.role === "user" ? "user_message_chunk" : "agent_message_chunk"

        const storedAttachment = url ? AttachmentStore.nameFromUrl(url) : undefined
        let decodedBytes: Buffer | undefined
        let effectiveMime = mime
        if (storedAttachment) {
          const snapshot = await Instance.provide({
            directory,
            fn: () => AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: url!, mime }),
          })
          decodedBytes = snapshot.bytes
        } else if (url?.startsWith("data:")) {
          const payload = decodeDataUrlBase64(url, `ACP replay file URL ${filename}`)
          decodedBytes = decodeRawBase64Payload(payload, `ACP replay file URL ${filename}`)
          effectiveMime = url.slice("data:".length, url.indexOf(",") - ";base64".length)
        }

        if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
          await this.connection
            .sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: messageChunk,
                messageId,
                content: { type: "resource_link", uri: url, name: filename, mimeType: mime },
                ...provenanceMeta,
              },
            })
            .catch((err) => {
              log.error("failed to send remote resource_link to ACP", { error: err })
            })
        } else if (url && url.startsWith("file://")) {
          // Local file reference - send as resource_link
          await this.connection
            .sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: messageChunk,
                messageId,
                content: { type: "resource_link", uri: url, name: filename, mimeType: mime },
                ...provenanceMeta,
              },
            })
            .catch((err) => {
              log.error("failed to send resource_link to ACP", { error: err })
            })
        } else if (decodedBytes !== undefined) {
          const base64Data = decodedBytes.toString("base64")
          if (mediaInputModality(effectiveMime) === "image") {
            // Image - send as image block
            await this.connection.sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: messageChunk,
                messageId,
                content: {
                  type: "image",
                  mimeType: effectiveMime,
                  data: base64Data,
                  uri: attachmentSourceUri(this.sdk, url!),
                },
                ...provenanceMeta,
              },
            })
          } else {
            const sourceUri = attachmentSourceUri(this.sdk, url!)
            // A resource has Unicode text only when its original bytes decode.
            // Otherwise the protocol's native blob preserves the exact original.
            let resource: { uri: string; mimeType: string } & ({ text: string } | { blob: string }) = {
              uri: sourceUri, mimeType: effectiveMime, blob: base64Data,
            }
            if (isDecodableText(effectiveMime)) {
              try {
                resource = { uri: sourceUri, mimeType: effectiveMime, text: decodeText(decodedBytes, effectiveMime) }
              } catch (error) {
                if (!(error instanceof TextDecodingError)) throw error
              }
            }

            await this.connection
              .sessionUpdate({
                sessionId,
                update: {
                  sessionUpdate: messageChunk,
                  messageId,
                  content: { type: "resource", resource },
                  ...provenanceMeta,
                },
              })
              .catch((err) => {
                log.error("failed to send resource to ACP", { error: err })
              })
          }
        } else {
          throw new Error(`ACP replay file URL ${url ?? "<missing>"} is not supported`)
        }
      } else if (part["type"] === "reasoning") {
        const textStr = part["text"] as string | undefined
        if (textStr) {
          await this.connection
            .sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: "agent_thought_chunk",
                messageId,
                content: {
                  type: "text",
                  text: textStr,
                },
              },
            })
            .catch((err) => {
              log.error("failed to send reasoning to ACP", { error: err })
            })
        }
      }
    }
  }

  protected async projectTool(part: ToolPart, directory: string, replay = false) {
    const sessionId = part.sessionID
    const toolCallId = editorToolCallID(part.messageID, part.callID)
    const kind = toToolKind(part.tool)
    // Provider call IDs are scoped to a message. The request part is stable across every progress update.
    if (replay || !this.toolProgress.has(toolCallId)) {
      this.toolProgress.set(toolCallId, undefined)
      await this.connection
        .sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId,
            title: part.tool,
            kind,
            status: "pending",
            locations: [],
            rawInput: {},
          },
        })
        .catch((error) => {
          log.error("failed to send tool pending to ACP", { error })
        })
    }

    if (part.state.status === "pending") return
    const locations = toLocations(part.tool, part.state.input)
    if (part.state.status === "running") {
      const output = part.state.metadata?.output
      const content: ToolCallContent[] = []
      if (kind === "execute" && typeof output === "string" && output && output !== this.toolProgress.get(toolCallId)) {
        this.toolProgress.set(toolCallId, output)
        content.push({ type: "content", content: { type: "text", text: output } })
      }
      await this.connection
        .sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: "in_progress",
            kind,
            title: part.tool,
            locations,
            rawInput: part.state.input,
            ...(content.length > 0 && { content }),
          },
        })
        .catch((error) => {
          log.error("failed to send tool in_progress to ACP", { error })
        })
      return
    }

    this.toolProgress.delete(toolCallId)
    switch (part.state.status) {
      case "completed": {
        const content: ToolCallContent[] = [
          {
            type: "content",
            content: {
              type: "text",
              text: part.state.output,
            },
          },
        ]
        content.push(...(await toolImageAttachmentContent(this.sdk, directory, part.state.attachments)))

        content.push(...committedEditDiffs(part))

        if (
          part.tool === "todo" &&
          z.object({ action: z.literal("write") }).safeParse(part.state.input).success
        ) {
          let rawTodos: unknown
          try {
            rawTodos = JSON.parse(rawToolResultOutput(part.state.output, part.state.metadata))
          } catch {
            rawTodos = undefined
          }
          const parsedTodos = z.array(Todo.Info).safeParse(rawTodos)
          if (parsedTodos.success) {
            await this.connection
              .sessionUpdate({
                sessionId,
                update: {
                  sessionUpdate: "plan",
                  entries: parsedTodos.data.map((todo) => {
                    const status: PlanEntry["status"] =
                      todo.status === "cancelled" ? "completed" : (todo.status as PlanEntry["status"])
                    return {
                      priority: "medium",
                      status,
                      content: todo.content,
                    }
                  }),
                },
              })
              .catch((error) => {
                log.error("failed to send session update for todo", { error })
              })
          } else {
            log.error("failed to parse todo output", { error: parsedTodos.error })
          }
        }

        const executionStatus = toolExecutionStatus(part.state, part.tool)
        const acpStatus = executionStatus === "completed" ? "completed" : "failed"
        await this.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: acpStatus,
            kind,
            locations,
            content,
            title: part.state.title || part.tool,
            rawInput: part.state.input,
            rawOutput: {
              output: part.state.output,
              metadata: part.state.metadata,
            },
          },
        })
        return
      }
      case "error": {
        const cause = renderToolFailureCause(part.state.failure)
        await this.connection
          .sessionUpdate({
            sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId,
              status: "failed",
              kind,
              locations,
              title: part.tool,
              rawInput: part.state.input,
              content: [{ type: "content", content: { type: "text", text: cause } }, ...committedEditDiffs(part)],
              rawOutput: {
                error: cause,
                metadata: part.state.metadata,
              },
            },
          })
          .catch((error) => {
            log.error("failed to send tool error to ACP", { error })
          })
        return
      }
    }
  }
}
