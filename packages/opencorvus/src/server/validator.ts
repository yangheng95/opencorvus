import type { Context, MiddlewareHandler } from "hono"
import { validator as openapiValidator } from "hono-openapi"
import { isTaskRecordReadRoute, routeRequiresProjectDirectory } from "@opencorvus-ai/transport-protocol"
import { badRequestBody } from "./error"

function schemaDeclaresDirectory(schema: unknown): boolean {
  let current: unknown = schema
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth++) {
    const candidate = current as {
      shape?: Record<string, unknown>
      def?: { shape?: Record<string, unknown>; innerType?: unknown; in?: unknown; schema?: unknown }
      _def?: { shape?: Record<string, unknown> | (() => Record<string, unknown>); innerType?: unknown; schema?: unknown }
    }
    const shape =
      candidate.shape ??
      candidate.def?.shape ??
      (typeof candidate._def?.shape === "function" ? candidate._def.shape() : candidate._def?.shape)
    if (shape && typeof shape === "object") {
      return Object.prototype.hasOwnProperty.call(shape, "directory")
    }
    current = candidate.def?.innerType ?? candidate.def?.in ?? candidate.def?.schema ?? candidate._def?.innerType ?? candidate._def?.schema
  }
  return false
}

function contextWithoutDirectoryQuery(c: Context): Context {
  const realReq = c.req
  const proxiedReq = new Proxy(realReq, {
    get(target, prop, receiver) {
      if (prop === "query") {
        return (key?: string) => {
          if (key === "directory") return undefined
          if (key !== undefined) return target.query(key)
          const all = { ...target.query() }
          delete all.directory
          return all
        }
      }
      if (prop === "queries") {
        return (key?: string) => {
          if (key === "directory") return undefined
          if (key !== undefined) return target.queries(key)
          const all = { ...target.queries() }
          delete all.directory
          return all
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  return new Proxy(c, {
    get(target, prop, receiver) {
      if (prop === "req") return proxiedReq
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true })

export function validator<
  Target extends Parameters<typeof openapiValidator>[0],
  Schema extends Parameters<typeof openapiValidator>[1],
>(target: Target, schema: Schema) {
  const inner = openapiValidator(target, schema, (result, c) => {
    if (!result.success) return c.json(badRequestBody("Request validation failed", result.error), 400)
  })
  if (target === "json") {
    const wrapped: MiddlewareHandler = async (c, next) => {
      try {
        const bytes = await c.req.raw.clone().arrayBuffer()
        fatalUtf8Decoder.decode(bytes)
      } catch (error) {
        if (error instanceof TypeError) {
          return c.json(badRequestBody("Request body must be valid UTF-8 JSON"), 400)
        }
        throw error
      }
      return inner(c, next)
    }
    for (const symbol of Object.getOwnPropertySymbols(inner)) {
      ;(wrapped as unknown as Record<symbol, unknown>)[symbol] = (inner as unknown as Record<symbol, unknown>)[symbol]
    }
    return wrapped as typeof inner
  }
  if (target !== "query" || schemaDeclaresDirectory(schema)) {
    return inner
  }
  const wrapped: MiddlewareHandler = (c, next) => {
    if (
      (routeRequiresProjectDirectory(c.req.path, c.req.method) || isTaskRecordReadRoute(c.req.path, c.req.method)) &&
      c.req.query("directory") !== undefined
    ) {
      return inner(contextWithoutDirectoryQuery(c), next)
    }
    return inner(c, next)
  }
  for (const symbol of Object.getOwnPropertySymbols(inner)) {
    ;(wrapped as unknown as Record<symbol, unknown>)[symbol] = (inner as unknown as Record<symbol, unknown>)[symbol]
  }
  return wrapped as typeof inner
}
