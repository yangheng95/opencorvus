import z from "zod"

export const PermissionMode = z.enum(["full_access", "workspace_auto", "ask"]).meta({ ref: "PermissionMode" })
export type PermissionMode = z.infer<typeof PermissionMode>

export function parsePermissionRuleParts(raw: string): { raw: string; tool: string; specifier?: string } | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const openIdx = trimmed.indexOf("(")
  if (openIdx === -1) {
    if (trimmed.includes(")")) return undefined
    return { raw: trimmed, tool: trimmed }
  }
  if (!trimmed.endsWith(")")) return undefined
  const tool = trimmed.slice(0, openIdx).trim()
  if (!tool || tool.includes(")")) return undefined
  let depth = 0
  for (let index = openIdx; index < trimmed.length; index += 1) {
    const ch = trimmed[index]
    if (ch === "(") depth += 1
    else if (ch === ")") {
      depth -= 1
      if (depth < 0) return undefined
      if (depth === 0 && index !== trimmed.length - 1) return undefined
    }
  }
  if (depth !== 0) return undefined
  const specifier = trimmed.slice(openIdx + 1, -1).trim()
  return { raw: trimmed, tool, specifier: specifier || undefined }
}

export const PermissionRuleStringSchema = z
  .string()
  .min(1)
  .refine(
    (value) => parsePermissionRuleParts(value) !== undefined,
    "Invalid permission rule syntax (must be a non-blank tool name or 'Tool(specifier)' with balanced parentheses).",
  )
