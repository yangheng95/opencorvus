import { GenomeRepositoryCorruptError, domainError } from "@/rsi/types"
import { LLMActivityAbortedError } from "@/llm/activity"
import { SearchPatternTooComplexError } from "@opencorvus-ai/util/unicode-search"
import { TaskExecutionIneligibleError } from "@/engine/task"
import { AttachmentReceiptMismatchError } from "@/engine/user-upload-parts"
import { SkillOwnershipError } from "@/skill/installed-inventory"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProcessAbortedError } from "@opencorvus-ai/util/process"
import { HTTPException } from "hono/http-exception"
import type { Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"
import { Log } from "../util/log"
import { Database, NotFoundError } from "../storage/db"
import { archiveTargetChangedStatus, badRequestBody } from "./error"

const log = Log.create({ service: "server" })
const requestIDs = new WeakMap<object, string>()
const REQUEST_ID_CONTEXT_KEY = "opencorvusRequestID"
const PUBLIC_UNKNOWN_ERROR_MESSAGE = "Internal server error. See x-opencorvus-request-id for diagnostics."

type NamedErrorLike = Error & {
  name: string
  toObject(): { name: string; data: unknown }
}

function isNamedErrorLike(err: unknown): err is NamedErrorLike {
  if (err instanceof NamedError) return true
  if (!err || typeof err !== "object") return false
  const candidate = err as { name?: unknown; toObject?: unknown }
  return typeof candidate.name === "string" && typeof candidate.toObject === "function"
}

const MAX_EXPLICIT_REQUEST_ID_LENGTH = 200
const IDEMPOTENT_REQUEST_ID_HEADERS = [
  "x-opencorvus-request-id",
  "Idempotency-Key",
  "X-Request-Id",
] as const
export const requestIdentitySources =
  `requestID in the body or one of the supported headers (${IDEMPOTENT_REQUEST_ID_HEADERS.join(", ")})`
export const requestIdentityParameters = IDEMPOTENT_REQUEST_ID_HEADERS.map((name) => ({
  name,
  in: "header" as const,
  required: false,
  description: "Stable request identifier for retries. All supplied request identifiers must agree.",
  schema: {
    type: "string" as const,
    minLength: 1,
    maxLength: MAX_EXPLICIT_REQUEST_ID_LENGTH,
    pattern: "^[^,]*[^,\\s][^,]*$",
  },
}))

export function readExplicitRequestIDHeader(
  raw: string | undefined,
  maxLength = MAX_EXPLICIT_REQUEST_ID_LENGTH,
  headerName = "x-opencorvus-request-id",
): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new HTTPException(400, { message: `${headerName} header must not be blank` })
  }
  if (trimmed.includes(",")) {
    throw new HTTPException(400, {
      message: `${headerName} header must be a single identifier without commas`,
    })
  }
  if (trimmed.length > maxLength) {
    throw new HTTPException(400, {
      message: `${headerName} header must be at most ${maxLength} characters`,
    })
  }
  if (!isWellFormedUnicode(trimmed)) {
    throw new HTTPException(400, {
      message: `${headerName} header: ${LONE_SURROGATE_MESSAGE}`,
    })
  }
  return trimmed
}

export const REQUIRED_REQUEST_IDENTITY_EXTENSION = "x-opencorvus-required-request-identity"
export const requiredRequestIdentityOperationMetadata = {
  parameters: requestIdentityParameters,
  [REQUIRED_REQUEST_IDENTITY_EXTENSION]: true as const,
}

export function resolveIdempotentRequestID(
  c: { req: { header(name: string): string | undefined } },
  bodyRequestID?: string,
  sourceLabel = "requestID body",
): string | undefined {
  const candidates: Array<{ source: string; value: string }> = []
  for (const headerName of IDEMPOTENT_REQUEST_ID_HEADERS) {
    const value = readExplicitRequestIDHeader(c.req.header(headerName), MAX_EXPLICIT_REQUEST_ID_LENGTH, headerName)
    if (value !== undefined) candidates.push({ source: `${headerName} header`, value })
  }
  const normalizedBody = bodyRequestID?.trim() || undefined
  if (normalizedBody !== undefined) {
    if (!isWellFormedUnicode(normalizedBody)) {
      throw new HTTPException(400, {
        message: `${sourceLabel}: ${LONE_SURROGATE_MESSAGE}`,
      })
    }
    candidates.push({ source: sourceLabel, value: normalizedBody })
  }
  const first = candidates[0]
  if (!first) return undefined
  for (let index = 1; index < candidates.length; index += 1) {
    const next = candidates[index]!
    if (next.value !== first.value) {
      throw new HTTPException(400, {
        message: `Conflicting ${first.source} and ${next.source} values`,
      })
    }
  }
  return first.value
}

