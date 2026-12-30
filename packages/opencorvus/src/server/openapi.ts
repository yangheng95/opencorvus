import type { Hono } from "hono"
import { describeRoute, generateSpecs, uniqueSymbol, type HandlerUniqueProperty } from "hono-openapi"
import { isTaskRecordReadRoute, routeRequiresProjectDirectory } from "@opencorvus-ai/transport-protocol"
import z from "zod"
import { DirectoryIntegrityError, GitDiscoveryError } from "@/project/project-contracts"
import { PluginInitializationUnavailableError } from "@/config/candidate-error"
import { ProjectIndexUnavailableError } from "@/runtime/project-index"
import { ConfigPaths } from "@/config/paths"
import { NotFoundError } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import {
  CreateFailedError as WorktreeCreateFailedError,
  ResetFailedError as WorktreeResetFailedError,
  WorktreeUnmergedError,
} from "@/worktree/contracts"
import { projectRouteContextKind, projectRouteRequiresRegisteredProject } from "./project-route-context"
import { STORED_CONFIG_CONFLICT_ERROR_NAMES, StoredConfigConflictResponse } from "./error"
import { jsonBodyRequired } from "./validator"
import { OverlayUI } from "./overlay-ui"
import { AppDocumentation } from "./routes/documentation"
import { AuthRoutes } from "./routes/auth"
import { GlobalRoutes } from "./routes/global"
import { StreamTransportRoutes } from "./routes/transport"

// The caller supplies the deferred project routes. Documentation never loads the server.
type ProjectRouteFactories = {
  AppRoutes(): Hono
  resetAppRouteFactoriesForOpenApi(): void
}

export async function projectRoutes({ AppRoutes }: ProjectRouteFactories) {
  const { LspRoutes } = await import("./routes/lsp")
  return AppRoutes().route("/lsp", LspRoutes())
}

function resetRouteFactories(routes: ProjectRouteFactories) {
  routes.resetAppRouteFactoriesForOpenApi()
  GlobalRoutes.reset()
  AuthRoutes.reset()
}

export async function routeInventoryApp(routes: ProjectRouteFactories): Promise<Hono> {
  resetRouteFactories(routes)
  const documented = (await projectRoutes(routes))
    .route("/global/transport", StreamTransportRoutes())
    .route("/global", GlobalRoutes())
    .route("/auth", AuthRoutes())
    .route("/ui", OverlayUI.routes(Object.freeze({ kind: "missing", identity: "missing" })))
  const routed = documented as unknown as Hono & {
    routes: Array<{ method: string }>
  }
  // Match middleware on the mounted Hono route, before OpenAPI rewrites path
  // parameters. hono-openapi merges the validator's content into requestBody.
  const bodyPresence = new Map<string, boolean>()
  for (const { method, path, handler } of routed.routes) {
    const required = (handler as typeof handler & { [jsonBodyRequired]?: () => boolean })[jsonBodyRequired]
    if (required) bodyPresence.set(`${method} ${path}`, required())
  }
  routed.routes = routed.routes
    .filter((route) => route.method !== "ALL")
    .map((route) => {
      const metadata = (route.handler as typeof route.handler & { [uniqueSymbol]?: HandlerUniqueProperty })[
        uniqueSymbol
      ]
      if (!metadata || !("spec" in metadata)) return route
      const responses = metadata.spec.responses
      const required = bodyPresence.get(`${route.method} ${route.path}`)
      const body = metadata.spec.requestBody
      // hono-openapi replaces each media.schema with its resolved JSON schema.
      // Give this inventory its own containers so shared responses keep their
      // resolvers and register components on every independent generation.
      return {
        ...route,
        handler: describeRoute({
          ...metadata.spec,
          ...(required === true && (!body || ("content" in body && body.required === undefined))
            ? { requestBody: { content: {}, ...body, required: true } }
            : {}),
          ...(responses
            ? {
                responses: Object.fromEntries(
                  Object.entries(responses).map(([status, response]) => [
                    status,
                    response && "content" in response && response.content
                      ? {
                          ...response,
                          content: Object.fromEntries(
                            Object.entries(response.content).map(([media, value]) => [
                              media,
                              value ? { ...value } : value,
                            ]),
                          ),
                        }
                      : response,
                  ]),
                ),
              }
            : {}),
        }),
      }
    })
  return routed
}

