import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { committedMutationReceipt, GlobalConfigCommittedReconcileError } from "@/config/core"
import { Info as ConfigInfo } from "@/config/schema"
import type { Context } from "hono"
import { ArchiveTargetChangedError, ArchivedSessionMutationError } from "@/session/archive-target"
import { resolver } from "hono-openapi"
import z from "zod"
import { RUNTIME_EXECUTION_KINDS } from "../runtime/execution-settlement"
import { SkillMarket } from "../skill/market"
import {
  MissionSessionAuthorityError,
  PublicSessionKindAuthorityError,
  RootSessionExecutionAuthorityError,
} from "../mission/public-session-authority"
import { TaskGlobalProjectBindingError } from "@/engine/task-project-error"
import {
  IncompleteSessionForkError,
  RewindPreviewStaleError,
  SessionForkReplayConflictError,
  TaskBoundSessionForkError,
} from "../session/fork-errors"
import { ExpertSquadCatalogCursorInvalidError, ExpertSquadCatalogRevisionConflictError } from "../expert-squad/catalog-cursor"
import { StructuredOutputUnsupportedModelError } from "@/session/assistant-contract"

export const archiveTargetChangedStatus = [ArchiveTargetChangedError.name, 409] as const

type NamedErrorBranch = string | z.ZodType

function namedErrorBranch(entry: NamedErrorBranch) {
  if (typeof entry !== "string") return entry
  if (entry === ArchiveTargetChangedError.name) return ArchiveTargetChangedError.Schema
  return z.object({
    name: z.literal(entry),
    data: z.record(z.string(), z.unknown()),
  })
}

function namedErrorSchema(name: string) {
  return resolver(namedErrorBranch(name).meta({ ref: name }))
}

function namedErrorUnionSchema(first: NamedErrorBranch, ...rest: NamedErrorBranch[]) {
  const schema = namedErrorBranch(first)
  if (rest.length === 0) return resolver(schema)
  return resolver(z.union([schema, ...rest.map(namedErrorBranch)]))
}

export function committedConfigReceiptSchema<
  Name extends "GlobalConfigCommittedReconcileError" | "ProjectConfigCommittedReconcileError",
>(name: Name) {
  return z.object({
    name: z.literal(name),
    data: z.object({
      committed: z.literal(true),
      config: ConfigInfo,
      message: z.string(),
      failures: z.array(z.string()),
    }),
  })
}

const BAD_REQUEST_ISSUE_SCHEMA = z
  .object({
    code: z.string().optional(),
    path: z.array(z.union([z.string(), z.number()])).optional(),
    message: z.string(),
  })
  .strict()

export const BAD_REQUEST_SCHEMA = z
  .object({
    data: z.object({ message: z.string() }).strict(),
    error: z.array(BAD_REQUEST_ISSUE_SCHEMA),
    success: z.literal(false),
  })
  .strict()
  .meta({ ref: "BadRequestError" })

export const ExpertSquadCatalogInvalidRequestSchema = z.union([BAD_REQUEST_SCHEMA, ExpertSquadCatalogCursorInvalidError.Schema])

export const ExpertSquadCatalogCursorErrorResponses = {
  400: {
    description: "Invalid Expert Squad catalog request or cursor",
    content: {
      "application/json": { schema: resolver(ExpertSquadCatalogInvalidRequestSchema) },
    },
  },
  409: {
    description: "The Expert Squad catalog changed; request the first page again",
    content: { "application/json": { schema: resolver(ExpertSquadCatalogRevisionConflictError.Schema) } },
  },
}

export const SkillMarketInputErrorResponse = {
  description: "Invalid Skill Market input or unavailable source",
  content: {
    "application/json": {
      schema: resolver(z.union([BAD_REQUEST_SCHEMA, SkillMarket.SourceUnavailableError.Schema])),
    },
  },
} as const

