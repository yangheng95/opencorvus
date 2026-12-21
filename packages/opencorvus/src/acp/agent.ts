import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { RequestError, type Agent as ACPAgent, type AgentSideConnection, type AvailableCommand, type AuthenticateRequest, type AuthMethod, type CancelNotification, type ForkSessionRequest, type ForkSessionResponse, type InitializeRequest, type InitializeResponse, type ListSessionsRequest, type ListSessionsResponse, type LoadSessionRequest, type NewSessionRequest, type PromptRequest, type ResumeSessionRequest, type ResumeSessionResponse, type SessionInfo, type SetSessionConfigOptionRequest, type SetSessionModeRequest, type SetSessionModeResponse } from "@agentclientprotocol/sdk"
import { acpCompactionResponse, acpPromptResponse } from "./prompt-response"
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
import { defaultModel, resolveAcpPrimaryMode, resolvePersistedAcpPrimaryMode, decodeAcpSessionListCursor, type AcpSessionListCursor, type AcpPrimarySurface, buildAvailableModels, modelVariants, selectableAcpModes, modelConfigOptions, buildVariantMeta } from "./agent-options"
import { parseUri, isHttpUri } from "./agent-content"
import { AcpEvents } from "./agent-events"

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
      const directory = params.cwd
      let sessionId: string | undefined
      try {
        const [model, primarySurface] = await Promise.all([
          defaultModel(this.config, directory),
          this.loadPrimarySurface(directory),
        ])
        const modeId = resolveAcpPrimaryMode({
          availableModes: primarySurface.availableModes,
          defaultModeID: primarySurface.defaultModeID,
        })

        // Store ACP session state
        const state = await this.sessionManager.create(params.cwd, params.mcpServers, model, modeId)
        sessionId = state.id

        log.info("creating_session", { sessionId, mcpServers: params.mcpServers.length })

        const load = await this.loadSessionMode(
          {
            cwd: directory,
            mcpServers: params.mcpServers,
            sessionId,
          },
          { model, primarySurface },
        )

        await this.hydratePendingPermissions(sessionId, directory)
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
          previousState: undefined,
          deletePersistent: sessionId !== undefined,
        })
      }
    }

    async loadSession(params: LoadSessionRequest) {
      const directory = params.cwd
      const sessionId = params.sessionId
      const previousState = this.sessionManager.snapshot(sessionId)
      const previousAttachment = this.serverAttachments.get(sessionId)

      try {
        const [model, messages] = await Promise.all([
          defaultModel(this.config, directory, sessionId),
          this.loadSessionHistory(directory, sessionId),
        ])
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages)
        const modeId = resolvePersistedAcpPrimaryMode({ ...primarySurface, messages })

        // Store ACP session state
        await this.sessionManager.load(sessionId, params.cwd, params.mcpServers, model, modeId)

        log.info("load_session", { sessionId, mcpServers: params.mcpServers.length })

        const result = await this.loadSessionMode(
          {
            cwd: directory,
            mcpServers: params.mcpServers,
            sessionId,
          },
          { model, primarySurface },
        )

        // Replay the same history snapshot used to restore the exact Primary identity.
        for (const msg of messages) {
          log.debug("replay message", msg)
          await this.processMessage(msg, directory)
        }

        await sendUsageUpdate(this.connection, this.sdk, sessionId, directory, messages)
        await this.hydratePendingPermissions(sessionId, directory)

        return result
      } catch (e) {
        return await this.cleanupRejectedSessionInitializationAndThrow({
          errorValue: e,
          sessionId,
          directory,
          previousState,
          previousAttachment,
          deletePersistent: false,
        })
      }
    }

    async listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
      try {
        const cursor =
          params.cursor === undefined || params.cursor === null ? undefined : decodeAcpSessionListCursor(params.cursor)
        const { data: page, response } = await this.sdk.session.listGlobal(
          {
            directory: params.cwd ?? undefined,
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
      const directory = params.cwd
      const mcpServers = params.mcpServers ?? []
      let sessionId: string | undefined
      let previousState: ACPSessionState | undefined

      try {
        const model = await defaultModel(this.config, directory, params.sessionId)

        const forked = await this.sdk.session
          .fork(
            {
              sessionID: params.sessionId,
              directory,
            },
            { throwOnError: true },
          )
          .then((x) => x.data)

        if (!forked) {
          throw new Error("Fork session returned no data")
        }

        sessionId = forked.id
        previousState = this.sessionManager.snapshot(sessionId)
        const messages = await this.loadSessionHistory(directory, sessionId)
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages)
        const modeId = resolvePersistedAcpPrimaryMode({ ...primarySurface, messages })
        await this.sessionManager.load(sessionId, directory, mcpServers, model, modeId)

        log.info("fork_session", { sessionId, mcpServers: mcpServers.length })

        const mode = await this.loadSessionMode(
          {
            cwd: directory,
            mcpServers,
            sessionId,
          },
          { model, primarySurface },
        )

        for (const msg of messages) {
          log.debug("replay message", msg)
          await this.processMessage(msg, directory)
        }

        await sendUsageUpdate(this.connection, this.sdk, sessionId, directory, messages)
        await this.hydratePendingPermissions(sessionId, directory)

        return mode
      } catch (e) {
        return await this.cleanupRejectedSessionInitializationAndThrow({
          errorValue: e,
          sessionId,
          directory,
          previousState,
          deletePersistent: sessionId !== undefined,
        })
      }
    }

    async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
      const directory = params.cwd
      const sessionId = params.sessionId
      const mcpServers = params.mcpServers ?? []
      const previousState = this.sessionManager.snapshot(sessionId)
      const previousAttachment = this.serverAttachments.get(sessionId)

      try {
        const [model, messages] = await Promise.all([
          defaultModel(this.config, directory, sessionId),
          this.loadSessionHistory(directory, sessionId),
        ])
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages)
        const modeId = resolvePersistedAcpPrimaryMode({ ...primarySurface, messages })
        await this.sessionManager.load(sessionId, directory, mcpServers, model, modeId)

        log.info("resume_session", { sessionId, mcpServers: mcpServers.length })

        const result = await this.loadSessionMode(
          {
            cwd: directory,
            mcpServers,
            sessionId,
          },
          { model, primarySurface },
        )

        await sendUsageUpdate(this.connection, this.sdk, sessionId, directory, messages)
        await this.hydratePendingPermissions(sessionId, directory)

        return result
      } catch (e) {
        return await this.cleanupRejectedSessionInitializationAndThrow({
          errorValue: e,
          sessionId,
          directory,
          previousState,
          previousAttachment,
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
                  throw RequestError.internalError({ sessionID, error }, "OpenCorvus session identity request failed")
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
          { throwOnError: true },
        )
        .then((response) => {
          if (!Array.isArray(response.data)) {
            throw new Error(`Session ${sessionId} history response missing messages`)
          }
          return response.data
        })
    }

    private async loadSessionMode(
      params: LoadSessionRequest,
      input: { model: { providerID: string; modelID: string }; primarySurface: AcpPrimarySurface },
    ) {
      const directory = params.cwd
      const model = input.model
      const sessionId = params.sessionId

      const providers = await this.sdk.config.providers({ directory }).then((x) => x.data!.providers)
      const availableModels = buildAvailableModels(providers)
      const availableVariants = modelVariants(availableModels, model)
      let variant = this.sessionManager.getVariant(sessionId)
      if (variant && !availableVariants.includes(variant)) {
        variant = undefined
        this.sessionManager.setVariant(sessionId, undefined)
      }
      const base = `${model.providerID}/${model.modelID}`
      const modes = {
        availableModes: selectableAcpModes(input.primarySurface, this.sessionManager.get(sessionId).modeId),
        currentModeId: this.sessionManager.get(sessionId).modeId,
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

      const commands = await Instance.provide({ directory, fn: async () => {
        const detach = await HostSessionMcpRuntime.attachSessionServers(sessionId, mcpServers, this.eventAbort.signal)
        this.serverAttachments.set(sessionId, detach)
        this.eventAbort.signal.throwIfAborted()
        return Command.catalog(sessionId)
      } })
      const availableCommands = commands.map(({ name, description, hints, arguments: args }): AvailableCommand => {
        const command = { name, description: description ?? "" }
        const placeholders = args?.map(({ name, required }) => (required ? `<${name}>` : `[${name}]`))
        const hint = placeholders?.join(" ") ?? (hints.length > 0 ? "[arguments]" : "")
        return hint ? { ...command, input: { hint } } : command
      })
      if (!availableCommands.some(({ name }) => name === "compact")) {
        availableCommands.push({ name: "compact", description: "compact the session" })
      }

      const availableCommandsTimer = setTimeout(() => {
        if (this.eventAbort.signal.aborted) return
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
      ;(availableCommandsTimer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.()

      return {
        sessionId,
        configOptions: modelConfigOptions(variant ? `${base}/${variant}` : base, availableModels),
        modes,
        _meta: buildVariantMeta({ model, variant, availableVariants }),
      }
    }

    private async cleanupRejectedSessionInitialization(params: {
      sessionId: string | undefined
      directory: string
      previousState: ACPSessionState | undefined
      previousAttachment?: () => Promise<void>
      deletePersistent: boolean
    }) {
      if (!params.sessionId) return
      const detach = this.serverAttachments.get(params.sessionId)
      this.sessionManager.restore(params.sessionId, params.previousState)
      if (detach && detach !== params.previousAttachment) {
        this.serverAttachments.delete(params.sessionId)
        await detach()
      }
      if (!params.deletePersistent) return
      await this.sdk.session.delete(
        {
          sessionID: params.sessionId,
          directory: params.directory,
        },
        { throwOnError: true },
      )
    }

    private async cleanupRejectedSessionInitializationAndThrow(params: {
      errorValue: unknown
      sessionId: string | undefined
      directory: string
      previousState: ACPSessionState | undefined
      previousAttachment?: () => Promise<void>
      deletePersistent: boolean
    }): Promise<never> {
      try {
        await this.cleanupRejectedSessionInitialization(params)
      } catch (cleanupError) {
        throw new AggregateError(
          [params.errorValue, cleanupError],
          `ACP session initialization cleanup failed for ${params.sessionId ?? "uncreated session"}`,
        )
      }
      this.throwACPRequestError(params.errorValue)
    }

    private throwACPRequestError(errorValue: unknown): never {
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
      const session = this.sessionManager.get(params.sessionId)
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

      return {
        configOptions: modelConfigOptions(selection.modelId, availableModels),
        _meta: buildVariantMeta({
          model: selection.model,
          variant: selection.variant,
          availableVariants: modelVariants(availableModels, selection.model),
        }),
      }
    }

    async setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse | void> {
      const session = this.sessionManager.get(params.sessionId)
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
      this.sessionManager.setMode(params.sessionId, modeId)
    }

    private readonly prompts = new Map<string, { inputMessageID: string; controller: AbortController; submitted: boolean }>()

    async prompt(params: PromptRequest) {
      const sessionID = params.sessionId
      const previous = this.prompts.get(sessionID)
      if (previous && !previous.controller.signal.aborted) {
        throw RequestError.invalidParams({ sessionID }, "A prompt is already active in this session")
      }
      const occurrence = { inputMessageID: Identifier.ascending("message"), controller: new AbortController(), submitted: false }
      this.prompts.set(sessionID, occurrence)
      const signal = AbortSignal.any([this.eventAbort.signal, occurrence.controller.signal])
      try {
        return await this.runPrompt(params, occurrence, signal)
      } catch (error) {
        if (!occurrence.submitted && signal.aborted) return { stopReason: "cancelled" as const, _meta: {} }
        throw error
      } finally {
        if (this.prompts.get(sessionID) === occurrence) this.prompts.delete(sessionID)
      }
    }

    private async runPrompt(params: PromptRequest, occurrence: { inputMessageID: string; submitted: boolean }, signal: AbortSignal) {
      const sessionID = params.sessionId
      const { inputMessageID } = occurrence
      signal.throwIfAborted()
      const { cwd: directory, model: current, variant, modeId } = this.sessionManager.get(sessionID)
      const model = current ?? (await defaultModel(this.config, directory, sessionID))
      signal.throwIfAborted()
      if (!current) {
        this.sessionManager.setModel(sessionID, model)
      }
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
        const response = await this.config.sdk.session.summarize({
          sessionID,
          focus: cmd.args || undefined,
          directory,
          providerID: model.providerID,
          modelID: model.modelID,
        }, { signal })
        signal.throwIfAborted()
        await sendUsageUpdate(this.connection, this.sdk, sessionID, directory)
        return acpCompactionResponse({ sessionID, response })
      }

      const parts: Array<
        { type: "text"; text: string } | { type: "file"; url: string; filename: string; mime: string }
      > = []
      for (const part of params.prompt) {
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
              throw new Error(`Unsupported ACP image URI: ${part.uri ?? "<missing>"}`)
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
            }
            break
          }

          default:
            break
        }
      }

      signal.throwIfAborted()
      occurrence.submitted = true
      const selection = { sessionID, messageID: inputMessageID, agent, directory, variant }
      const response = cmd
        ? await this.sdk.session.command({
            ...selection,
            command: cmd.name,
            arguments: cmd.args,
            ...(parts.length ? { parts } : {}),
            model: model.providerID + "/" + model.modelID,
          }, { signal: this.eventAbort.signal })
        : await this.sdk.session.prompt({ ...selection, model, parts }, { signal: this.eventAbort.signal })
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
      const occurrence = this.prompts.get(params.sessionId)
      if (!occurrence) return
      occurrence.controller.abort()
      if (!occurrence.submitted) return
      const session = this.sessionManager.get(params.sessionId)
      await this.config.sdk.session.abort(
        {
          sessionID: params.sessionId,
          directory: session.cwd,
          expectedInputMessageID: occurrence.inputMessageID,
        },
        { throwOnError: true },
      )
    }
  }

}
