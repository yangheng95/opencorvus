import { InvalidToolInputError, type Tool as AITool, type ToolExecutionOptions } from "ai"
import { copyMcpAppToolBinding } from "@/mcp/app-binding"
import type { Provider } from "@/provider/provider"
import { COMPUTER_TOOL, computerDeclaration, isComputerDeclaration, type ComputerTarget } from "@/provider/computer-tool"
import { bindComputerExecutor } from "@/runtime/tool-pipeline"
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

async function validatedInput(toolName: string, schema: ReturnType<typeof ProviderSchema.input>, args: unknown) {
  try {
    const result = await schema.validate!(args)
    if (result.success) return result.value
    throw result.error
  } catch (cause) {
    throw new InvalidToolInputError({ toolName, toolInput: safeStringify(args), cause })
  }
}

export function providerBoundInputSchema(input: {
  name: string
  source: ProviderToolSource
  model: Provider.Model
  inputSchema: unknown
}) {
  if (input.inputSchema === undefined || input.inputSchema === null) {
    throw new ToolInputSchemaError(`tool ${input.name} from ${input.source} is missing inputSchema`)
  }
  try {
    return ProviderSchema.input(input.model, input.inputSchema)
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
  computerTarget?: ComputerTarget | null
}): AITool {
  const raw = input.tool
  const execute = raw.execute
  if (input.computerTarget !== undefined) {
    if (!execute || input.name !== COMPUTER_TOOL || input.source !== "registry") {
      throw new ToolInputSchemaError("Missing canonical computer executor")
    }
    return bindComputerExecutor(computerDeclaration(), execute, input.computerTarget)
  }
  if (isComputerDeclaration(raw)) throw new ToolInputSchemaError("Computer tools require the registry executor")
  if (raw.type === "provider") return raw
  const inputSchema = providerBoundInputSchema({
    name: input.name,
    source: input.source,
    model: input.model,
    inputSchema: raw.inputSchema,
  })
  const prepared = {
    ...input.tool,
    inputSchema,
    ...(typeof execute === "function"
      ? {
          async execute(args: unknown, options: ToolExecutionOptions<Record<string, unknown>>) {
            return execute(await validatedInput(input.name, inputSchema, args), options)
          },
        }
      : {}),
    ...(typeof raw.toModelOutput === "function"
      ? {}
      : {
          toModelOutput: (args: unknown) => Message.toolResultToModelOutput(args, input.model, input.name),
        }),
  } as AITool
  copyToolCoordinationBindings(input.tool as object, prepared as object)
  copyMcpAppToolBinding(input.tool as object, prepared as object)
  if (log.enabled("DEBUG")) {
    const schemaPayload = inputSchema.jsonSchema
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
