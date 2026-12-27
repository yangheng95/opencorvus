import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { RequestError, type Agent as ACPAgent, type AgentSideConnection, type AvailableCommand, type AuthenticateRequest, type AuthMethod, type CancelNotification, type ForkSessionRequest, type ForkSessionResponse, type InitializeRequest, type InitializeResponse, type ListSessionsRequest, type ListSessionsResponse, type LoadSessionRequest, type NewSessionRequest, type PromptRequest, type ResumeSessionRequest, type ResumeSessionResponse, type SessionInfo, type SetSessionConfigOptionRequest, type SetSessionModeRequest, type SetSessionModeResponse } from "@agentclientprotocol/sdk"
import { sleepAbortable } from "@/util/abort"
import { acpCompactionResponse, acpPromptResponse, cancellationDisposition, type CancellationDisposition } from "./prompt-response"
import type { ACPConfig, ACPSessionState } from "./types"
import { Identifier } from "../id/id"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { AgentRoleContract } from "@/agent/role-contract"
import { rightSidebarConversationAgentID } from "@/chat/identity"
import { Installation } from "@/installation"
import { Message } from "@/session"
import { Command } from "@/command"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { LoadAPIKeyError } from "ai"
import type { OpenCorvusClient, SessionMessageResponse } from "@opencorvus-ai/sdk"
import { decodeMcpResourceBlob } from "@/mcp/resource-content"
import { log, sendUsageUpdate } from "./agent-usage"
import { effectiveAcpSelection, resolveAcpPrimaryMode, resolvePersistedAcpPrimaryMode, decodeAcpSessionListCursor, parseAcpAbsoluteCwd, parseAcpSessionID, type AcpSessionListCursor, type AcpPrimarySurface, buildAvailableModels, modelVariants, selectableAcpModes, modelConfigOptions, buildVariantMeta } from "./agent-options"
import { parseUri, isHttpUri } from "./agent-content"
import { AcpEvents } from "./agent-events"
import { mapAcpInvalidParamsError, mapAcpSessionLookupError } from "./session"

type PromptOccurrence = {
  inputMessageID: string
  controller: AbortController
  done: AbortController
  directory?: string
  compactionRequest?: string
  cancellation?: Promise<CancellationDisposition>
}

export const ACP_SUPPORTED_PROMPT_BLOCK_TYPES = ["text", "image", "resource", "resource_link"] as const

export namespace ACP {

  export async function init({ sdk: _sdk }: { sdk: OpenCorvusClient }) {
    return {
      create: (connection: AgentSideConnection, fullConfig: ACPConfig) => {
        return new Agent(connection, fullConfig)
      },
    }
  }

  export class Agent extends AcpEvents implements ACPAgent {