type OpenAPIParameter = {
  name?: string
  in?: string
  schema?: { enum?: unknown[]; [key: string]: unknown }
  [key: string]: unknown
}

type OpenAPIResponse = {
  description?: string
  content?: Record<string, { schema?: unknown }>
  [key: string]: unknown
}

type OpenAPIOperation = {
  operationId?: string
  parameters?: OpenAPIParameter[]
  responses?: Record<string, OpenAPIResponse>
  [key: string]: unknown
}

type OpenAPISpecWithPaths = {
  components?: {
    schemas?: Record<string, unknown>
    securitySchemes?: Record<string, unknown>
    [key: string]: unknown
  }
  security?: Array<Record<string, string[]>>
  paths?: Record<string, unknown>
  [key: string]: unknown
}

const BASIC_AUTH_SECURITY_SCHEME_NAME = "basicAuth" as const
const BASIC_AUTH_SECURITY_SCHEME = {
  type: "http",
  scheme: "basic",
  description:
    'Optional HTTP Basic authentication enforced on all endpoints when OPENCORVUS_SERVER_PASSWORD is configured (username defaults to OPENCORVUS_SERVER_USERNAME or "opencorvus").',
} as const

const UNAUTHORIZED_ERROR_NAME = "UnauthorizedError" as const
const UNAUTHORIZED_ERROR_REF = `#/components/schemas/${UNAUTHORIZED_ERROR_NAME}` as const
const UNAUTHORIZED_ERROR_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      const: UNAUTHORIZED_ERROR_NAME,
    },
    data: {
      type: "object",
      properties: {
        message: { type: "string" },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
  required: ["name", "data"],
  additionalProperties: false,
} as const

const REQUEST_ORIGIN_FORBIDDEN_ERROR_NAME = "RequestOriginForbiddenError" as const
const REQUEST_ORIGIN_FORBIDDEN_ERROR_REF = `#/components/schemas/${REQUEST_ORIGIN_FORBIDDEN_ERROR_NAME}` as const
const REQUEST_ORIGIN_FORBIDDEN_ERROR_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      const: REQUEST_ORIGIN_FORBIDDEN_ERROR_NAME,
    },
    data: {
      type: "object",
      properties: {
        message: { type: "string" },
        origin: { type: "string" },
        host: { type: "string" },
      },
      required: ["message", "origin"],
      additionalProperties: false,
    },
  },
  required: ["name", "data"],
  additionalProperties: false,
} as const

