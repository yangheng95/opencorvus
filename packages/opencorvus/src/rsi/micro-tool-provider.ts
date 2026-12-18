import { jsonSchema } from "ai"
import z from "zod"
import type { ExtensionDescriptor } from "@/runtime/extension-host"
import { Tool } from "@/tool/tool"
import { GenomeOverlayResolver, type ResolvedGenomeMicroTool } from "./overlay-resolver"

function zodSchemaFromJsonObject(rawSchema: Record<string, unknown>): z.ZodType<Record<string, unknown>> {
  // Preserve arbitrary JSON object arguments while projecting the declared properties onto the wire.
  const propsRaw =
    rawSchema && typeof rawSchema.properties === "object" && rawSchema.properties && !Array.isArray(rawSchema.properties)
      ? (rawSchema.properties as Record<string, Record<string, unknown>>)
      : {}
  const requiredSet = new Set(
    Array.isArray(rawSchema?.required) ? rawSchema.required.filter((k): k is string => typeof k === "string") : [],
  )
  const shape: Record<string, z.ZodTypeAny> = {}
  for (const [key, prop] of Object.entries(propsRaw)) {
    const desc = typeof prop?.description === "string" ? prop.description : undefined
    let field: z.ZodTypeAny
    switch (prop?.type) {
      case "string":
        field = z.string()
        break
      case "number":
        field = z.number()
        break
      case "integer":
        field = z.number().int()
        break
      case "boolean":
        field = z.boolean()
        break
      case "array":
        field = z.array(z.unknown())
        break
      case "object":
        field = z.record(z.string(), z.unknown())
        break
      default:
        field = z.unknown()
        break
    }
    if (desc) field = field.describe(desc)
    if (!requiredSet.has(key)) field = field.optional()
    shape[key] = field
  }
  return Object.keys(shape).length > 0 ? z.object(shape).passthrough() : z.record(z.string(), z.unknown())
}

function createGenomeMicroToolInfo(resolved: ResolvedGenomeMicroTool): Tool.Info {
  const { spec, code, source } = resolved
  const paramsSchema = zodSchemaFromJsonObject(spec.parameters)

  return Tool.define(spec.id, async () => ({
    description: `[Genome ${source} micro-tool${spec.readonly ? " · read-only" : ""}] ${spec.description}`,
    parameters: paramsSchema,
    async execute(args: Record<string, unknown>, ctx) {
      const { RunScriptTool } = await import("@/tool/run-script")
      const scriptDef = await RunScriptTool.init({ agentID: ctx.agent })
      const wrappedCode = [
        `const args = Object.freeze(${JSON.stringify(args ?? {})});`,
        code,
      ].join("\n")

      const result = await scriptDef.execute(
        {
          code: wrappedCode,
          allow_mutations: !spec.readonly,
          timeout_ms: spec.timeout_ms,
          description: `Genome micro-tool ${spec.id}`,
        },
        ctx,
      )
      return {
        ...result,
        title: `${spec.id} (${source} genome micro-tool)`,
        metadata: {
          ...result.metadata,
          genomeMicroTool: {
            id: spec.id,
            source,
            readonly: spec.readonly,
            wireSchema: jsonSchema(spec.parameters as never),
          },
        },
      }
    },
  }))
}

export const RsiGenomeMicroToolExtension: ExtensionDescriptor = {
  id: "rsi:genome-micro-tools",
  kind: "tool-group",
  requiredFeatures: ["coreTools"],
  register(ctx) {
    ctx.registerToolProvider("rsi:genome-micro-tools", {
      id: "rsi:genome-micro-tools",
      listToolIDs() {
        return GenomeOverlayResolver.resolveMicroTools().map((item) => item.spec.id)
      },
      resolveTools() {
        return GenomeOverlayResolver.resolveMicroTools().map(createGenomeMicroToolInfo)
      },
    })
  },
}
