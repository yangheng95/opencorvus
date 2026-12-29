import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { RequestError, type Agent as ACPAgent, type AgentSideConnection, type AvailableCommand, type AuthenticateRequest, type AuthMethod, type ForkSessionRequest, type ForkSessionResponse, type InitializeRequest, type InitializeResponse, type ListSessionsRequest, type ListSessionsResponse, type LoadSessionRequest, type NewSessionRequest, type ResumeSessionRequest, type ResumeSessionResponse, type SessionInfo, type SetSessionConfigOptionRequest, type SetSessionModeRequest, type SetSessionModeResponse } from "@agentclientprotocol/sdk"
import type { ACPConfig, ACPSessionState } from "./types"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { AgentRoleContract } from "@/agent/role-contract"
import { rightSidebarConversationAgentID } from "@/chat/identity"
import { Installation } from "@/installation"
import { Message } from "@/session"
import { Command } from "@/command"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { LoadAPIKeyError } from "ai"
import fuzzysort from "fuzzysort"
import { Provider } from "@/provider/provider"
import type { OpenCorvusClient, SessionMessageResponse } from "@opencorvus-ai/sdk"
import { log, sendUsageUpdate } from "./agent-usage"
import { effectiveAcpSelection, resolveAcpPrimaryMode, resolvePersistedAcpPrimaryMode, decodeAcpSessionListCursor, parseAcpAbsoluteCwd, parseAcpSessionID, type AcpSessionListCursor, type AcpPrimarySurface, buildAvailableModels, modelVariants, selectableAcpModes, modelConfigOptions, buildVariantMeta } from "./agent-options"
import { mapAcpInvalidParamsError, mapAcpSessionLookupError, assertAcpInteractiveSession, assertAcpMutableSession, type AcpInteractiveOperation, type AcpMutableOperation } from "./session"
import { parseAcpMcpServersRecord } from "./mcp-servers"
import { isInteractivePublicSessionKind } from "@/mission/public-session-authority"
import { withKeyedLock } from "@/util/lock"

import { AcpPromptAgent } from "./agent-prompt"
export { ACP_SUPPORTED_PROMPT_BLOCK_TYPES } from "./agent-prompt"

export namespace ACP {

  export async function init({ sdk: _sdk }: { sdk: OpenCorvusClient }) {
    return {
      create: (connection: AgentSideConnection, fullConfig: ACPConfig) => {
        return new Agent(connection, fullConfig)
      },
    }
  }

  export class Agent extends AcpPromptAgent implements ACPAgent {
    private readonly selectionLocks = new Map<string, Promise<unknown>>()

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
      parseAcpMcpServersRecord(params.mcpServers)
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
      parseAcpMcpServersRecord(params.mcpServers)

      try {
        const messages = await this.loadSessionHistory(directory, sessionId)
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages, {
          interactiveOperation: "session.load",
        })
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
        let cursor =
          params.cursor === undefined || params.cursor === null ? undefined : decodeAcpSessionListCursor(params.cursor)
        const sessions: SessionInfo[] = []
        let nextCursor: string | undefined
        const pageLimit = 100
        while (sessions.length < pageLimit) {
          const { data: page, response } = await this.sdk.session.listGlobal(
            {
              directory,
              roots: "true",
              archived: "true",
              limit: pageLimit,
              cursorUpdated: cursor?.updated,
              cursorSessionID: cursor?.sessionID,
            },
            { throwOnError: true },
          )
          for (const session of page) {
            if (!isInteractivePublicSessionKind(session.kind)) continue
            sessions.push({
              sessionId: session.id,
              cwd: session.directory ?? "",
              title: session.title,
              updatedAt: new Date(session.time.updated).toISOString(),
            })
          }
          const updated = response.headers.get("x-next-cursor-updated")
          const sessionID = response.headers.get("x-next-cursor-session-id")
          if (updated !== null && sessionID !== null) {
            cursor = { updated: Number(updated), sessionID }
            nextCursor = JSON.stringify(cursor)
            if (sessions.length > 0) break
          } else {
            nextCursor = undefined
            break
          }
        }
        return nextCursor !== undefined ? { sessions, nextCursor } : { sessions }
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
      parseAcpMcpServersRecord(mcpServers)
      let sessionId: string | undefined