const DIRECTORY_REQUIRED_ERROR_NAME = "DirectoryRequiredError" as const
const DIRECTORY_REQUIRED_ERROR_REF = `#/components/schemas/${DIRECTORY_REQUIRED_ERROR_NAME}` as const
const DIRECTORY_REQUIRED_ERROR_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      const: DIRECTORY_REQUIRED_ERROR_NAME,
    },
    data: {
      type: "object",
      properties: {
        message: { type: "string" },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
  required: ["name", "data"],
  additionalProperties: false,
} as const

function badRequestBranch(error: { name: string; Schema: z.ZodType }, description: string) {
  // The document owns the schema dialect and the component reference.
  const { $schema, ref, ...schema } = z.toJSONSchema(error.Schema)
  return { name: error.name, ref: `#/components/schemas/${error.name}`, schema, description, matchNamed: true }
}

const invalidDirectory = badRequestBranch(Filesystem.InvalidDirectoryError, "Invalid project directory selector")
const directoryIntegrity = badRequestBranch(DirectoryIntegrityError, "Invalid or missing project directory")
const gitDiscovery = badRequestBranch(GitDiscoveryError, "Project Git discovery failed")
const worktreeCreation = badRequestBranch(WorktreeCreateFailedError, "Worktree creation failed")
const worktreeUnmerged = badRequestBranch(WorktreeUnmergedError, "Worktree has unmerged commits")
const worktreeReset = badRequestBranch(WorktreeResetFailedError, "Worktree reset failed")
const pluginInitializationUnavailable = badRequestBranch(
  PluginInitializationUnavailableError,
  "Plugin initialization temporarily unavailable",
)
const projectIndexUnavailable = badRequestBranch(
  ProjectIndexUnavailableError,
  "Project index runtime unavailable",
)
const persistedProjectNotFound = badRequestBranch(NotFoundError, "Project not found")
const storedConfigSchemas = {
  NonCanonicalConfigFileError: ConfigPaths.NonCanonicalConfigFileError.Schema,
  ConfigJsonError: ConfigPaths.JsonError.Schema,
  // Zod's custom issue type has no JSON Schema representation.
  ConfigInvalidError: ConfigPaths.InvalidError.Schema.extend({
    data: ConfigPaths.InvalidError.Schema.shape.data.extend({ issues: z.array(z.unknown()).optional() }),
  }),
}
const storedConfigConflicts = STORED_CONFIG_CONFLICT_ERROR_NAMES.map(name =>
  badRequestBranch({ name, Schema: storedConfigSchemas[name] }, StoredConfigConflictResponse.description),
)

const BAD_REQUEST_ERROR_NAME = "BadRequestError" as const
const BAD_REQUEST_ERROR_REF = `#/components/schemas/${BAD_REQUEST_ERROR_NAME}` as const
const BAD_REQUEST_ERROR_SCHEMA = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: {
        message: { type: "string" },
      },
      required: ["message"],
      additionalProperties: false,
    },
    error: {
      type: "array",
      items: {
        type: "object",
        properties: {
          code: { type: "string" },
          path: {
            type: "array",
            items: { anyOf: [{ type: "string" }, { type: "number" }] },
          },
          message: { type: "string" },
        },
        required: ["message"],
        additionalProperties: false,
      },
    },
    success: { type: "boolean", const: false },
  },
  required: ["data", "error", "success"],
  additionalProperties: false,
} as const

const DIRECTORY_QUERY_PARAMETER = {
  name: "directory",
  in: "query",
  required: false,
  description:
    "Project directory for project-scoped routes. Every project-scoped request must supply either ?directory= or the x-opencorvus-directory request header, or it fails with 400 DirectoryRequiredError.",
  schema: {
    type: "string",
  },
} as const
const DIRECTORY_HEADER_ENCODING =
  "Use literal ASCII or ISO-8859-1 characters in this header. For other Unicode paths use the directory query parameter. The JavaScript SDK moves such per-call header values to the query automatically."
const TASK_DIRECTORY_SCOPE =
  "Optional project ownership scope. An unregistered directory or a task belonging to another project returns 404."
const X_OPENCORVUS_DIRECTORY_HEADER_PARAMETER = {
  name: "x-opencorvus-directory",
  in: "header",
  required: false,
  description:
    "Supply this header or the directory query parameter, or the request fails with 400 DirectoryRequiredError. " +
    DIRECTORY_HEADER_ENCODING,
  schema: {
    type: "string",
  },
} as const
const TASK_CREATE_INIT_GIT_QUERY_PARAMETER = {
  name: "init-git",
  in: "query",
  required: false,
  description:
    "POST /task only. Defaults to true. When true, the selected directory is created when missing and initialized as Git when needed before task creation.",
  schema: {
    type: "boolean",
    default: true,
  },
} as const

const OPENAPI_OPERATION_METHODS = ["get", "post", "put", "patch", "delete"] as const

function hasParameter(operation: OpenAPIOperation, location: "query" | "header", name: string) {
  return (operation.parameters ?? []).some(
    (parameter) =>
      parameter.in === location &&
      (location === "header"
        ? typeof parameter.name === "string" && parameter.name.toLowerCase() === name.toLowerCase()
        : parameter.name === name),
  )
}

function hasQueryParameter(operation: OpenAPIOperation, name: string) {
  return hasParameter(operation, "query", name)
}