const WORKTREE_OWNERSHIP_OBSERVATION_SCHEMA = z
  .object({
    name: z.literal("WorktreeOwnershipObservationError"),
    data: z
      .object({
        operation: z.string(),
        code: z.string(),
        scope: z.string(),
        message: z.string(),
      })
      .strict(),
  })
  .strict()
  .meta({ ref: "WorktreeOwnershipObservationError" })

const AUTH_READ_ERROR_SCHEMA = z
  .object({
    name: z.literal("AuthReadError"),
    data: z
      .object({
        operation: z.literal("read_saved_credentials"),
        reason: z.enum(["io", "malformed_json", "invalid_credential"]),
        message: z.string(),
      })
      .strict(),
  })
  .strict()
  .meta({ ref: "AuthReadError" })

const ERRORS = {
  400: {
    description: "Bad request",
    content: {
      "application/json": {
        schema: resolver(BAD_REQUEST_SCHEMA),
      },
    },
  },
  404: {
    description: "Not found",
    content: {
      "application/json": {
        schema: namedErrorUnionSchema("NotFoundError"),
      },
    },
  },
  410: {
    description: "Session runtime contract no longer present",
    content: {
      "application/json": {
        schema: namedErrorSchema("SessionRuntimeContractMissingError"),
      },
    },
  },
  500: {
    description: "Internal server error",
    content: {
      "application/json": {
        schema: namedErrorSchema("UnknownError"),
      },
    },
  },
  502: {
    description: "Upstream service failure",
    content: {
      "application/json": {
        schema: namedErrorSchema("SkillMarketUpstreamError"),
      },
    },
  },
  503: {
    description: "Required ownership authority could not be observed safely",
    content: {
      "application/json": {
        schema: resolver(WORKTREE_OWNERSHIP_OBSERVATION_SCHEMA),
      },
    },
  },
} as const

export function errors(...codes: (keyof typeof ERRORS)[]) {
  return Object.fromEntries(codes.map((code) => [code, ERRORS[code]]))
}

type RequestIssue = {
  readonly message: string
  readonly code?: unknown
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[]
}

export function operatorErrorSchema<TCode extends z.ZodType<string>>(code: TCode, ref: string) {
  return z
    .strictObject({
      success: z.literal(false),
      data: z.strictObject({
        code,
        message: z.string(),
        details: z.record(z.string(), z.unknown()).optional(),
      }),
      error: z
        .array(
          z.strictObject({
            code,
            message: z.string(),
          }),
        )
        .min(1),
    })
    .meta({ ref })
}

export function operatorErrorBody<TCode extends string>(input: {
  code: TCode
  message: string
  details?: Record<string, unknown>
}) {
  return {
    success: false as const,
    data: {
      code: input.code,
      message: input.message,
      ...(input.details !== undefined ? { details: input.details } : {}),
    },
    error: [{ code: input.code, message: input.message }],
  }
}

export function badRequestBody(message: string, issues: readonly RequestIssue[] = [{ message }]) {
  return {
    data: { message },
    error: issues.map((issue) => ({
      ...(typeof issue.code === "string" ? { code: issue.code } : {}),
      ...(issue.path
        ? {
            path: issue.path.map((segment) => {
              const key = typeof segment === "object" ? segment.key : segment
              return typeof key === "symbol" ? String(key) : key
            }),
          }
        : {}),
      message: issue.message,
    })),
    success: false as const,
  }
}

export function namedErrorResponse(description: string, first: NamedErrorBranch, ...rest: NamedErrorBranch[]) {
  return {
    description,
    content: {
      "application/json": {
        schema: namedErrorUnionSchema(first, ...rest),
      },
    },
  }
}

export const HookBlockedResponse = namedErrorResponse(
  "A declarative hook blocked the requested operation",
  "DeclarativeHookBlockedError",
)

export const PermissionDecisionBadRequest = badRequestOrNamedErrorResponse(
  "Invalid permission reply or ineligible decision",
  "PermissionDecisionIneligibleError",
)

export const TaskModelResolutionBadRequest = badRequestOrNamedErrorResponse(
  "Invalid task request, model configuration, or unavailable provider model",
  "MissingModelConfigError",
  "ProviderModelNotFoundError",
  "ConfigCandidateValidationError",
)

