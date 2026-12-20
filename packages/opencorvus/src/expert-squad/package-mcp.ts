import z from "zod"
import { McpConfigSchema } from "@/config/mcp-schema"

const Ref = z.string().min(1)

export const RefSegment = z
  .string()
  .min(1)
  .regex(/^[^/\\]+$/, "canonical ref segments cannot contain / or \\")

function uniqueRefList(field: string) {
  return z.array(Ref).superRefine((refs, context) => {
    const seen = new Set<string>()
    for (const [index, ref] of refs.entries()) {
      if (seen.has(ref)) {
        context.addIssue({ code: "custom", path: [index], message: `${field} repeats ${ref}` })
      }
      seen.add(ref)
    }
  })
}

const McpCapabilities = z
  .object({
    tools: uniqueRefList("capabilities.tools").pipe(z.array(RefSegment)).optional().default([]),
    prompts: uniqueRefList("capabilities.prompts").pipe(z.array(RefSegment)).optional().default([]),
    resources: uniqueRefList("capabilities.resources").pipe(z.array(RefSegment)).optional().default([]),
  })
  .strict()
  .optional()
  .default({ tools: [], prompts: [], resources: [] })

const PackageMcpHttpUrl = z
  .string()
  .url()
  .refine(
    (value) => URL.canParse(value) && ["http:", "https:"].includes(new URL(value).protocol),
    "Package MCP URL must use HTTP or HTTPS",
  )

export const McpDefinition = McpConfigSchema.McpRemote.omit({ enabled: true })
  .extend({ url: PackageMcpHttpUrl, capabilities: McpCapabilities })
  .strict()

export type McpDefinition = z.infer<typeof McpDefinition>

export function packageMcpServerRefFromTypedRef(ref: string, kind: "tool" | "prompt" | "resource", context: string) {
  const marker = `/${kind}/`
  const index = ref.lastIndexOf(marker)
  if (index < 0) throw new Error(`${context}: invalid package MCP ${kind} ref "${ref}"`)
  return ref.slice(0, index)
}

export function packageMcpRefsExpandedByServers(
  serverRefs: readonly string[],
  available: Iterable<string>,
  kind: "tool" | "prompt" | "resource",
) {
  const result = new Set<string>()
  const servers = new Set(serverRefs)
  for (const ref of available) {
    if (servers.has(packageMcpServerRefFromTypedRef(ref, kind, "package MCP"))) result.add(ref)
  }
  return result
}