function schemaIncludesNamedError(
  schema: unknown,
  errorName: string,
  spec: OpenAPISpecWithPaths,
  seen = new Set<string>(),
): boolean {
  if (!schema || typeof schema !== "object") return false
  const value = schema as {
    $ref?: unknown
    anyOf?: unknown
    oneOf?: unknown
    properties?: { name?: { const?: unknown; enum?: unknown } }
  }
  if (typeof value.$ref === "string") {
    if (value.$ref === `#/components/schemas/${errorName}`) return true
    if (value.$ref.startsWith("#/components/schemas/") && !seen.has(value.$ref)) {
      seen.add(value.$ref)
      const name = value.$ref.slice("#/components/schemas/".length)
      return schemaIncludesNamedError(spec.components?.schemas?.[name], errorName, spec, seen)
    }
    return false
  }
  const nameSchema = value.properties?.name
  if (nameSchema?.const === errorName) return true
  if (Array.isArray(nameSchema?.enum) && nameSchema.enum.includes(errorName)) return true
  for (const union of [value.anyOf, value.oneOf]) {
    if (Array.isArray(union) && union.some((branch) => schemaIncludesNamedError(branch, errorName, spec, new Set(seen)))) {
      return true
    }
  }
  return false
}

function schemaIncludesRef(
  schema: unknown,
  ref: string,
  spec: OpenAPISpecWithPaths,
  seen = new Set<string>(),
): boolean {
  if (!schema || typeof schema !== "object") return false
  const value = schema as { $ref?: unknown; anyOf?: unknown; oneOf?: unknown }
  if (typeof value.$ref === "string") {
    if (value.$ref === ref) return true
    if (value.$ref.startsWith("#/components/schemas/") && !seen.has(value.$ref)) {
      seen.add(value.$ref)
      const name = value.$ref.slice("#/components/schemas/".length)
      return schemaIncludesRef(spec.components?.schemas?.[name], ref, spec, seen)
    }
    return false
  }
  for (const union of [value.anyOf, value.oneOf]) {
    if (Array.isArray(union) && union.some((branch) => schemaIncludesRef(branch, ref, spec, new Set(seen)))) {
      return true
    }
  }
  return false
}

function mergeResponseSchemaBranch(
  statusCode: "400" | "404" | "409" | "503",
  operation: OpenAPIOperation,
  spec: OpenAPISpecWithPaths,
  branch: { name: string; ref: string; schema: Record<string, unknown>; description: string; matchNamed?: boolean },
) {
  spec.components ??= {}
  spec.components.schemas ??= {}
  if (!(branch.name in spec.components.schemas)) {
    spec.components.schemas[branch.name] = branch.schema
  }
  operation.responses ??= {}
  const existing = operation.responses[statusCode]
  const branchRef = { $ref: branch.ref }
  if (!existing) {
    operation.responses[statusCode] = {
      description: branch.description,
      content: {
        "application/json": {
          schema: branchRef,
        },
      },
    }
    return
  }
  const existingJson = existing.content?.["application/json"]
  const existingSchema = existingJson?.schema
  if (!existingSchema) {
    operation.responses[statusCode] = {
      ...existing,
      content: {
        ...(existing.content ?? {}),
        "application/json": {
          ...(existingJson ?? {}),
          schema: branchRef,
        },
      },
    }
    return
  }
  const alreadyPresent = branch.matchNamed
    ? schemaIncludesNamedError(existingSchema, branch.name, spec)
    : schemaIncludesRef(existingSchema, branch.ref, spec)
  if (alreadyPresent) return
  const mergedSchema =
    typeof existingSchema === "object" &&
    existingSchema !== null &&
    "anyOf" in existingSchema &&
    Array.isArray((existingSchema as { anyOf?: unknown }).anyOf)
      ? {
          ...(existingSchema as Record<string, unknown>),
          anyOf: [...(existingSchema as { anyOf: unknown[] }).anyOf, branchRef],
        }
      : { anyOf: [existingSchema, branchRef] }
  operation.responses[statusCode] = {
    ...existing,
    content: {
      ...(existing.content ?? {}),
      "application/json": {
        ...existingJson,
        schema: mergedSchema,
      },
    },
  }
}

