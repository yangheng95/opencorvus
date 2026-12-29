import type { Hono } from "hono"
import { describeRoute, generateSpecs, uniqueSymbol, type HandlerUniqueProperty } from "hono-openapi"
import { routeRequiresProjectDirectory } from "@opencorvus-ai/transport-protocol"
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
  routed.routes = routed.routes
    .filter((route) => route.method !== "ALL")
    .map((route) => {
      const metadata = (route.handler as typeof route.handler & { [uniqueSymbol]?: HandlerUniqueProperty })[
        uniqueSymbol
      ]
      if (!metadata || !("spec" in metadata)) return route
      const responses = metadata.spec.responses
      // hono-openapi replaces each media.schema with its resolved JSON schema.
      // Give this inventory its own containers so shared responses keep their
      // resolvers and register components on every independent generation.
      return {
        ...route,
        handler: describeRoute({
          ...metadata.spec,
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
  [key: string]: unknown
}

type OpenAPIResponse = {
  description?: string
  content?: Record<string, { schema?: unknown }>
  [key: string]: unknown
}

type OpenAPIOperation = {
  parameters?: OpenAPIParameter[]
  responses?: Record<string, OpenAPIResponse>
  requestBody?: {
    required?: boolean
    content?: Record<string, { schema?: unknown }>
    [key: string]: unknown
  }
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

const PROJECT_DIRECTORY_INTEGRITY_ERROR_NAME = "ProjectDirectoryIntegrityError" as const
const PROJECT_DIRECTORY_INTEGRITY_ERROR_REF = `#/components/schemas/${PROJECT_DIRECTORY_INTEGRITY_ERROR_NAME}` as const
const PROJECT_DIRECTORY_INTEGRITY_ERROR_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      const: PROJECT_DIRECTORY_INTEGRITY_ERROR_NAME,
    },
    data: {
      type: "object",
      properties: {
        directory: { type: "string" },
        reason: { type: "string", enum: ["missing", "not-directory", "reserved-internal"] },
        message: { type: "string" },
      },
      required: ["directory", "reason", "message"],
      additionalProperties: false,
    },
  },
  required: ["name", "data"],
  additionalProperties: false,
} as const

const PROJECT_GIT_DISCOVERY_ERROR_NAME = "ProjectGitDiscoveryError" as const
const PROJECT_GIT_DISCOVERY_ERROR_REF = `#/components/schemas/${PROJECT_GIT_DISCOVERY_ERROR_NAME}` as const
const PROJECT_GIT_DISCOVERY_ERROR_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      const: PROJECT_GIT_DISCOVERY_ERROR_NAME,
    },
    data: {
      type: "object",
      properties: {
        directory: { type: "string" },
        reason: { type: "string", enum: ["command-unavailable", "command-failed", "invalid-output"] },
        message: { type: "string" },
      },
      required: ["directory", "reason", "message"],
      additionalProperties: false,
    },
  },
  required: ["name", "data"],
  additionalProperties: false,
} as const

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
const X_OPENCORVUS_DIRECTORY_HEADER_PARAMETER = {
  name: "x-opencorvus-directory",
  in: "header",
  required: false,
  description:
    "Project directory header for project-scoped routes. Every project-scoped request must supply either this header or the ?directory= query parameter, or it fails with 400 DirectoryRequiredError.",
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

function mergeBadRequestSchemaBranch(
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
  const existing = operation.responses["400"]
  const branchRef = { $ref: branch.ref }
  if (!existing) {
    operation.responses["400"] = {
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
    operation.responses["400"] = {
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
  operation.responses["400"] = {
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

function ensureDirectoryRequiredBadRequest(operation: OpenAPIOperation, spec: OpenAPISpecWithPaths) {
  mergeBadRequestSchemaBranch(operation, spec, {
    name: DIRECTORY_REQUIRED_ERROR_NAME,
    ref: DIRECTORY_REQUIRED_ERROR_REF,
    schema: DIRECTORY_REQUIRED_ERROR_SCHEMA,
    description: "Bad request or missing project directory",
    matchNamed: true,
  })
  mergeBadRequestSchemaBranch(operation, spec, {
    name: PROJECT_DIRECTORY_INTEGRITY_ERROR_NAME,
    ref: PROJECT_DIRECTORY_INTEGRITY_ERROR_REF,
    schema: PROJECT_DIRECTORY_INTEGRITY_ERROR_SCHEMA,
    description: "Invalid or missing project directory",
    matchNamed: true,
  })
  mergeBadRequestSchemaBranch(operation, spec, {
    name: PROJECT_GIT_DISCOVERY_ERROR_NAME,
    ref: PROJECT_GIT_DISCOVERY_ERROR_REF,
    schema: PROJECT_GIT_DISCOVERY_ERROR_SCHEMA,
    description: "Project Git discovery failed",
    matchNamed: true,
  })
}

function addDirectoryQueryParameter<T extends OpenAPISpecWithPaths>(spec: T) {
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
      if (!routeRequiresProjectDirectory(routePath, method.toUpperCase())) continue
      const injected: OpenAPIParameter[] = []
      if (!hasQueryParameter(operation, "directory")) {
        injected.push(DIRECTORY_QUERY_PARAMETER satisfies OpenAPIParameter)
      }
      if (!hasParameter(operation, "header", "x-opencorvus-directory")) {
        injected.push(X_OPENCORVUS_DIRECTORY_HEADER_PARAMETER satisfies OpenAPIParameter)
      }
      if (injected.length > 0) {
        operation.parameters = [...injected, ...(operation.parameters ?? [])]
      }
      ensureDirectoryRequiredBadRequest(operation, spec)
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

function hasRequiredSchemaFields(schema: unknown, spec: OpenAPISpecWithPaths, seen = new Set<string>()): boolean {
  if (!schema || typeof schema !== "object") return false
  const value = schema as {
    $ref?: unknown
    required?: unknown
    oneOf?: unknown
    anyOf?: unknown
    allOf?: unknown
  }
  if (typeof value.$ref === "string" && value.$ref.startsWith("#/components/schemas/")) {
    if (seen.has(value.$ref)) return false
    seen.add(value.$ref)
    const name = value.$ref.slice("#/components/schemas/".length)
    return hasRequiredSchemaFields(spec.components?.schemas?.[name], spec, seen)
  }
  if (Array.isArray(value.required) && value.required.length > 0) return true
  for (const union of [value.oneOf, value.anyOf, value.allOf]) {
    if (Array.isArray(union) && union.some((branch) => hasRequiredSchemaFields(branch, spec, new Set(seen)))) {
      return true
    }
  }
  return false
}

function markRequiredJsonRequestBodies<T extends OpenAPISpecWithPaths>(spec: T) {
  for (const pathItem of Object.values(spec.paths ?? {})) {
    if (!pathItem || typeof pathItem !== "object") continue
    const operations = pathItem as Record<string, unknown>
    for (const method of OPENAPI_OPERATION_METHODS) {
      const rawOperation = operations[method]
      if (!rawOperation || typeof rawOperation !== "object") continue
      const operation = rawOperation as OpenAPIOperation
      const requestBody = operation.requestBody
      const jsonSchema = requestBody?.content?.["application/json"]?.schema
      if (!requestBody || !hasRequiredSchemaFields(jsonSchema, spec)) continue
      requestBody.required = true
    }
  }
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
      addOptionalBasicAuthContract(
        markRequiredJsonRequestBodies(addTaskCreateInitGitQueryParameter(addDirectoryQueryParameter(result))),
      ),
    )
  } finally {
    resetRouteFactories(routes)
  }
}
