import { RequestError, type McpServer } from "@agentclientprotocol/sdk"
import type { ACPSessionState } from "./types"
import { Log } from "@/util/log"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"

const log = Log.create({ service: "acp-session-manager" })

function structuredValidationIssueMessage(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  for (const item of value) {
    if (!item || typeof item !== "object") continue
    const issue = item as { message?: unknown; path?: unknown }
    if (typeof issue.message !== "string" || !issue.message.trim()) continue
    const pathText =
      Array.isArray(issue.path) && issue.path.length > 0
        ? issue.path.map((segment) => String(segment)).join(".")
        : undefined
    return pathText ? `${pathText}: ${issue.message}` : issue.message
  }
  return undefined
}

export function mapAcpInvalidParamsError(
  error: unknown,
  context?: Record<string, unknown>,
  httpStatus?: number,
): RequestError | undefined {
  if (error instanceof RequestError) return error
  const rec = error && typeof error === "object" ? (error as Record<string, unknown>) : undefined
  const data = rec?.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : undefined
  const name = typeof rec?.name === "string" ? rec.name : undefined
  const reason = typeof data?.reason === "string" ? data.reason : undefined
  const canonicalOperation = typeof data?.canonicalOperation === "string" ? data.canonicalOperation : undefined
  const authorityOperation = typeof data?.operation === "string" ? data.operation : undefined
  const missionID = typeof data?.missionID === "string" ? data.missionID : undefined
  const providerID = typeof data?.providerID === "string" ? data.providerID : undefined
  const modelID = typeof data?.modelID === "string" ? data.modelID : undefined
  const suggestions = Array.isArray(data?.suggestions) ? data.suggestions : undefined
  const configPath = typeof data?.path === "string" ? data.path : undefined
  const issues = Array.isArray(data?.issues) ? data.issues : undefined
  const status =
    httpStatus ??
    (typeof rec?.status === "number"
      ? rec.status
      : typeof data?.statusCode === "number"
        ? data.statusCode
        : undefined)
  const validationIssue = rec?.success === false ? structuredValidationIssueMessage(rec.error) : undefined
  const isStructuredValidationFailure = rec?.success === false && Array.isArray(rec.error)
  const fallbackModelMessage =
    name === "ProviderModelNotFoundError" && providerID && modelID
      ? `Model not found: ${providerID}/${modelID}`
      : name === "ProviderNotFoundError" && providerID
        ? `Provider not found: ${providerID}`
        : undefined
  const message =
    validationIssue ??
    (typeof data?.message === "string"
      ? data.message
      : typeof rec?.message === "string"
        ? rec.message
        : fallbackModelMessage)
  if (
    isStructuredValidationFailure ||
    name === "ProjectDirectoryIntegrityError" ||
    name === "BadRequestError" ||
    name === "CommandArgumentsError" ||
    name === "ValidationError" ||
    name === "ZodError" ||
    name === "ProviderModelNotFoundError" ||
    name === "ProviderNotFoundError" ||
    name === "ConfigInvalidError" ||
    name === "ConfigJsonError" ||
    name === "AttachmentInvalidImageError" ||
    name === "AttachmentMediaTypeConflictError" ||
    name === "MissionSessionAuthorityError" ||
    name === "RootSessionExecutionAuthorityError" ||
    name === "TaskBoundSessionForkError" ||
    name === "PublicSessionKindAuthorityError" ||
    name === "SessionInboxEditUnsupportedError" ||
    name === "ArchivedSessionMutationError" ||
    status === 400 ||
    status === 422
  ) {
    return RequestError.invalidParams(
      {
        ...(context ?? {}),
        ...(name ? { name } : {}),
        ...(reason ? { reason } : {}),
        ...(authorityOperation ? { authorityOperation } : {}),
        ...(canonicalOperation ? { canonicalOperation } : {}),
        ...(missionID ? { missionID } : {}),
        ...(providerID ? { providerID } : {}),
        ...(modelID ? { modelID } : {}),
        ...(suggestions ? { suggestions } : {}),
        ...(configPath ? { path: configPath } : {}),
        ...(issues ? { issues } : {}),
      },
      message ?? (name === "ProjectDirectoryIntegrityError" ? "Invalid working directory" : "Invalid parameters"),
    )
  }
  return undefined
}

export type AcpInteractiveOperation = "session.prompt" | "session.fork" | "session.load" | "session.resume"

export function assertAcpInteractiveSession(
  session: { id: string; kind: string; metadata?: Record<string, unknown> },
  authorityOperation: "session.prompt" | "session.fork" = "session.prompt",
  requestedOperation: AcpInteractiveOperation = authorityOperation,
): void {
  try {
    assertPublicSessionOperationAuthority(
      session as Parameters<typeof assertPublicSessionOperationAuthority>[0],
      authorityOperation,
    )
  } catch (error) {
    const mapped = mapAcpInvalidParamsError(error, { sessionId: session.id, operation: requestedOperation })
    if (mapped) throw mapped
    throw error
  }
}

export type AcpMutableOperation = "session.prompt" | "session.fork" | "session.set_mode" | "session.set_config_option"

export function assertAcpMutableSession(
  session: { id: string; kind: string; metadata?: Record<string, unknown>; time?: { archived?: number } },
  operation: AcpMutableOperation = "session.prompt",
): void {
  assertAcpInteractiveSession(session, operation === "session.fork" ? "session.fork" : "session.prompt")
  if (session.time?.archived !== undefined) {
    throw RequestError.invalidParams(
      {
        sessionId: session.id,
        operation,
        name: "ArchivedSessionMutationError",
        archivedAt: session.time.archived,
      },
      `Session ${session.id} is archived and cannot be modified until restored`,
    )
  }
}