export const TaskMessageBadRequest = badRequestOrNamedErrorResponse(
  "Invalid or empty task message, model configuration, or unavailable provider model",
  "TaskEmptyMessageError",
  "MissingModelConfigError",
  "ProviderModelNotFoundError",
  "ConfigCandidateValidationError",
)

export const SessionExecutionBadRequest = badRequestOrNamedErrorResponse(
  "Invalid session request, model, configuration, or archived session state",
  "ProviderModelNotFoundError",
  "ConfigCandidateValidationError",
  "MissingModelConfigError",
  StructuredOutputUnsupportedModelError.Schema,
  "SessionInboxEditUnsupportedError",
)

export const SessionInboxBadRequest = badRequestOrNamedErrorResponse(
  "Invalid session inbox request or unsupported archived/lane operation",
  "SessionInboxEditUnsupportedError",
)

export const CancellationIncompleteResponse = namedErrorResponse(
  "Execution cancellation did not complete",
  "TaskCancellationIncompleteError",
)

export const TaskProjectConflict = {
  description: "The historical task has no concrete project binding",
  content: { "application/json": { schema: resolver(TaskGlobalProjectBindingError.Schema) } },
}

export const TaskCancellationConflict = namedErrorResponse(
  "Task project binding, execution eligibility, or cancellation conflict",
  "TaskGlobalProjectBindingError",
  "TaskExecutionIneligibleError",
  "TaskCancellationIncompleteError",
)

export const TaskMutationConflict = namedErrorResponse(
  "Task project binding or archive eligibility conflict",
  "TaskGlobalProjectBindingError",
  "TaskExecutionIneligibleError",
)

export const WorktreeNotGitResponse = namedErrorResponse("Worktrees require a Git project", "WorktreeNotGitError")

export const TaskCreationBadRequest = badRequestOrNamedErrorResponse(
  "Invalid project directory, init-git parameter or task creation request",
  "DirectoryRequiredError",
  "InvalidInitGitParameterError",
  "ExternalChildTaskLineageError",
  "TaskCreatorAuthorityError",
  "TaskCreatorSessionError",
  "PromptProfileNotFoundError",
  "PromptProfilePackageCorruptError",
  "ProviderModelNotFoundError",
  "ConfigCandidateValidationError",
)

const SessionDeletionFenceSchema = z.object({
  name: z.literal("SessionDeletionFenceError"),
  data: z.object({ message: z.string() }),
})

const forkConflicts = [
  MissionSessionAuthorityError.Schema,
  TaskBoundSessionForkError.Schema,
  IncompleteSessionForkError.Schema,
  SessionForkReplayConflictError.Schema,
  SessionDeletionFenceSchema,
] as const

export const SessionRewindConflict = {
  description: "The preview changed or the requested rewind/fork conflicts with the session state",
  content: {
    "application/json": {
      schema: resolver(
        z.union([
          ...forkConflicts,
          RewindPreviewStaleError.Schema,
          ArchivedSessionMutationError.Schema,
          RootSessionExecutionAuthorityError.Schema,
          PublicSessionKindAuthorityError.Schema,
        ]),
      ),
    },
  },
}

export const SessionForkConflict = {
  description: "The target reply is unfinished or the source is owned by a Task or Mission",
  content: {
    "application/json": {
      schema: resolver(z.union(forkConflicts)),
    },
  },
}

export function badRequestOrNamedErrorResponse(
  description: string,
  first: NamedErrorBranch,
  ...rest: NamedErrorBranch[]
) {
  return namedErrorResponse(description, BAD_REQUEST_SCHEMA, first, ...rest)
}

export function projectConfigWriteBadRequestResponse(
  description: string,
  ...extra: NamedErrorBranch[]
) {
  return badRequestOrNamedErrorResponse(description, "ProjectConfigDisabledError", ...extra)
}