function mergeBadRequestSchemaBranch(
  operation: OpenAPIOperation,
  spec: OpenAPISpecWithPaths,
  branch: { name: string; ref: string; schema: Record<string, unknown>; description: string; matchNamed?: boolean },
) {
  mergeResponseSchemaBranch("400", operation, spec, branch)
}

function expandedProjectOperationPaths(routePath: string, operation: OpenAPIOperation) {
  // The runtime classifier sees concrete path segments, e.g. chat, task or
  // mission for a continuous goal. A literal {kind} would miss its identity route.
  let paths = [routePath]
  for (const parameter of operation.parameters ?? []) {
    if (parameter.in !== "path" || !parameter.name) continue
    const values = parameter.schema?.enum
    if (!values?.length) continue
    const segment = `{${parameter.name}}`
    paths = paths.flatMap(path => values.map(value => path.replace(segment, encodeURIComponent(String(value)))))
  }
  return paths
}

function projectOperationContexts(routePath: string, method: string, operation: OpenAPIOperation) {
  return new Set(expandedProjectOperationPaths(routePath, operation).map(path => projectRouteContextKind(path, method)))
}

function projectOperationRequiresRegisteredProject(routePath: string, method: string, operation: OpenAPIOperation) {
  return expandedProjectOperationPaths(routePath, operation).some(path =>
    projectRouteRequiresRegisteredProject(path, method),
  )
}

function addProjectContracts<T extends OpenAPISpecWithPaths>(spec: T) {
  for (const [routePath, pathItem] of Object.entries(spec.paths ?? {})) {
    if (!pathItem || typeof pathItem !== "object") continue
    const operations = pathItem as Record<string, unknown>
    for (const method of OPENAPI_OPERATION_METHODS) {
      const rawOperation = operations[method]
      if (!rawOperation || typeof rawOperation !== "object") continue
      const operation = rawOperation as OpenAPIOperation
      if ((operation.parameters ?? []).some((parameter) => parameter.in === "path" || parameter.in === "query")) {
        mergeBadRequestSchemaBranch(operation, spec, {
          name: BAD_REQUEST_ERROR_NAME,
          ref: BAD_REQUEST_ERROR_REF,
          schema: BAD_REQUEST_ERROR_SCHEMA,
          description: "Bad request",
        })
      }
      const id = operation.operationId
      if (id === "worktree.create" || id === "session.provision" || id === "session.fork") {
        mergeBadRequestSchemaBranch(operation, spec, worktreeCreation)
      }
      if (id === "worktree.remove") mergeResponseSchemaBranch("409", operation, spec, worktreeUnmerged)
      if (id === "worktree.reset") mergeBadRequestSchemaBranch(operation, spec, worktreeReset)
      if (id === "find.files") mergeResponseSchemaBranch("503", operation, spec, projectIndexUnavailable)
      const required = routeRequiresProjectDirectory(routePath, method)
      const taskRead = isTaskRecordReadRoute(routePath, method)
      const attachmentRead = id === "attachment.reference" || id === "attachment.get"
      if (!required && !taskRead && !attachmentRead) continue
      mergeBadRequestSchemaBranch(operation, spec, invalidDirectory)
      // Task reads resolve only a registered owner. Attachment reads also
      // discover the physical project when given a directory boundary.
      if (required || attachmentRead) {
        mergeBadRequestSchemaBranch(operation, spec, directoryIntegrity)
        mergeBadRequestSchemaBranch(operation, spec, gitDiscovery)
      }
      if (required) {
        mergeBadRequestSchemaBranch(operation, spec, {
          name: DIRECTORY_REQUIRED_ERROR_NAME,
          ref: DIRECTORY_REQUIRED_ERROR_REF,
          schema: DIRECTORY_REQUIRED_ERROR_SCHEMA,
          description: "Bad request or missing project directory",
          matchNamed: true,
        })
        mergeResponseSchemaBranch("503", operation, spec, pluginInitializationUnavailable)
        const contexts = projectOperationContexts(routePath, method, operation)
        if (contexts.has("persisted") || projectOperationRequiresRegisteredProject(routePath, method, operation)) {
          mergeResponseSchemaBranch("404", operation, spec, persistedProjectNotFound)
        }
        if (contexts.has("runtime") || id === "mcp.status" || id === "expertSquad.catalog") {
          // These two identity reads load the project configuration themselves.
          for (const conflict of storedConfigConflicts) mergeResponseSchemaBranch("409", operation, spec, conflict)
        }
      }
      if (taskRead) {
        // Some event queries already carry a directory field. Give the
        // transport selectors one definition across the entire read family.
        operation.parameters = [
          { ...DIRECTORY_QUERY_PARAMETER, description: TASK_DIRECTORY_SCOPE },
          { ...X_OPENCORVUS_DIRECTORY_HEADER_PARAMETER, description: TASK_DIRECTORY_SCOPE + " " + DIRECTORY_HEADER_ENCODING },
          ...(operation.parameters ?? []).filter(parameter =>
            !(parameter.in === "query" && parameter.name === "directory") &&
            !(parameter.in === "header" && parameter.name?.toLowerCase() === "x-opencorvus-directory"),
          ),
        ]
        continue
      }
      if (attachmentRead) {
        const header = operation.parameters?.find(p => p.in === "header" && p.name === "x-opencorvus-directory")
        if (header) header.description = `${header.description} ${DIRECTORY_HEADER_ENCODING}`
        continue
      }
      const injected: OpenAPIParameter[] = []
      if (!hasQueryParameter(operation, "directory")) {
        injected.push(DIRECTORY_QUERY_PARAMETER)
      }
      if (!hasParameter(operation, "header", "x-opencorvus-directory")) {
        injected.push(X_OPENCORVUS_DIRECTORY_HEADER_PARAMETER)
      }
      if (injected.length > 0) {
        operation.parameters = [...injected, ...(operation.parameters ?? [])]
      }
    }
  }
  return spec
}