      try {
        const sourceSession = await this.sdk.session
          .get({ sessionID: sourceSessionId, directory }, { throwOnError: false })
          .then(({ data, error }) => {
            if (error !== undefined) {
              mapAcpSessionLookupError(sourceSessionId, "session.fork", error)
            }
            if (!data) throw new Error(`Session ${sourceSessionId} identity response missing`)
            return data
          })
        assertAcpInteractiveSession(sourceSession, "session.prompt", "session.fork")

        const forked = await this.sdk.session
          .fork(
            {
              sessionID: sourceSessionId,
              directory,
              body: {},
            },
            { throwOnError: false },
          )
          .then((response) => {
            if (response.error !== undefined) {
              mapAcpSessionLookupError(sourceSessionId, "session.fork", response.error)
            }
            return response.data
          })

        if (!forked) {
          throw new Error("Fork session returned no data")
        }

        sessionId = forked.id

        const messages = await this.loadSessionHistory(directory, sessionId)
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages, {
          interactiveOperation: "session.fork",
        })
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
      parseAcpMcpServersRecord(mcpServers)

      try {
        const messages = await this.loadSessionHistory(directory, sessionId)
        const primarySurface = await this.loadPrimarySurface(directory, sessionId, messages, {
          interactiveOperation: "session.resume",
        })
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

    protected async loadPrimarySurface(
      directory: string,
      sessionID?: string,
      messages?: readonly SessionMessageResponse[],
      options?: { mutableOperation?: AcpMutableOperation; interactiveOperation?: AcpInteractiveOperation },
    ): Promise<AcpPrimarySurface> {
      return Instance.provide({
        directory,
        persistRegistration: false,
        fn: async () => {
          const config = await Config.get()
          const primaries = await PrimaryAssistantRegistry.list({ config })
          const session = sessionID
            ? await this.sdk.session.get({ sessionID, directory }, { throwOnError: false }).then(({ data, error }) => {
                if (error !== undefined) {
                  mapAcpSessionLookupError(sessionID, "session.get", error)
                }
                if (!data) throw new Error(`Session ${sessionID} identity response missing`)
                if (options?.mutableOperation) assertAcpMutableSession(data, options.mutableOperation)
                else {
                  const requested = options?.interactiveOperation ?? "session.prompt"
                  assertAcpInteractiveSession(data, "session.prompt", requested)
                }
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
        if (input.state.variant !== undefined) input.state.variant = null
      }
      const base = `${model.providerID}/${model.modelID}`
      if (!availableModels.has(base)) {
        const provider = providers.find((entry) => entry.id === model.providerID)
        const suggestions = provider
          ? fuzzysort.go(model.modelID, Object.keys(provider.models), { limit: 3 }).map((match) => match.target)
          : []
        throw new Provider.ModelNotFoundError({
          providerID: model.providerID,
          modelID: model.modelID,
          suggestions,
        })
      }
      const modes = {
        availableModes: selectableAcpModes(input.primarySurface, input.state.modeId),
        currentModeId: input.state.modeId,
      }

      const mcpServers = parseAcpMcpServersRecord(params.mcpServers)

      const result = {
        sessionId,
        configOptions: modelConfigOptions(variant ? `${base}/${variant}` : base, availableModels),
        modes,
        _meta: buildVariantMeta({ model, variant, availableVariants }),
      }

      const preparation = Instance.provide({ directory, fn: () =>
        HostSessionMcpRuntime.attachSessionServers(sessionId, mcpServers, this.eventAbort.signal, async () => {
          const availableCommands = await this.projectAvailableCommands(sessionId)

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
      const sessionID = parseAcpSessionID(params.sessionId)
      return withKeyedLock(this.selectionLocks, sessionID, async () => {
        try {
          const session = this.sessionManager.get(sessionID)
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
          assertAcpMutableSession(persisted.data, "session.set_config_option")
          const providersRes = await this.sdk.config.providers({ directory: session.cwd }, { throwOnError: false })
          if (providersRes.error !== undefined || !providersRes.data) {
            throw providersRes.error ?? new Error("Failed to load providers for ACP session")
          }
          const providers = providersRes.data.providers

          const availableModels = buildAvailableModels(providers)
          const selection = availableModels.get(params.value)
          if (!selection) {
            const slash = params.value.indexOf("/")
            if (slash > 0 && slash < params.value.length - 1) {
              const lastSlash = params.value.lastIndexOf("/")
              const basePrefix = lastSlash > slash ? params.value.slice(0, lastSlash) : undefined
              if (!basePrefix || !availableModels.has(basePrefix)) {
                const parsed = Provider.parseModel(params.value)
                const provider = providers.find((entry) => entry.id === parsed.providerID)
                const candidates = provider
                  ? Object.keys(provider.models)
                  : providers.map((entry) => entry.id)
                const suggestions = fuzzysort
                  .go(provider ? parsed.modelID : parsed.providerID, candidates, { limit: 3, threshold: -10000 })
                  .map((match) => match.target)
                const mapped = mapAcpInvalidParamsError(
                  new Provider.ModelNotFoundError({
                    providerID: parsed.providerID,
                    modelID: parsed.modelID,
                    suggestions,
                  }),
                  {
                    configId: params.configId,
                    value: params.value,
                  },
                )
                if (mapped) throw mapped
              }
            }
            throw RequestError.invalidParams({ configId: params.configId, value: params.value })
          }
          const baseModelId = `${selection.model.providerID}/${selection.model.modelID}`
          const explicitVariant = selection.variant ?? null
          const storedOverlay =
            persisted.data.metadata &&
            typeof persisted.data.metadata === "object" &&
            !Array.isArray(persisted.data.metadata) &&
            persisted.data.metadata.configOverlay &&
            typeof persisted.data.metadata.configOverlay === "object" &&
            !Array.isArray(persisted.data.metadata.configOverlay)
              ? (persisted.data.metadata.configOverlay as {
                  agent?: Record<string, { model?: unknown; variant?: unknown } | null>
                })
              : undefined
          const agentClears = Object.entries(storedOverlay?.agent ?? {}).flatMap(([id, agent]) => {
            if (!agent || typeof agent !== "object") return []
            const reset = {
              ...(agent.model !== undefined ? { model: null } : {}),
              ...(agent.variant !== undefined ? { variant: null } : {}),
            }
            return Object.keys(reset).length ? [[id, reset] as const] : []
          })
          const configUpdate = await this.sdk.session.config.update(
            {
              sessionID: session.id,
              directory: session.cwd,
              model: baseModelId,
              variant: explicitVariant,
              ...(agentClears.length ? { agent: Object.fromEntries(agentClears) } : {}),
            },
            { throwOnError: false },
          )
          if (configUpdate.error !== undefined || !configUpdate.data) {
            mapAcpSessionLookupError(
              session.id,
              "session.config.update",
              configUpdate.error ?? new Error(`Failed to persist model selection for session ${session.id}`),
            )
          }
          const persistedStateVariant = selection.variant === undefined ? null : undefined
          const effective = await effectiveAcpSelection({
            ...session,
            model: undefined,
            variant: persistedStateVariant,
          })
          this.sessionManager.setModel(session.id, undefined)
          this.sessionManager.setVariant(session.id, persistedStateVariant)
          const availableVariants = modelVariants(availableModels, effective.model)
          const effectiveVariant =
            effective.variant && availableVariants.includes(effective.variant) ? effective.variant : undefined
          const effectiveBaseModelId = `${effective.model.providerID}/${effective.model.modelID}`
          const currentModelId = effectiveVariant ? `${effectiveBaseModelId}/${effectiveVariant}` : effectiveBaseModelId

          return {
            configOptions: modelConfigOptions(currentModelId, availableModels),
            _meta: buildVariantMeta({
              model: effective.model,
              variant: effectiveVariant,
              availableVariants,
            }),
          }
        } catch (error) {
          this.throwACPRequestError(error)
        }
      })
    }

    async setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse | void> {
      const sessionID = parseAcpSessionID(params.sessionId)
      return withKeyedLock(this.selectionLocks, sessionID, async () => {
        try {
          const session = this.sessionManager.get(sessionID)
          const primarySurface = await this.loadPrimarySurface(session.cwd, session.id, undefined, {
            mutableOperation: "session.set_mode",
          })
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
          const providersRes = await this.sdk.config.providers({ directory: session.cwd }, { throwOnError: false })
          if (providersRes.error !== undefined || !providersRes.data) {
            throw providersRes.error ?? new Error("Failed to load providers for ACP session")
          }
          const models = buildAvailableModels(providersRes.data.providers)
          const { model, variant } = await effectiveAcpSelection({
            ...session,
            modeId,
          })
          this.sessionManager.setMode(session.id, modeId)
          const options = modelVariants(models, model)
          const base = `${model.providerID}/${model.modelID}`
          await this.connection.sessionUpdate({ sessionId: session.id, update: {
            sessionUpdate: "config_option_update",
            configOptions: modelConfigOptions(variant && options.includes(variant) ? `${base}/${variant}` : base, models),
          } })
        } catch (error) {
          this.throwACPRequestError(error)
        }
      })
    }

  }
}
