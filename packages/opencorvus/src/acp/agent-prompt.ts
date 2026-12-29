import { RequestError, type CancelNotification, type PromptRequest } from "@agentclientprotocol/sdk"
import type { SessionMessageResponse } from "@opencorvus-ai/sdk"
import { sleepAbortable } from "@/util/abort"
import { acpCompactionResponse, acpPromptResponse, cancellationDisposition, type CancellationOutcome } from "./prompt-response"
import { Identifier } from "../id/id"
import { Command } from "@/command"
import { Instance } from "@/project/instance"
import { decodeMcpResourceBlob } from "@/mcp/resource-content"
import { sendUsageUpdate } from "./agent-usage"
import { effectiveAcpSelection, resolveAcpPrimaryMode, parseAcpSessionID, type AcpPrimarySurface } from "./agent-options"
import { parseUri, isHttpUri } from "./agent-content"
import { AcpEvents } from "./agent-events"
import { mapAcpInvalidParamsError, type AcpInteractiveOperation, type AcpMutableOperation } from "./session"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"

type PromptOccurrence = {
  inputMessageID: string
  controller: AbortController
  done: AbortController
  directory?: string
  compactionRequest?: string
  cancellation?: Promise<CancellationOutcome>
}

export const ACP_SUPPORTED_PROMPT_BLOCK_TYPES = ["text", "image", "resource", "resource_link"] as const