export function mapAcpSessionLookupError(sessionId: string, operation: string, error: unknown): never {
  if (error instanceof RequestError) throw error
  const mappedInvalid = mapAcpInvalidParamsError(error, { sessionId, operation })
  if (mappedInvalid) throw mappedInvalid
  const rec = error && typeof error === "object" ? (error as Record<string, unknown>) : undefined
  const data = rec?.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : undefined
  const name = typeof rec?.name === "string" ? rec.name : undefined
  const status = typeof rec?.status === "number" ? rec.status : typeof data?.statusCode === "number" ? data.statusCode : undefined
  const message =
    typeof data?.message === "string"
      ? data.message
      : typeof rec?.message === "string"
        ? rec.message
        : undefined
  if (name === "NotFoundError" || status === 404) {
    throw RequestError.invalidParams(
      { sessionId, operation, error },
      message ?? `Session not found: ${sessionId}`,
    )
  }
  throw RequestError.internalError(
    { sessionId, operation, error },
    message ?? `OpenCorvus ${operation} request failed`,
  )
}

export class ACPSessionManager {
  private sessions = new Map<string, ACPSessionState>()
  private sdk: OpenCorvusClient

  constructor(sdk: OpenCorvusClient) {
    this.sdk = sdk
  }

  active() {
    return [...this.sessions.values()]
  }

  tryGet(sessionId: string): ACPSessionState | undefined {
    return this.sessions.get(sessionId)
  }

  snapshot(sessionId: string): ACPSessionState | undefined {
    const state = this.sessions.get(sessionId)
    return state ? cloneSessionState(state) : undefined
  }

  restore(sessionId: string, snapshot: ACPSessionState | undefined): void {
    if (snapshot) this.sessions.set(sessionId, cloneSessionState(snapshot))
    else this.sessions.delete(sessionId)
  }

  commit(state: ACPSessionState) {
    this.sessions.set(state.id, state)
    return state
  }

  async create(...args: Parameters<ACPSessionManager["prepareCreate"]>) {
    return this.commit(await this.prepareCreate(...args))
  }

  async prepareCreate(
    cwd: string,
    mcpServers: McpServer[],
    model: ACPSessionState["model"],
    modeId: string,
  ): Promise<ACPSessionState> {
    const session = await this.sdk.session
      .create(
        {
          kind: "assistant",
          directory: cwd,
        },
        { throwOnError: true },
      )
      .then((x) => x.data!)

    const sessionId = session.id
    const resolvedModel = model

    const state: ACPSessionState = {
      id: sessionId,
      cwd,
      mcpServers,
      createdAt: new Date(),
      model: resolvedModel,
      modeId,
    }
    log.info("creating_session", sessionLogSummary(state))

    return state
  }

  async prepareLoad(
    sessionId: string,
    cwd: string,
    mcpServers: McpServer[],
    model: ACPSessionState["model"],
    modeId: string,
  ): Promise<ACPSessionState> {
    const response = await this.sdk.session.get(
      {
        sessionID: sessionId,
        directory: cwd,
      },
      { throwOnError: false },
    )
    if (response.error !== undefined) mapAcpSessionLookupError(sessionId, "session.get", response.error)
    const session = response.data
    if (!session) mapAcpSessionLookupError(sessionId, "session.get", new Error(`Session ${sessionId} identity response missing`))
    assertAcpInteractiveSession(session, "session.prompt")

    const attached = this.tryGet(sessionId)
    const persistedOverlay =
      session.metadata && typeof session.metadata === "object" && !Array.isArray(session.metadata)
        ? (session.metadata as { configOverlay?: { variant?: unknown } }).configOverlay
        : undefined
    const hasPersistedVariant =
      typeof persistedOverlay?.variant === "string" && persistedOverlay.variant.trim().length > 0
    const state: ACPSessionState = {
      id: sessionId,
      cwd,
      mcpServers,
      createdAt: new Date(session.time.created),
      model: model ?? attached?.model,
      variant: hasPersistedVariant ? undefined : attached?.variant,
      modeId,
    }
    log.info("loading_session", sessionLogSummary(state))

    return state
  }

  get(sessionId: string): ACPSessionState {
    const session = this.sessions.get(sessionId)
    if (!session) {
      log.error("session not found", { sessionId })
      const message = `Session not found: ${sessionId}`
      throw RequestError.invalidParams(
        {
          sessionId,
          operation: "session.get",
          error: { name: "NotFoundError", data: { message } },
        },
        message,
      )
    }
    return session
  }

  getModel(sessionId: string) {
    const session = this.get(sessionId)
    return session.model
  }

  setModel(sessionId: string, model: ACPSessionState["model"]) {
    const session = this.get(sessionId)
    session.model = model
    this.sessions.set(sessionId, session)
    return session
  }

  getVariant(sessionId: string) {
    const session = this.get(sessionId)
    return session.variant
  }

  setVariant(sessionId: string, variant?: string | null) {
    const session = this.get(sessionId)
    session.variant = variant
    this.sessions.set(sessionId, session)
    return session
  }

  setMode(sessionId: string, modeId: string) {
    const session = this.get(sessionId)
    session.modeId = modeId
    this.sessions.set(sessionId, session)
    return session
  }
}

function sessionLogSummary(state: ACPSessionState) {
  return {
    id: state.id,
    cwd: state.cwd,
    modeId: state.modeId,
    model: state.model,
    mcpServerCount: state.mcpServers.length,
    createdAt: state.createdAt.toISOString(),
  }
}

function cloneSessionState(input: ACPSessionState): ACPSessionState {
  return structuredClone(input)
}
