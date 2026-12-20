import Ajv from "ajv"
import z from "zod"
import type { ExtensionDescriptor } from "@/runtime/extension-host"
import { Tool } from "@/tool/tool"
import { EffectiveGenome, type ResolvedGenomeMicroTool } from "./effective-genome"

const ajv = new Ajv({ strict: false, allErrors: true, addUsedSchema: false })

function zodSchemaWithAuthoritativeJsonSchema(rawSchema: Record<string, unknown>): z.ZodType<Record<string, unknown>> {
  const validate = ajv.compile(rawSchema)
  // Standard Schema exports the declaration through Zod metadata. Ajv owns
  // validation, including nested objects, unions and additional properties.
  return z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
    const ok = validate(value)
    if (ok) return
    for (const issue of validate.errors ?? []) {
      const pathSegments = (issue.instancePath || "")
        .split("/")
        .filter(Boolean)
        .map((seg) => seg.replaceAll("~1", "/").replaceAll("~0", "~"))
      if (issue.keyword === "required") pathSegments.push(issue.params.missingProperty)
      if (issue.keyword === "additionalProperties") {
        ctx.addIssue({ code: "unrecognized_keys", path: pathSegments, keys: [issue.params.additionalProperty] })
        continue
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: pathSegments,
        message: issue.message ?? "Micro-tool argument failed JSON Schema validation",
      })
    }
  }).meta(rawSchema)
}

export function createGenomeMicroToolInfo(resolved: ResolvedGenomeMicroTool): Tool.Info {
  const { spec, code, source } = resolved
  const paramsSchema = zodSchemaWithAuthoritativeJsonSchema(spec.parameters)

  return Tool.define(spec.id, async () => ({
    description: `[Genome ${source} micro-tool${spec.readonly ? " · read-only" : ""}] ${spec.description}`,
    parameters: paramsSchema,
    async execute(args: Record<string, unknown>, ctx) {
      const { RunScriptTool } = await import("@/tool/run-script")
      const scriptDef = await RunScriptTool.init({ agentID: ctx.agent, resultConsumer: "script" })
      const payload = JSON.stringify(JSON.stringify(args ?? {}))
        .replaceAll("\u2028", "\\u2028")
        .replaceAll("\u2029", "\\u2029")
      const wrappedCode = [`const args = Object.freeze(JSON.parse(${payload}));`, code].join("\n")

      const result = await scriptDef.execute(
        {
          code: wrappedCode,
          allow_mutations: !spec.readonly,
          timeout_ms: spec.timeout_ms,
          description: `Genome micro-tool ${spec.id}`,
        },
        ctx,
      )
      const { truncated: _innerPreview, ...metadata }: Record<string, unknown> = result.metadata
      return {
        ...result,
        title: `${spec.id} (${source} genome micro-tool)`,
        metadata: {
          ...metadata,
          genomeMicroTool: {
            id: spec.id,
            source,
            readonly: spec.readonly,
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
        return EffectiveGenome.resolveMicroTools().map((item) => item.spec.id)
      },
      resolveTools() {
        return EffectiveGenome.resolveMicroTools().map(createGenomeMicroToolInfo)
      },
    })
  },
}