function validateBlocks({ sessionId: sessionID, prompt }: PromptRequest) {
  const parts: Array<
    { type: "text"; text: string } | { type: "file"; url: string; filename: string; mime: string } |
    { type: "blob"; bytes: Buffer; filename: string; mime: string }
  > = []
  for (const [index, part] of prompt.entries()) {
    switch (part.type) {
      case "text":
        if (!isWellFormedUnicode(part.text)) {
          throw RequestError.invalidParams(
            { sessionID, index, type: part.type, field: "text" },
            `Invalid ACP text block at prompt index ${index}: ${LONE_SURROGATE_MESSAGE}`,
          )
        }
        parts.push({ type: "text", text: part.text })
        break
      case "image": {
        if (typeof part.uri === "string" && !isWellFormedUnicode(part.uri)) {
          throw RequestError.invalidParams(
            { sessionID, index, type: part.type, field: "uri" },
            `Invalid ACP image URI at prompt index ${index}: ${LONE_SURROGATE_MESSAGE}`,
          )
        }
        if (!isWellFormedUnicode(part.mimeType)) {
          throw RequestError.invalidParams(
            { sessionID, index, type: part.type, field: "mimeType" },
            `Invalid ACP image mimeType at prompt index ${index}: ${LONE_SURROGATE_MESSAGE}`,
          )
        }
        const parsed = parseUri(part.uri ?? "")
        const filename = parsed.type === "file" ? parsed.filename : "image"
        if (part.data) {
          parts.push({
            type: "file",
            url: `data:${part.mimeType};base64,${part.data}`,
            filename,
            mime: part.mimeType,
          })
        } else if (part.uri && isHttpUri(part.uri)) {
          parts.push({
            type: "file",
            url: part.uri,
            filename,
            mime: part.mimeType,
          })
        } else if (parsed.type === "file") {
          parts.push({
            type: "file",
            url: parsed.url,
            filename: parsed.filename,
            mime: part.mimeType,
          })
        } else {
          throw RequestError.invalidParams(
            { sessionID, index, type: part.type, uri: part.uri ?? null },
            `Unsupported ACP image URI at prompt index ${index}: ${part.uri ?? "<missing>"}`,
          )
        }
        break
      }

      case "resource_link": {
        if (!isWellFormedUnicode(part.uri)) {
          throw RequestError.invalidParams(
            { sessionID, index, type: part.type, field: "uri" },
            `Invalid ACP resource_link URI at prompt index ${index}: ${LONE_SURROGATE_MESSAGE}`,
          )
        }
        if (typeof part.name === "string" && !isWellFormedUnicode(part.name)) {
          throw RequestError.invalidParams(
            { sessionID, index, type: part.type, field: "name" },
            `Invalid ACP resource_link name at prompt index ${index}: ${LONE_SURROGATE_MESSAGE}`,
          )
        }
        if (typeof part.mimeType === "string" && !isWellFormedUnicode(part.mimeType)) {
          throw RequestError.invalidParams(
            { sessionID, index, type: part.type, field: "mimeType" },
            `Invalid ACP resource_link mimeType at prompt index ${index}: ${LONE_SURROGATE_MESSAGE}`,
          )
        }
        const parsed = parseUri(part.uri)
        if (parsed.type === "file") {
          if (part.name) parsed.filename = part.name
          if (part.mimeType) parsed.mime = part.mimeType
        }
        parts.push(parsed)

        break
      }

      case "resource": {
        const resource = part.resource
        if ("text" in resource && typeof resource.text === "string") {
          if (!isWellFormedUnicode(resource.text)) {
            throw RequestError.invalidParams(
              { sessionID, index, type: part.type, field: "text", uri: resource.uri },
              `Invalid ACP embedded resource text at prompt index ${index}: ${LONE_SURROGATE_MESSAGE}`,
            )
          }
          parts.push({
            type: "text",
            text: resource.text,
          })
        } else if ("blob" in resource && typeof resource.blob === "string") {
          const parsed = parseUri(resource.uri ?? "")
          const filename = parsed.type === "file" ? parsed.filename : "file"
          const mime = resource.mimeType ?? "application/octet-stream"
          let bytes: Buffer
          try {
            bytes = decodeMcpResourceBlob(resource.blob, `ACP embedded resource ${resource.uri}`)
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (message.includes("invalid base64")) {
              throw RequestError.invalidParams({ sessionID, index, field: "blob", uri: resource.uri }, message)
            }
            throw error
          }
          parts.push({ type: "blob", bytes, filename, mime })
        } else {
          throw RequestError.invalidParams(
            { sessionID, index, type: part.type },
            `Unsupported ACP embedded resource at prompt index ${index}: expected text or blob content`,
          )
        }
        break
      }

      default: {
        const unsupportedType = String((part as { type?: unknown }).type ?? "<unknown>")
        throw RequestError.invalidParams(
          {
            sessionID,
            index,
            type: unsupportedType,
            supportedTypes: ACP_SUPPORTED_PROMPT_BLOCK_TYPES,
          },
          `Unsupported ACP prompt content block type "${unsupportedType}" at index ${index}`,
        )
      }
    }
  }
  return parts
}

export abstract class AcpPromptAgent extends AcpEvents {
  protected abstract loadPrimarySurface(
    directory: string,
    sessionID: string,
    messages?: readonly SessionMessageResponse[],
    options?: { mutableOperation?: AcpMutableOperation; interactiveOperation?: AcpInteractiveOperation },
  ): Promise<AcpPrimarySurface>
  private readonly prompts = new Map<string, PromptOccurrence>()

  async prompt(params: PromptRequest) {
    const sessionID = parseAcpSessionID(params.sessionId)
    const previous = this.prompts.get(sessionID)
    if (previous) {
      throw RequestError.invalidParams({ sessionID }, "A prompt is already active in this session")
    }
    const occurrence: PromptOccurrence = {
      inputMessageID: Identifier.ascending("message"), controller: new AbortController(), done: new AbortController(),
    }
    this.prompts.set(sessionID, occurrence)
    const signal = AbortSignal.any([this.eventAbort.signal, occurrence.controller.signal])
    try {
      return await this.runPrompt(params, occurrence, signal)
    } catch (error) {
      if (!occurrence.directory && signal.aborted) return { stopReason: "cancelled" as const, _meta: {} }
      const invalidParams = mapAcpInvalidParamsError(error)
      if (invalidParams) throw invalidParams
      throw error
    } finally {
      occurrence.done.abort()
      if (this.prompts.get(sessionID) === occurrence) this.prompts.delete(sessionID)
    }
  }