export function requireIdempotentRequestID(
  c: { req: { header(name: string): string | undefined } },
  bodyRequestID?: string,
  sourceLabel = "requestID body",
): string {
  const resolved = resolveIdempotentRequestID(c, bodyRequestID, sourceLabel)
  if (resolved) return resolved
  throw new HTTPException(400, {
    message: `Missing required request identity: provide ${requestIdentitySources}`,
  })
}

export function requestID(c: { req: { header(name: string): string | undefined }; res: Response }) {
  const honoContext = c as typeof c & {
    get?(key: string): unknown
    set?(key: string, value: string): void
  }
  const contextValue = honoContext.get?.(REQUEST_ID_CONTEXT_KEY)
  if (typeof contextValue === "string" && contextValue) return contextValue
  const requestContext = (c.req as typeof c.req & { raw?: object }).raw ?? (c as object)
  const existing = requestIDs.get(requestContext)
  if (existing) return existing
  const id = crypto.randomUUID()
  requestIDs.set(requestContext, id)
  honoContext.set?.(REQUEST_ID_CONTEXT_KEY, id)
  return id
}

const NAMED_ERROR_STATUS: ReadonlyMap<string, ContentfulStatusCode> = new Map<string, ContentfulStatusCode>([
  archiveTargetChangedStatus,
  ["ArchivedSessionMutationError", 409],
  ["AttachmentMediaTypeConflictError", 409],
  ["AttachmentProjectBoundaryError", 403],
  ["AttachmentInvalidImageError", 422],
  ["AttachmentImageRenditionError", 422],
  ["ContinuousGoalError", 409],
  ["ChannelIngressOutcomeUnknownError", 409],
  ["ChannelIngressProcessingError", 409],
  ["ChannelIngressOwnerConflictError", 409],
  ["ChannelIngressPayloadConflictError", 409],
  ["ChannelIngressProjectContextConflictError", 409],
  ["ChannelAttachmentConfigError", 400],
  ["McpConfigInvalidError", 400],
  ["McpCatalogBindingStaleError", 409],
  ["SchedulerProjectOwnerError", 409],
  ["WorktreeOccurrenceChangedError", 409],
  ["WorktreeDirtyError", 409],
  ["WorktreeUnmergedError", 409],
  ["WorktreeStartupOutcomeUnknownError", 409],
  ["QuickNoteRevisionConflictError", 409],
  ["NotFoundError", 404],
  ["WorktreeOwnershipObservationError", 503],
  ["DatabaseUnavailableError", 503],
  ["RuntimeExecutionAdmissionClosedError", 503],
  ["PluginInitializationUnavailableError", 503],
  ["AuthReadError", 503],
  ["ConfigReadError", 503],
  ["ConfigJsonError", 409],
  ["ConfigInvalidError", 409],
  ["APIError", 502],
  ["CompactionSummaryInvalidError", 502],
  ["CompactionContinuationMissingError", 502],
  ["SkillMarketUpstreamError", 502],
  ["SkillMarketSourceUnavailableError", 400],
  ["SkillLocalSourceError", 400],
  ["SkillInvalidError", 400],
  ["SkillImportError", 400],
  ["SkillSelectionError", 400],
  ["SkillMountReferenceError", 400],
  ["ExpertSquadReplacementSkillMountConflictError", 409],
  ["ExpertSquadCatalogConflictError", 409],
  ["GitCheckpointInputConflictError", 409],
  ["ProviderInUseByAutomationError", 409],
  ["ConfigFrontmatterError", 400],
  ["LogFileNotFoundError", 404],
  ["ProviderModelNotFoundError", 400],
  ["ConfigCandidateValidationError", 400],
  ["ProjectConfigDisabledError", 400],
  ["ConversationCapabilityInvalidAssignmentError", 400],
  ["ProviderAuthOAuthExchangeActiveError", 409],
  ["ProviderAuthOAuthExchangeUncertainError", 409],
  ["ProviderCredentialExchangeReplacedError", 409],
  ["ProviderCredentialExchangeFailedError", 409],
  ["DirectoryRequiredError", 400],
  ["RequestOriginForbiddenError", 403],
  ["InvalidInitGitParameterError", 400],
  ["OwnedPromptControllersError", 409],
  ["SessionCreateReplayConflictError", 409],
  ["SessionProvisionReplayConflictError", 409],
  ["PublicSessionExecutionBusyError", 409],
  ["PublicSessionPromptIdentityConflictError", 409],
  ["SessionInboxItemNotPendingError", 409],
  ["SessionInboxEditUnsupportedError", 400],
  ["SessionInboxEditConflictError", 409],
  ["SessionInboxClearConflictError", 409],
  ["SessionInboxMoveConflictError", 409],
  ["SessionInboxSteerUnavailableError", 409],
  ["SessionInboxRequestConflictError", 409],
  ["SessionDeletionFenceError", 409],
  ["SessionDeletionInProgressError", 409],
  ["SessionDeletionRuntimeNotSettledError", 409],
  ["ProjectConversationCreationConflictError", 409],
  ["ProjectConversationCreationUnavailableError", 410],
  ["GlobalChatStartIdentityConflictError", 409],
  ["AnonymousProjectPromotionError", 400],
  ["InvalidDirectoryError", 400],
  ["ProjectDirectoryIntegrityError", 400],
  ["ProjectGitDiscoveryError", 400],
  ["ProjectRegisteredDirectoryConflictError", 409],
  ["ProjectDuplicateWorktreeIdentityError", 409],
  ["ProjectDurableAdmissionClosedError", 409],
  ["ProjectDeletePendingError", 409],
  ["ProjectDeletionCleanupDatabaseMismatchError", 409],
  ["WorkspaceLifecycleIdentityConflictError", 409],
  ["WorkspaceLifecycleAdmissionConflictError", 409],
  ["WorkspaceLifecyclePendingError", 409],
  ["ChildSessionConfigError", 400],
  ["SideChatSourceError", 400],
  ["SideChatIdentityIntegrityError", 409],
  ["SessionForkReplayConflictError", 409],
  ["TaskBoundSessionForkError", 409],
  ["IncompleteSessionForkError", 409],
  ["RewindPreviewStaleError", 409],
  ["WorktreeNotGitError", 412],
  ["VcsPrerequisiteError", 412],
  ["OperatorSteerTargetError", 400],
  ["OperatorSteerRequestConflictError", 409],
  ["QuestionRequestAbandonedError", 410],
  ["QuestionAlreadyResolvedError", 409],
  ["SessionRuntimeContractMissingError", 410],
  ["TaskEmptyMessageError", 400],
  ["TaskOperatorMessageRequestConflictError", 409],
  ["ExternalChildTaskLineageError", 400],
  ["TaskCreatorAuthorityError", 400],
  ["TaskCreatorSessionError", 400],
  ["GlobalTaskRequestIdentityRequiredError", 400],
  ["PromptProfileNotFoundError", 400],
  ["PromptProfilePackageCorruptError", 400],
  ["TaskGlobalProjectBindingError", 409],
  ["TaskChannelBindingProjectConflictError", 409],
  ["TaskChannelBindingGlobalCreationConflictError", 409],
  ["TaskCancellationIncompleteError", 409],
  ["MissionExecutionClosingError", 409],
  ["MissionExecutionWakeClosedError", 409],
  ["MissionExecutionWakeInputConflictError", 409],
  ["MissionExecutionOccurrenceConflictError", 409],
  ["MissionDispatchDraftConflictError", 409],
  ["MissionDraftEditConflictError", 409],
  ["MissionDraftCreationConflictError", 409],
  ["MissionDraftCreationUnavailableError", 410],
  ["MissionDeleteRetentionRequestedError", 409],
  ["MissionDeleteRetentionOwnedError", 409],
  ["MissionSessionAuthorityError", 409],
  ["RootSessionExecutionAuthorityError", 409],
  ["PublicSessionKindAuthorityError", 400],
  ["EmptySessionCompactionError", 400],
  ["TaskBoundSessionDeletionError", 409],
  ["TaskPackageRevisionBindingError", 409],
  ["TaskExpectedPackageDigestConflictError", 409],
  ["TaskCreationContractConflictError", 409],
  ["TaskCreationIdentityConflictError", 409],
  ["TaskCreationAcceptedTargetUnavailableError", 410],
  ["GlobalCreationAllocationConflictError", 409],
  ["GlobalCreationAcceptedTargetConflictError", 409],
  ["GlobalCreationAcceptedTargetUnavailableError", 410],
  ["GlobalCreationAllocatedProjectUnavailableError", 410],
  ["SessionSecurityTransitionConflict", 409],
  ["TaskPromptProfileImmutableError", 409],
  ["MissingModelConfigError", 400],
  ["ControlMessageOwnerDeletedError", 410],
  ["ControlExecutionInterruptedError", 409],
  ["ControlProviderError", 502],
  ["NonCanonicalConfigFileError", 409],
  ["PtyCreateFailedError", 400],
  ["TerminalProfileConfigError", 400],
  ["SystemTerminalConfigError", 400],
  ["FileUploadConflictError", 409],
  ["FileNotFoundError", 404],
  ["FileConflictError", 409],
  ["FileEntryChangedError", 409],
  ["FileWriteConflictError", 409],
  ["ProjectIgnorePolicyError", 400],
  ["ProjectIndexUnavailableError", 503],
  ["PackageUpdateServerNotConfiguredError", 400],
  ["PackageUpdateFetchError", 400],
  ["AutomationRunningConflictError", 409],
  ["AutomationManualRunPendingError", 409],
  ["AutomationManualRunReceiptUnavailableError", 409],
  ["AutomationRevisionConflictError", 409],
  ["AutomationCreationConflictError", 409],
  ["AutomationCreationUnavailableError", 410],
  ["EventJobValidationError", 400],
  ["ChannelIngressValidationError", 400],
  ["ChannelBindingTargetUnavailableError", 410],
  ["AutomationUpdateConflictError", 409],
  ["AutomationDeletionConflictError", 409],
  ["AutomationUpdateUnavailableError", 410],
  ["InvalidAutomationRecurrenceError", 400],
  ["FileInvalidPathError", 400],
  ["InvalidMemoryKeyError", 400],
  ["InvalidMemoryContentError", 400],
  ["ProtectedProjectMemoryError", 403],
  ["RipgrepInvalidQueryError", 400],
  ["PermissionDecisionIneligibleError", 400],
  ["PluginServiceNotFoundError", 404],
  ["PluginServiceRegistrationError", 500],
  ["PluginServiceDuplicateIDError", 500],
  ["MCPOAuthStateError", 400],
  ["QuestionAnswerValidationError", 400],
  ["MCPAuthorizationRequiredError", 409],
  ["MCPConnectionConfigurationChangedError", 409],
  ["MCPConnectionFailedError", 502],
  ["McpPromptTemplateError", 502],
  ["CommandProjectionChangedError", 409],
  ["CommandArgumentsError", 400],
  ["CommandInvalidDefinitionError", 400],
  ["DeclarativeHookBlockedError", 403],
  ["McpAppHostForbiddenError", 403],
  ["ExpertSquadPackageError", 400],
  ["ExpertSquadCatalogCursorInvalidError", 400],
  ["ExpertSquadCatalogRevisionConflictError", 409],
  ["ExpertSquadPackageMutationConflictError", 409],
  ["AuthInvalidProviderKeyError", 400],
  ["MissionSkillRootError", 400],
  ["CompactionCancelledError", 409],
  ["GoalRevisionConflictError", 409],
  ["TaskArtifactImportAuthorityError", 400],
  ["ControlMessageRequestConflictError", 409],
  ["ExecutionCapsuleTreeInspectionConflictError", 409],
  ["GatewayActionForbiddenError", 403],
  ["ProjectDirectoryAdmissionClosedError", 409],
  ["StructuredOutputUnsupportedModelError", 400],
  ["ContextOverflowError", 502],
])