export function globalConfigMutationBadRequestResponse(
  description: string,
  ...extra: NamedErrorBranch[]
) {
  return badRequestOrNamedErrorResponse(description, ConfigCandidateValidationError.Schema, ...extra)
}

export function globalConfigMutationConflictResponse(
  description: string,
  ...extra: NamedErrorBranch[]
) {
  return namedErrorResponse(
    description,
    ...STORED_CONFIG_CONFLICT_ERROR_NAMES,
    committedConfigReceiptSchema("GlobalConfigCommittedReconcileError"),
    ...extra,
  )
}

export function respondGlobalConfigMutationError(c: Context, error: unknown): Response | undefined {
  if (error instanceof GlobalConfigCommittedReconcileError) {
    return c.json(committedMutationReceipt(error), 409)
  }
  return undefined
}

const OPERATOR_STEER_400_RESPONSE = badRequestOrNamedErrorResponse(
  "Operator steer target or request body rejected",
  "OperatorSteerTargetError",
)
const OPERATOR_STEER_409_RESPONSE = namedErrorResponse(
  "Task project binding or operator steer request identity conflict",
  "TaskGlobalProjectBindingError",
  "OperatorSteerRequestConflictError",
)

export const OwnedPromptControllersResponse = namedErrorResponse(
  "Owned prompt controllers prevent this operation",
  "OwnedPromptControllersError",
)

const EXECUTION_CLOSED_SCHEMA = z.strictObject({
  name: z.literal("RuntimeExecutionAdmissionClosedError"),
  data: z.strictObject({ kind: z.enum(RUNTIME_EXECUTION_KINDS), message: z.string() }),
}).meta({ ref: "RuntimeExecutionAdmissionClosedError" })

export const ExecutionUnavailableResponse = {
  description: "The runtime is temporarily closed to new executions",
  content: { "application/json": { schema: resolver(EXECUTION_CLOSED_SCHEMA) } },
} as const

export const PromptUnavailableResponse = {
  description: "The runtime is temporarily closed to new executions or saved Provider credentials could not be read",
  content: { "application/json": { schema: resolver(z.union([EXECUTION_CLOSED_SCHEMA, AUTH_READ_ERROR_SCHEMA])) } },
} as const

export const AuthReadUnavailableResponse = {
  description: "Saved Provider credentials could not be observed safely",
  content: {
    "application/json": {
      schema: resolver(AUTH_READ_ERROR_SCHEMA),
    },
  },
} as const

const CONFIG_READ_ERROR_SCHEMA = z
  .object({
    name: z.literal("ConfigReadError"),
    data: z.object({
      path: z.string(),
      message: z.string().optional(),
    }),
  })
  .meta({ ref: "ConfigReadError" })

export const STORED_CONFIG_CONFLICT_ERROR_NAMES = [
  "NonCanonicalConfigFileError",
  "ConfigJsonError",
  "ConfigInvalidError",
] as const

export const StoredConfigConflictResponse = namedErrorResponse(
  "Non-canonical, syntactically invalid, or schema-invalid stored configuration file",
  ...STORED_CONFIG_CONFLICT_ERROR_NAMES,
)

export const ConfigReadUnavailableResponse = {
  description: "Configuration file could not be read from disk",
  content: {
    "application/json": {
      schema: resolver(CONFIG_READ_ERROR_SCHEMA),
    },
  },
} as const

export const ConfigOrAuthReadUnavailableResponse = {
  description: "Configuration file or saved Provider credentials could not be read safely",
  content: {
    "application/json": {
      schema: resolver(z.union([AUTH_READ_ERROR_SCHEMA, CONFIG_READ_ERROR_SCHEMA])),
    },
  },
} as const

export function operatorSteerRouteErrors(...codes: (keyof typeof ERRORS | 409)[]) {
  return Object.fromEntries(
    codes.map((code) => [
      code,
      code === 400
        ? OPERATOR_STEER_400_RESPONSE
        : code === 409
          ? OPERATOR_STEER_409_RESPONSE
          : ERRORS[code],
    ]),
  )
}