  private async runPrompt(params: PromptRequest, occurrence: PromptOccurrence, signal: AbortSignal) {
    const sessionID = params.sessionId
    const { inputMessageID } = occurrence
    signal.throwIfAborted()
    const blocks = validateBlocks(params)
    const state = this.sessionManager.get(sessionID)
    const { cwd: directory, modeId, variant } = state
    if (typeof modeId !== "string" || modeId.length === 0) {
      throw new Error(`ACP session ${sessionID} has no initialized primary assistant mode`)
    }
    const primarySurface = await this.loadPrimarySurface(directory, sessionID, undefined, {
      mutableOperation: "session.prompt",
    })
    const agent = resolveAcpPrimaryMode({
      availableModes: primarySurface.availableModes,
      currentModeID: modeId,
      defaultModeID: primarySurface.defaultModeID,
    })

    signal.throwIfAborted()
    const cmd = (() => {
      const text = params.prompt
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("")
        .trim()
      if (!text.startsWith("/")) return

      const separator = /\s+/.exec(text)
      if (!separator) return { name: text.slice(1), args: "" }
      return { name: text.slice(1, separator.index), args: text.slice(separator.index + separator[0].length) }
    })()

    // Registered commands own their names, including "compact". Resolve before importing attachments.
    if (cmd && !(await Instance.provide({ directory, fn: () => Command.find(cmd.name, sessionID) }))) {
      if (cmd.name !== "compact") {
        throw RequestError.invalidParams({ command: cmd.name }, `Unknown command: ${cmd.name}`)
      }
      signal.throwIfAborted()
      const index = params.prompt.findIndex(part => part.type !== "text")
      if (index !== -1) {
        throw RequestError.invalidParams(
          { sessionID, index, type: params.prompt[index]!.type, supportedTypes: ["text"] },
          `Built-in /compact accepts only text at prompt index ${index}`,
        )
      }
      const compactionRequest = crypto.randomUUID()
      const { model } = await effectiveAcpSelection({ ...state, modeId: agent })
      signal.throwIfAborted()
      occurrence.compactionRequest = compactionRequest
      occurrence.directory = directory
      const response = await this.config.sdk.session.summarize({
        sessionID,
        focus: cmd.args || undefined,
        directory,
        providerID: model.providerID,
        modelID: model.modelID,
      }, {
        signal: this.eventAbort.signal,
        headers: { "x-opencorvus-compaction-request": compactionRequest },
      })
      occurrence.done.abort()
      const cancellation = await occurrence.cancellation
      await sendUsageUpdate(this.connection, this.sdk, sessionID, directory)
      return acpCompactionResponse({ sessionID, response, cancellation })
    }

    const parts: Array<
      { type: "text"; text: string } | { type: "file"; url: string; filename: string; mime: string }
    > = []
    for (const [index, block] of blocks.entries()) {
      signal.throwIfAborted()
      if (block.type === "blob") {
        const { filename, mime, bytes } = block
        const uploaded = await this.sdk.attachment.create(
          { directory, filename, body: new Blob([bytes], { type: mime }) },
          { headers: { "Content-Type": mime }, throwOnError: false, signal },
        )
        if (uploaded.error !== undefined || !uploaded.data) {
          const uploadContext = { sessionID, index, field: "blob", filename, mime }
          const mappedInvalid = mapAcpInvalidParamsError(
            uploaded.error,
            uploadContext,
            uploaded.response?.status,
          )
          if (mappedInvalid) throw mappedInvalid
          throw RequestError.internalError(
            { ...uploadContext, error: uploaded.error },
            "OpenCorvus attachment upload failed",
          )
        }
        parts.push({ type: "file", url: uploaded.data.url, filename, mime })
      } else if (!cmd || params.prompt[index]!.type !== "text") parts.push(block)
    }

    signal.throwIfAborted()
    occurrence.directory = directory
    const selection = {
      sessionID,
      messageID: inputMessageID,
      agent,
      directory,
      ...(variant !== undefined ? { variant } : {}),
    }
    const response = cmd
      ? await this.sdk.session.command({
          ...selection,
          command: cmd.name,
          arguments: cmd.args,
          ...(parts.length ? { parts } : {}),
          model: state.model && state.model.providerID + "/" + state.model.modelID,
        }, { signal: this.eventAbort.signal })
      : await this.sdk.session.prompt({ ...selection, model: state.model, parts }, { signal: this.eventAbort.signal })
    occurrence.done.abort()
    const cancellation = await occurrence.cancellation
    // Admission can be withdrawn before an assistant exists. Only the
    // acknowledged interrupt for this same input can settle that conflict.
    if (
      cancellation?.disposition === "cancelled" &&
      response.error && "name" in response.error &&
      response.error.name === "PublicSessionPromptIdentityConflictError" &&
      response.error.data.sessionID === sessionID &&
      response.error.data.messageID === inputMessageID
    ) return { stopReason: "cancelled" as const, _meta: {} }
    if (cmd && response.error) {
      const invalidArguments = Command.ArgumentsError.Schema.safeParse(response.error)
      if (invalidArguments.success) {
        throw RequestError.invalidParams(
          { sessionID, inputMessageID, error: invalidArguments.data },
          invalidArguments.data.data.message,
        )
      }
    }
    await sendUsageUpdate(this.connection, this.sdk, sessionID, directory)
    const listed = await this.sdk.session
      .messages({ sessionID, directory }, { signal: this.eventAbort.signal })
      .catch(() => undefined)
    return acpPromptResponse({ sessionID, inputMessageID, response, messages: listed?.data, cancellation })
  }