function addTaskCreateInitGitQueryParameter<T extends OpenAPISpecWithPaths>(spec: T) {
  const pathItem = spec.paths?.["/task"]
  if (!pathItem || typeof pathItem !== "object") return spec
  const operations = pathItem as Record<string, unknown>
  const rawOperation = operations.post
  if (!rawOperation || typeof rawOperation !== "object") return spec
  const operation = rawOperation as OpenAPIOperation
  if (hasQueryParameter(operation, "init-git")) return spec
  operation.parameters = [...(operation.parameters ?? []), TASK_CREATE_INIT_GIT_QUERY_PARAMETER]
  return spec
}

function addOptionalBasicAuthContract<T extends OpenAPISpecWithPaths>(spec: T) {
  spec.components ??= {}
  spec.components.securitySchemes ??= {}
  spec.components.securitySchemes[BASIC_AUTH_SECURITY_SCHEME_NAME] = BASIC_AUTH_SECURITY_SCHEME
  spec.components.schemas ??= {}
  if (!(UNAUTHORIZED_ERROR_NAME in spec.components.schemas)) {
    spec.components.schemas[UNAUTHORIZED_ERROR_NAME] = UNAUTHORIZED_ERROR_SCHEMA
  }
  spec.security = [{}, { [BASIC_AUTH_SECURITY_SCHEME_NAME]: [] }]
  const unauthorizedRef = { $ref: UNAUTHORIZED_ERROR_REF }
  for (const pathItem of Object.values(spec.paths ?? {})) {
    if (!pathItem || typeof pathItem !== "object") continue
    const operations = pathItem as Record<string, unknown>
    for (const method of OPENAPI_OPERATION_METHODS) {
      const rawOperation = operations[method]
      if (!rawOperation || typeof rawOperation !== "object") continue
      const operation = rawOperation as OpenAPIOperation
      operation.responses ??= {}
      const existing = operation.responses["401"]
      if (!existing) {
        operation.responses["401"] = {
          description: "Unauthorized when OPENCORVUS_SERVER_PASSWORD is configured",
          content: {
            "application/json": {
              schema: unauthorizedRef,
            },
          },
        }
        continue
      }
      const existingJson = existing.content?.["application/json"]
      const existingSchema = existingJson?.schema
      if (!existingSchema) {
        operation.responses["401"] = {
          ...existing,
          content: {
            ...(existing.content ?? {}),
            "application/json": {
              ...(existingJson ?? {}),
              schema: unauthorizedRef,
            },
          },
        }
        continue
      }
      if (schemaIncludesNamedError(existingSchema, UNAUTHORIZED_ERROR_NAME, spec)) continue
      const mergedSchema =
        typeof existingSchema === "object" &&
        existingSchema !== null &&
        "anyOf" in existingSchema &&
        Array.isArray((existingSchema as { anyOf?: unknown }).anyOf)
          ? {
              ...(existingSchema as Record<string, unknown>),
              anyOf: [...(existingSchema as { anyOf: unknown[] }).anyOf, unauthorizedRef],
            }
          : { anyOf: [existingSchema, unauthorizedRef] }
      operation.responses["401"] = {
        ...existing,
        content: {
          ...(existing.content ?? {}),
          "application/json": {
            ...existingJson,
            schema: mergedSchema,
          },
        },
      }
    }
  }
  return spec
}

