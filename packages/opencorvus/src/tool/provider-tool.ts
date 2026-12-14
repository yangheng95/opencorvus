import { asSchema, InvalidToolInputError, type Tool as AITool, type ToolExecutionOptions } from "ai"
import { copyMcpAppToolBinding } from "@/mcp/app-binding"
import type { Provider } from "@/provider/provider"
import { ProviderSchema } from "@/provider/schema"
import { Message } from "@/session/message"
import { RequestBudget } from "@/session/request-budget"
import { copyToolCoordinationBindings } from "@/tool/execution-mode"
import { Log } from "@/util/log"
import { safeStringify } from "@/util/log-safety"

/**
 * Pure, business-domain-agnostic provider-bound tool schema & execution input
 * preparation primitives shared by `runtime/turn-budget.ts` and
 * `tool/surface-resolver.ts`.
 */

const log = Log.create({ service: "tool.provider-tool" })

export type ProviderToolSource = "registry" | "mcp" | "extra" | "structured"

export class ToolInputSchemaError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "ToolInputSchemaError"
  }
}

function stringifyToolInput(args: unknown): string {
  return safeStringify(args)
}

function invalidProviderToolInput(toolName: string, args: unknown, cause: unknown): InvalidToolInputError {
  return new InvalidToolInputError({
    toolName,
    toolInput: stringifyToolInput(args),
    cause,
  })
}

function materializeProviderToolInput(
  toolName: string,
  model: Provider.Model,
  inputSchema: unknown,
  args: unknown,
): unknown {
  try {
    return ProviderSchema.materializeInput(model, inputSchema, args)
  } catch (err) {
    throw invalidProviderToolInput(toolName, args, err)
  }
}

async function materializeProviderToolExecutionInput(input: {
  name: string
  model: Provider.Model
  inputSchema: unknown
  args: unknown
}): Promise<unknown> {
  type ValidationResult = { success: true; value: unknown } | { success: false; error: unknown }
  const schema = asSchema(input.inputSchema as never) as {
    validate?: (args: unknown) => Promise<ValidationResult>
  }
  const args = materializeProviderToolInput(input.name, input.model, input.inputSchema, input.args)
  if (typeof schema.validate !== "function") return args

  let result: ValidationResult
  try {
    result = await schema.validate(args)
  } catch (err) {
    throw invalidProviderToolInput(input.name, args, err)
  }
  if (result.success) return result.value
  throw invalidProviderToolInput(input.name, args, result.error)
}

const providerBoundSchemaCache = new WeakMap<
  object,
  Map<string, ReturnType<typeof ProviderSchema.input>>
>()
const MAX_MODEL_VARIANTS_PER_SCHEMA = 32

export function providerBoundInputSchema(input: {
  name: string
  source: ProviderToolSource
  model: Provider.Model
  inputSchema: unknown
}) {
  if (input.inputSchema === undefined || input.inputSchema === null) {
    throw new ToolInputSchemaError(`tool ${input.name} from ${input.source} is missing inputSchema`)
  }
  const cacheKey = `${input.model.providerID}\0${input.model.api.id}\0${input.model.api.npm}`
  const schemaObj = typeof input.inputSchema === "object" ? (input.inputSchema as object) : undefined
  if (schemaObj) {
    const byModel = providerBoundSchemaCache.get(schemaObj)
    const existing = byModel?.get(cacheKey)
    if (existing !== undefined) {
      byModel!.delete(cacheKey)
      byModel!.set(cacheKey, existing)
      return existing
    }
  }
  try {
    const resolved = ProviderSchema.input(input.model, input.inputSchema)
    if (schemaObj) {
      let byModel = providerBoundSchemaCache.get(schemaObj)
      if (!byModel) {
        byModel = new Map()
        providerBoundSchemaCache.set(schemaObj, byModel)
      }
      byModel.set(cacheKey, resolved)
      while (byModel.size > MAX_MODEL_VARIANTS_PER_SCHEMA) {
        const oldest = byModel.keys().next().value
        if (!oldest) break
        byModel.delete(oldest)
      }
    }
    return resolved
  } catch (err) {
    throw new ToolInputSchemaError(
      `tool ${input.name} from ${input.source} has invalid inputSchema: ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err instanceof Error ? err : undefined },
    )
  }
}

export function prepareProviderTool(input: {
  name: string
  source: ProviderToolSource
  model: Provider.Model
  tool: AITool
}): AITool {
  type ToolWithExecution = AITool & {
    inputSchema?: unknown
    toModelOutput?: unknown
    execute?: (...args: any[]) => any
  }
  const raw = input.tool as ToolWithExecution
  const execute = raw.execute
  const prepared = {
    ...(input.tool as any),
    inputSchema: providerBoundInputSchema({
      name: input.name,
      source: input.source,
      model: input.model,
      inputSchema: raw.inputSchema,
    }),
    ...(typeof execute === "function"
      ? {
          async execute(args: unknown, options: ToolExecutionOptions<Record<string, unknown>>) {
            const materializedArgs = await materializeProviderToolExecutionInput({
              name: input.name,
              model: input.model,
              inputSchema: raw.inputSchema,
              args,
            })
            return execute(materializedArgs, options)
          },
        }
      : {}),
    ...(typeof raw.toModelOutput === "function"
      ? {}
      : {
          toModelOutput: (args: unknown) => Message.toolResultToModelOutput(args, input.model),
        }),
  } as AITool
  copyToolCoordinationBindings(input.tool as object, prepared as object)
  copyMcpAppToolBinding(input.tool as object, prepared as object)
  if (log.enabled("DEBUG")) {
    const schemaPayload = asSchema((prepared as { inputSchema?: unknown }).inputSchema as never).jsonSchema
    const rootType =
      schemaPayload && typeof schemaPayload === "object" && "type" in schemaPayload
        ? (schemaPayload as { type?: unknown }).type
        : undefined
    log.debug("prepared provider tool schema", {
      source: input.source,
      tool: input.name,
      rootType,
      schemaChars: RequestBudget.estimateJsonValueChars(schemaPayload ?? {}),
    })
  }
  return prepared
}