  async cancel(params: CancelNotification) {
    const sessionID = parseAcpSessionID(params.sessionId)
    const occurrence = this.prompts.get(sessionID)
    if (!occurrence) return
    occurrence.controller.abort()
    const directory = occurrence.directory
    if (!directory || occurrence.done.signal.aborted) return
    occurrence.cancellation ??= this.interrupt(sessionID, directory, occurrence)
    await occurrence.cancellation
  }

  protected override async cancelSessionTurn(sessionID: string): Promise<void> {
    if (this.prompts.has(sessionID)) {
      await this.cancel({ sessionId: sessionID })
      return
    }
    await super.cancelSessionTurn(sessionID)
  }

  private async interrupt(sessionID: string, directory: string, occurrence: PromptOccurrence): Promise<CancellationOutcome> {
    const { compactionRequest, done } = occurrence
    while (!done.signal.aborted) {
      let receipt: { data?: boolean; error?: unknown; response?: { status?: number } }
      try {
        receipt = await this.sdk.session.abort({
          sessionID, directory,
          ...(!compactionRequest && { expectedInputMessageID: occurrence.inputMessageID }),
        }, {
          throwOnError: false,
          signal: this.eventAbort.signal,
          ...(compactionRequest && { headers: { "x-opencorvus-compaction-request": compactionRequest } }),
        })
      } catch (error) {
        return {
          disposition: done.signal.aborted ? "already_settled" : "pending",
          error,
        }
      }
      if (receipt.error !== undefined) {
        return {
          disposition: done.signal.aborted ? "already_settled" : "pending",
          error: receipt.error,
          status: receipt.response?.status,
        }
      }
      const result = cancellationDisposition(receipt.data === true, done.signal.aborted)
      if (result !== "pending") return { disposition: result }
      // The public request may still be admitting this exact input. Never
      // broaden a declined abort to a session-wide interrupt.
      await sleepAbortable(50, done.signal)
    }
    return { disposition: "already_settled" }
  }
}