    async initialize(params: InitializeRequest): Promise<InitializeResponse> {
      log.info("initialize", { protocolVersion: params.protocolVersion })

      const authMethod: AuthMethod = {
        description: "Run `opencorvus auth login` in the terminal",
        name: "Login with opencorvus",
        id: "opencorvus-login",
      }

      // If client supports terminal-auth capability, use that instead.
      if (params.clientCapabilities?._meta?.["terminal-auth"] === true) {
        authMethod._meta = {
          "terminal-auth": {
            command: "opencorvus",
            args: ["auth", "login"],
            label: "OpenCorvus Login",
          },
        }
      }

      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: {
            http: true,
            sse: true,
          },
          promptCapabilities: {
            embeddedContext: true,
            image: true,
          },
          sessionCapabilities: {
            fork: {},
            list: {},
            resume: {},
          },
        },
        authMethods: authMethod._meta ? [authMethod] : [],
        agentInfo: {
          name: "OpenCorvus",
          version: Installation.VERSION,
        },
      }
    }

    async authenticate(_params: AuthenticateRequest) {
      throw RequestError.methodNotFound("authenticate")
    }

    async newSession(params: NewSessionRequest) {
      const directory = parseAcpAbsoluteCwd(params.cwd)
      let sessionId: string | undefined
      try {
        const primarySurface = await this.loadPrimarySurface(directory)
        const modeId = resolveAcpPrimaryMode({
          availableModes: primarySurface.availableModes,
          defaultModeID: primarySurface.defaultModeID,
        })

        const state = await this.sessionManager.prepareCreate(directory, params.mcpServers, undefined, modeId)
        sessionId = state.id

        log.info("creating_session", { sessionId, mcpServers: params.mcpServers.length })

        const load = await this.loadSessionMode(
          {
            cwd: directory,
            mcpServers: params.mcpServers,
            sessionId,
          },
          { primarySurface, state },
        )

        return {
          sessionId,
          configOptions: load.configOptions,
          modes: load.modes,
          _meta: load._meta,
        }
      } catch (e) {
        return await this.cleanupRejectedSessionInitializationAndThrow({
          errorValue: e,
          sessionId,
          directory,
          deletePersistent: sessionId !== undefined,
        })
      }
    }

    async loadSession(params: LoadSessionRequest) {
      const directory = parseAcpAbsoluteCwd(params.cwd)
      const sessionId = parseAcpSessionID(params.sessionId)

      try {
        const messages = await this.loadSessionHistory(directory, sessionId)
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages)
        const modeId = resolvePersistedAcpPrimaryMode({ ...primarySurface, messages })

        const state = await this.sessionManager.prepareLoad(sessionId, directory, params.mcpServers, undefined, modeId)

        log.info("load_session", { sessionId, mcpServers: params.mcpServers.length })

        const result = await this.loadSessionMode(
          {
            cwd: directory,
            mcpServers: params.mcpServers,
            sessionId,
          },
          { primarySurface, state, messages, replay: true },
        )

        return result
      } catch (e) {
        return await this.cleanupRejectedSessionInitializationAndThrow({
          errorValue: e,
          sessionId,
          directory,
          deletePersistent: false,
        })
      }
    }

    async listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
      try {
        const directory = params.cwd === undefined || params.cwd === null ? undefined : parseAcpAbsoluteCwd(params.cwd)
        const cursor =
          params.cursor === undefined || params.cursor === null ? undefined : decodeAcpSessionListCursor(params.cursor)
        const { data: page, response } = await this.sdk.session.listGlobal(
          {
            directory,
            roots: "true",
            archived: "true",
            limit: 100,
            cursorUpdated: cursor?.updated,
            cursorSessionID: cursor?.sessionID,
          },
          { throwOnError: true },
        )
        const sessions: SessionInfo[] = page.map((session) => ({
          sessionId: session.id,
          cwd: session.directory ?? "",
          title: session.title,
          updatedAt: new Date(session.time.updated).toISOString(),
        }))
        const updated = response.headers.get("x-next-cursor-updated")
        const sessionID = response.headers.get("x-next-cursor-session-id")
        if (updated !== null && sessionID !== null) {
          const next: AcpSessionListCursor = { updated: Number(updated), sessionID }
          return { sessions, nextCursor: JSON.stringify(next) }
        }
        return { sessions }
      } catch (e) {
        const mappedInvalid = mapAcpInvalidParamsError(e, { operation: "session.listGlobal" })
        if (mappedInvalid) throw mappedInvalid
        const error = Message.fromError(e, {
          providerID: "unknown",
        })
        if (LoadAPIKeyError.isInstance(error)) {
          throw RequestError.authRequired()
        }
        throw e
      }
    }

    async unstable_forkSession(params: ForkSessionRequest): Promise<ForkSessionResponse> {
      const directory = parseAcpAbsoluteCwd(params.cwd)
      const sourceSessionId = parseAcpSessionID(params.sessionId)
      const mcpServers = params.mcpServers ?? []
      let sessionId: string | undefined

      try {

        const forked = await this.sdk.session
          .fork(
            {
              sessionID: sourceSessionId,
              directory,
            },
            { throwOnError: true },
          )
          .then((x) => x.data)

        if (!forked) {
          throw new Error("Fork session returned no data")
        }

        sessionId = forked.id

        const messages = await this.loadSessionHistory(directory, sessionId)
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages)
        const modeId = resolvePersistedAcpPrimaryMode({ ...primarySurface, messages })
        const state = await this.sessionManager.prepareLoad(sessionId, directory, mcpServers, undefined, modeId)

        log.info("fork_session", { sessionId, mcpServers: mcpServers.length })

        const mode = await this.loadSessionMode(
          {
            cwd: directory,
            mcpServers,
            sessionId,
          },
          { primarySurface, state, messages, replay: true },
        )

        return mode
      } catch (e) {
        return await this.cleanupRejectedSessionInitializationAndThrow({
          errorValue: e,
          sessionId,
          directory,
          deletePersistent: sessionId !== undefined,
        })
      }
    }

    async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
      const directory = parseAcpAbsoluteCwd(params.cwd)
      const sessionId = parseAcpSessionID(params.sessionId)
      const mcpServers = params.mcpServers ?? []

      try {
        const messages = await this.loadSessionHistory(directory, sessionId)
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages)
        const modeId = resolvePersistedAcpPrimaryMode({ ...primarySurface, messages })
        const state = await this.sessionManager.prepareLoad(sessionId, directory, mcpServers, undefined, modeId)

        log.info("resume_session", { sessionId, mcpServers: mcpServers.length })

        const result = await this.loadSessionMode(
          {
            cwd: directory,
            mcpServers,
            sessionId,
          },
          { primarySurface, state, messages },
        )

        return result
      } catch (e) {
        return await this.cleanupRejectedSessionInitializationAndThrow({
          errorValue: e,
          sessionId,
          directory,
          deletePersistent: false,
        })
      }
    }

    private async loadPrimarySurface(
      directory: string,
      sessionID?: string,
      messages?: readonly SessionMessageResponse[],
    ): Promise<AcpPrimarySurface> {
      return Instance.provide({
        directory,
        fn: async () => {
          const config = await Config.get()
          const primaries = await PrimaryAssistantRegistry.list({ config })
          const session = sessionID
            ? await this.sdk.session.get({ sessionID, directory }, { throwOnError: false }).then(({ data, error }) => {
                if (error !== undefined) {
                  mapAcpSessionLookupError(sessionID, "session.get", error)
                }
                if (!data) throw new Error(`Session ${sessionID} identity response missing`)
                return data
              })
            : undefined
          let boundModeID: string | undefined = session ? rightSidebarConversationAgentID(session) : undefined
          if (session && AgentRoleContract.isRoleID(session.kind)) {
            const role = AgentRoleContract.get(session.kind)
            if (role.controlSurface === "primary" && role.sessionKind === session.kind) boundModeID = role.id
          }
          const scopedPrimaries = boundModeID ? primaries.filter((primary) => primary.name === boundModeID) : primaries
          const history = sessionID && boundModeID === undefined
            ? messages ?? await this.loadSessionHistory(directory, sessionID)
            : []
          const usedModeIDs = new Set(history.flatMap((message) => message.info.role === "user" ? [message.info.agent] : []))
          const availableModes = scopedPrimaries
            .map((primary) => ({
              id: primary.name,
              name: primary.name,
              description: primary.description,
            }))
          const selectableModeIDs = scopedPrimaries
            .filter((primary) => boundModeID !== undefined || primary.hidden !== true || usedModeIDs.has(primary.name))
            .map((primary) => primary.name)
          const defaultModeID = boundModeID ?? await PrimaryAssistantRegistry.defaultID({ config })
          return { availableModes, selectableModeIDs, defaultModeID }
        },
      })
    }

    private async loadSessionHistory(directory: string, sessionId: string): Promise<SessionMessageResponse[]> {
      return this.sdk.session
        .messages(
          {
            sessionID: sessionId,
            directory,
          },
          { throwOnError: false },
        )
        .then((response) => {
          if (response.error !== undefined) {
            mapAcpSessionLookupError(sessionId, "session.messages", response.error)
          }
          if (!Array.isArray(response.data)) {
            throw new Error(`Session ${sessionId} history response missing messages`)
          }
          return response.data
        })
    }

    private async loadSessionMode(
      params: LoadSessionRequest,
      input: {
        primarySurface: AcpPrimarySurface
        state: ACPSessionState
        messages?: SessionMessageResponse[]
        replay?: boolean
      },
    ) {
      const directory = params.cwd
      const { model, variant: inherited } = await effectiveAcpSelection(input.state)
      const sessionId = params.sessionId

      const providers = await this.sdk.config.providers({ directory }).then((x) => x.data!.providers)
      const availableModels = buildAvailableModels(providers)
      const availableVariants = modelVariants(availableModels, model)
      let variant = inherited
      if (variant && !availableVariants.includes(variant)) {
        variant = undefined
        input.state.variant = undefined
      }
      const base = `${model.providerID}/${model.modelID}`
      const modes = {
        availableModes: selectableAcpModes(input.primarySurface, input.state.modeId),
        currentModeId: input.state.modeId,
      }

      const mcpServers: Record<string, Config.Mcp> = Object.create(null)
      for (const server of params.mcpServers) {
        if ("type" in server && server.type === "acp") {
          throw RequestError.invalidParams({
            name: server.name,
            type: server.type,
            message: "MCP-over-ACP transport is not supported",
          })
        }
        if ("type" in server) {
          mcpServers[server.name] = {
            url: server.url,
            transport: server.type === "http" ? "streamable-http" : "sse",
            headers: server.headers.reduce<Record<string, string>>((acc, { name, value }) => {
              acc[name] = value
              return acc
            }, {}),
            type: "remote",
          }
        } else {
          mcpServers[server.name] = {
            type: "local",
            command: [server.command, ...server.args],
            environment: server.env.reduce<Record<string, string>>((acc, { name, value }) => {
              acc[name] = value
              return acc
            }, {}),
          }
        }
      }

      const result = {
        sessionId,
        configOptions: modelConfigOptions(variant ? `${base}/${variant}` : base, availableModels),
        modes,
        _meta: buildVariantMeta({ model, variant, availableVariants }),
      }

      const preparation = Instance.provide({ directory, fn: () =>
        HostSessionMcpRuntime.attachSessionServers(sessionId, mcpServers, this.eventAbort.signal, async () => {
          const commands = await Command.catalog(sessionId)
          const availableCommands = commands.map(({ name, description, hints, arguments: args }): AvailableCommand => {
            const command = { name, description: description ?? "" }
            const placeholders = args?.map(({ name, required }) => (required ? `<${name}>` : `[${name}]`))
            const hint = placeholders?.join(" ") ?? (hints.length > 0 ? "[arguments]" : "")
            return hint ? { ...command, input: { hint } } : command
          })
          if (!availableCommands.some(({ name }) => name === "compact")) {
            availableCommands.push({ name: "compact", description: "compact the session" })
          }

          if (input.replay) {
            for (const message of input.messages ?? []) await this.processMessage(message, directory)
          }
          if (input.messages) await sendUsageUpdate(this.connection, this.sdk, sessionId, directory, input.messages)
          const pending = await this.pendingPermissions(sessionId, directory)
          return (detach) => {
            this.sessionManager.commit(input.state)
            this.serverAttachments.set(sessionId, detach)
            for (const permission of pending) this.projectPermissionRequest(permission, sessionId)
            void this.hydrateActiveSessions()
            const availableCommandsTimer = setTimeout(() => {
              if (this.eventAbort.signal.aborted || this.serverAttachments.get(sessionId) !== detach) return
              void this.connection
                .sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "available_commands_update",
                    availableCommands,
                  },
                })
                .catch((error) => {
                  log.error("failed to send available commands update", { error, sessionId })
                })
            }, 0)
            availableCommandsTimer.unref?.()
          }
        }),
      })
      this.preparingAttachments.add(preparation)
      try {
        await preparation
        return result
      } finally {
        this.preparingAttachments.delete(preparation)
      }
    }

    private async cleanupRejectedSessionInitializationAndThrow(params: {
      errorValue: unknown
      sessionId: string | undefined
      directory: string
      deletePersistent: boolean
    }): Promise<never> {
      try {
        if (params.deletePersistent && params.sessionId) {
          await this.sdk.session.delete(
            { sessionID: params.sessionId, directory: params.directory },
            { throwOnError: true },
          )
        }
      } catch (cleanupError) {
        throw new AggregateError(
          [params.errorValue, cleanupError],
          `ACP session initialization cleanup failed for ${params.sessionId ?? "uncreated session"}`,
        )
      }
      this.throwACPRequestError(params.errorValue)
    }

    private throwACPRequestError(errorValue: unknown): never {
      const invalidParams = mapAcpInvalidParamsError(errorValue)
      if (invalidParams) throw invalidParams
      const error = Message.fromError(errorValue, {
        providerID: "unknown",
      })
      if (LoadAPIKeyError.isInstance(error)) {
        throw RequestError.authRequired()
      }
      throw errorValue
    }

    async setSessionConfigOption(params: SetSessionConfigOptionRequest) {
      if (params.configId !== "model" || typeof params.value !== "string") {
        throw RequestError.invalidParams({ configId: params.configId, value: params.value })
      }
      const session = this.sessionManager.get(parseAcpSessionID(params.sessionId))
      const persisted = await this.sdk.session.get(
        { sessionID: session.id, directory: session.cwd },
        { throwOnError: false },
      )
      if (persisted.error !== undefined || !persisted.data) {
        this.sessionManager.restore(session.id, undefined)
        mapAcpSessionLookupError(
          session.id,
          "session.get",
          persisted.error ?? new Error(`Session not found: ${session.id}`),
        )
      }
      const providers = await this.sdk.config
        .providers({ directory: session.cwd }, { throwOnError: true })
        .then((x) => x.data!.providers)

      const availableModels = buildAvailableModels(providers)
      const selection = availableModels.get(params.value)
      if (!selection) {
        throw RequestError.invalidParams({ configId: params.configId, value: params.value })
      }
      this.sessionManager.setModel(session.id, selection.model)
      this.sessionManager.setVariant(session.id, selection.variant)
      const effective = await effectiveAcpSelection({
        ...session,
        model: selection.model,
        variant: selection.variant,
      })
      const availableVariants = modelVariants(availableModels, effective.model)
      const effectiveVariant =
        effective.variant && availableVariants.includes(effective.variant) ? effective.variant : undefined
      const baseModelId = `${effective.model.providerID}/${effective.model.modelID}`
      const currentModelId = effectiveVariant ? `${baseModelId}/${effectiveVariant}` : baseModelId

      return {
        configOptions: modelConfigOptions(currentModelId, availableModels),
        _meta: buildVariantMeta({
          model: effective.model,
          variant: effectiveVariant,
          availableVariants,
        }),
      }
    }

    async setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse | void> {
      const session = this.sessionManager.get(parseAcpSessionID(params.sessionId))
      const primarySurface = await this.loadPrimarySurface(session.cwd, session.id)
      const availableModes = selectableAcpModes(primarySurface, session.modeId)
      if (!availableModes.some((mode) => mode.id === params.modeId)) {
        throw RequestError.invalidParams({
          sessionId: session.id,
          modeId: params.modeId,
          availableModeIds: availableModes.map((mode) => mode.id),
        }, "Requested primary assistant is not selectable for this session")
      }
      const modeId = resolveAcpPrimaryMode({
        availableModes,
        currentModeID: params.modeId,
        defaultModeID: primarySurface.defaultModeID,
      })
      const { model, variant } = await effectiveAcpSelection({ ...session, modeId })
      const providers = await this.sdk.config.providers({ directory: session.cwd }, { throwOnError: true })
      const models = buildAvailableModels(providers.data.providers)
      const options = modelVariants(models, model)
      const base = `${model.providerID}/${model.modelID}`
      this.sessionManager.setMode(session.id, modeId)
      await this.connection.sessionUpdate({ sessionId: session.id, update: {
        sessionUpdate: "config_option_update",
        configOptions: modelConfigOptions(variant && options.includes(variant) ? `${base}/${variant}` : base, models),
      } })
    }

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
      const state = this.sessionManager.get(sessionID)
      const { cwd: directory, modeId, variant } = state
      if (typeof modeId !== "string" || modeId.length === 0) {
        throw new Error(`ACP session ${sessionID} has no initialized primary assistant mode`)
      }
      const primarySurface = await this.loadPrimarySurface(directory, sessionID)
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
      for (const [index, part] of params.prompt.entries()) {
        signal.throwIfAborted()
        switch (part.type) {
          case "text":
            if (!cmd) parts.push({ type: "text", text: part.text })
            break
          case "image": {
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

          case "resource_link":
            const parsed = parseUri(part.uri)
            if (parsed.type === "file") {
              if (part.name) parsed.filename = part.name
              if (part.mimeType) parsed.mime = part.mimeType
            }
            parts.push(parsed)

            break

          case "resource": {
            const resource = part.resource
            if ("text" in resource && typeof resource.text === "string") {
              parts.push({
                type: "text",
                text: resource.text,
              })
            } else if ("blob" in resource && typeof resource.blob === "string") {
              const parsed = parseUri(resource.uri ?? "")
              const filename = parsed.type === "file" ? parsed.filename : "file"
              const mime = resource.mimeType ?? "application/octet-stream"
              const bytes = decodeMcpResourceBlob(resource.blob, `ACP embedded resource ${resource.uri}`)
              const { data: reference } = await this.sdk.attachment.create(
                { directory, filename, body: new Blob([bytes], { type: mime }) },
                { headers: { "Content-Type": mime }, throwOnError: true, signal },
              )
              parts.push({
                type: "file",
                url: reference.url,
                filename,
                mime,
              })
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

      signal.throwIfAborted()
      occurrence.directory = directory
      const selection = { sessionID, messageID: inputMessageID, agent, directory, variant }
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
        cancellation === "cancelled" &&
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
      return acpPromptResponse({ sessionID, inputMessageID, response })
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

    private async interrupt(sessionID: string, directory: string, occurrence: PromptOccurrence): Promise<CancellationDisposition> {
      const { compactionRequest, done } = occurrence
      while (!done.signal.aborted) {
        const receipt = await this.sdk.session.abort({
          sessionID, directory,
          ...(!compactionRequest && { expectedInputMessageID: occurrence.inputMessageID }),
        }, {
          throwOnError: true,
          signal: this.eventAbort.signal,
          ...(compactionRequest && { headers: { "x-opencorvus-compaction-request": compactionRequest } }),
        })
        const result = cancellationDisposition(receipt.data, done.signal.aborted)
        if (result !== "pending") return result
        // The public request may still be admitting this exact input. Never
        // broaden a declined abort to a session-wide interrupt.
        await sleepAbortable(50, done.signal)
      }
      return "already_settled"
    }
  }
}