export function namedErrorStatus(err: { name: string }): ContentfulStatusCode {
  const exact = NAMED_ERROR_STATUS.get(err.name)
  if (exact !== undefined) return exact
  if (err.name.startsWith("ProviderAuth")) return 400
  if (err.name.startsWith("Worktree")) return 400
  if (err.name.startsWith("FileUpload")) return 400
  return 500
}

function isAbortError(err: unknown, signal: AbortSignal): boolean {
  if (signal.reason !== undefined && err === signal.reason) return true
  if (!err || typeof err !== "object") return false
  if (err instanceof ProcessAbortedError) return true
  if (err instanceof LLMActivityAbortedError && err.cls === "external_abort") return true
  const candidate = err as { name?: unknown; cls?: unknown; cause?: unknown }
  if (candidate.name === "AbortError" || candidate.name === "ProcessAbortedError") return true
  if (candidate.name === "LLMActivityAbortedError" && candidate.cls === "external_abort") return true
  if (candidate.cause && candidate.cause !== err) return isAbortError(candidate.cause, signal)
  return false
}

function isClientRequestAbortError(err: unknown, c: Context): boolean {
  const signal = (c.req as typeof c.req & { raw?: { signal?: AbortSignal } }).raw?.signal
  if (!signal?.aborted) return false
  return isAbortError(err, signal)
}