function addRequestOriginForbiddenContract<T extends OpenAPISpecWithPaths>(spec: T) {
  spec.components ??= {}
  spec.components.schemas ??= {}
  if (!(REQUEST_ORIGIN_FORBIDDEN_ERROR_NAME in spec.components.schemas)) {
    spec.components.schemas[REQUEST_ORIGIN_FORBIDDEN_ERROR_NAME] = REQUEST_ORIGIN_FORBIDDEN_ERROR_SCHEMA
  }
  const forbiddenRef = { $ref: REQUEST_ORIGIN_FORBIDDEN_ERROR_REF }
  for (const pathItem of Object.values(spec.paths ?? {})) {
    if (!pathItem || typeof pathItem !== "object") continue
    const operations = pathItem as Record<string, unknown>
    for (const method of OPENAPI_OPERATION_METHODS) {
      const rawOperation = operations[method]
      if (!rawOperation || typeof rawOperation !== "object") continue
      const operation = rawOperation as OpenAPIOperation
      operation.responses ??= {}
      const existing = operation.responses["403"]
      if (!existing) {
        operation.responses["403"] = {
          description: "Forbidden when the request Origin header is not allowed",
          content: {
            "application/json": {
              schema: forbiddenRef,
            },
          },
        }
        continue
      }
      const existingJson = existing.content?.["application/json"]
      const existingSchema = existingJson?.schema
      if (!existingSchema) {
        operation.responses["403"] = {
          ...existing,
          content: {
            ...(existing.content ?? {}),
            "application/json": {
              ...(existingJson ?? {}),
              schema: forbiddenRef,
            },
          },
        }
        continue
      }
      if (schemaIncludesNamedError(existingSchema, REQUEST_ORIGIN_FORBIDDEN_ERROR_NAME, spec)) continue
      const mergedSchema =
        typeof existingSchema === "object" &&
        existingSchema !== null &&
        "anyOf" in existingSchema &&
        Array.isArray((existingSchema as { anyOf?: unknown }).anyOf)
          ? {
              ...(existingSchema as Record<string, unknown>),
              anyOf: [...(existingSchema as { anyOf: unknown[] }).anyOf, forbiddenRef],
            }
          : { anyOf: [existingSchema, forbiddenRef] }
      operation.responses["403"] = {
        ...existing,
        content: {
          ...(existing.content ?? {}),
          "application/json": {
            ...existingJson,
            schema: mergedSchema,
          },
        },
      }
    }
  }
  return spec
}

export async function generateOpenApi(routes: ProjectRouteFactories) {
  try {
    const result = await generateSpecs(await routeInventoryApp(routes), {
      documentation: AppDocumentation,
    })
    return addRequestOriginForbiddenContract(
      addOptionalBasicAuthContract(addTaskCreateInitGitQueryParameter(addProjectContracts(result))),
    )
  } finally {
    resetRouteFactories(routes)
  }
}