export function serverErrorResponse(err: Error | unknown, c: Context): Response | Promise<Response> {
  const id = requestID(c)
  c.header("x-opencorvus-request-id", id)
  if (isClientRequestAbortError(err, c)) {
    log.debug("request aborted by client", {
      requestID: id,
      method: c.req.method,
      path: c.req.path,
    })
    return c.newResponse(null, {
      status: 499 as ContentfulStatusCode,
      headers: { "x-opencorvus-request-id": id },
    })
  }
  if (err instanceof SearchPatternTooComplexError || err instanceof AttachmentReceiptMismatchError) {
    return c.json(badRequestBody(err.message), { status: 400 })
  }
  if (err instanceof TaskExecutionIneligibleError) {
    return c.json(
      {
        name: "TaskExecutionIneligibleError" as const,
        data: {
          taskID: err.taskID,
          message: err.message,
        },
      },
      { status: 409 },
    )
  }
  if (err instanceof SkillOwnershipError) {
    return c.json(
      {
        name: "SkillOwnershipError" as const,
        data: { target: err.target, message: err.message },
      },
      { status: 409 },
    )
  }
  if (err instanceof GenomeRepositoryCorruptError) {
    const fault=domainError(err)
    return c.json(fault.response(),fault.status)
  }
  const normalized = Database.normalizeError(err, `HTTP ${c.req.method} ${c.req.path}`)
  const namedError = isNamedErrorLike(normalized)
  const status = namedError
    ? namedErrorStatus(normalized)
    : normalized instanceof HTTPException
      ? normalized.status
      : 500
  const logErrorValue =
    normalized instanceof Error &&
    (normalized.name === "ProjectConfigCommittedReconcileError" ||
      normalized.name === "GlobalConfigCommittedReconcileError")
      ? {
          name: normalized.name,
          message: normalized.message,
          committed: true,
          failures:
            normalized instanceof AggregateError
              ? normalized.errors.map((failure) => (failure instanceof Error ? failure.message : String(failure)))
              : [],
        }
      : normalized
  log.error("request failed", {
    requestID: id,
    method: c.req.method,
    path: c.req.path,
    statusCode: status,
    error: logErrorValue,
  })
  if (namedError) {
    if (normalized.name === "UnknownError") {
      return c.json(new NamedError.Unknown({ message: publicUnknownErrorMessage() }).toObject(), { status })
    }
    return c.json(normalized.toObject(), { status })
  }
  if (normalized instanceof HTTPException) {
    if (normalized.res) {
      const response = normalized.getResponse()
      const headers = new Headers(response.headers)
      headers.set("x-opencorvus-request-id", id)
      return c.newResponse(response.body, { status: normalized.status, headers })
    }
    const message = normalized.message
    if (normalized.status === 400) {
      return c.json(badRequestBody(message), { status: 400 })
    }
    if (normalized.status === 404) {
      return c.json(new NotFoundError({ message }).toObject(), { status: 404 })
    }
    return c.json(new NamedError.Unknown({ message }).toObject(), { status })
  }
  return c.json(new NamedError.Unknown({ message: publicUnknownErrorMessage() }).toObject(), {
    status: 500,
  })
}

export function publicUnknownErrorMessage(): string {
  return PUBLIC_UNKNOWN_ERROR_MESSAGE
}

export function publicUnknownStreamError() {
  return { type: "error" as const, message: publicUnknownErrorMessage() }
}
