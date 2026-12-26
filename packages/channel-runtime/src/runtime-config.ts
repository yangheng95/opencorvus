import { permissionForProfile, pickPermissionProfile } from "./permission-profile"

type Config = Record<string, unknown>

function parseConfig(raw: string | undefined): Config {
  const trimmed = raw?.trim()
  if (!trimmed) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    throw new Error(`OPENCORVUS_CONFIG_CONTENT must be valid JSON: ${String(error)}`, { cause: error })
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("OPENCORVUS_CONFIG_CONTENT must be a JSON object")
  }
  return parsed as Config
}

function isValidPermissionRuleSyntax(raw: unknown): raw is string {
  if (typeof raw !== "string") return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  const openIdx = trimmed.indexOf("(")
  if (openIdx === -1) return !trimmed.includes(")")
  if (!trimmed.endsWith(")")) return false
  return trimmed.slice(0, openIdx).trim().length > 0
}

export function resolveRuntimeConfig(raw: string | undefined, profileInput: string | undefined) {
  const config = parseConfig(raw)
  const profile = pickPermissionProfile(profileInput)
  if ("permission" in config) {
    throw new Error("OPENCORVUS_CONFIG_CONTENT.permission is retired. Use permission_rules")
  }
  const preset = permissionForProfile(profile)
  const rules = config.permission_rules === undefined ? {} : config.permission_rules
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) {
    throw new Error("OPENCORVUS_CONFIG_CONTENT.permission_rules must be an object")
  }
  const validated: Record<string, string[]> = {}
  for (const [key, values] of Object.entries(rules)) {
    if (
      !["allow", "ask", "deny"].includes(key) ||
      !Array.isArray(values) ||
      !values.every(isValidPermissionRuleSyntax)
    ) {
      throw new Error(`Invalid permission_rules.${key}. Expected allow, ask or deny with valid permission rule strings`)
    }
    validated[key] = values
  }
  if (!("permission_rules" in preset)) return { config, profile }

  const merged: Record<string, string[]> = { ...preset.permission_rules }
  for (const [key, values] of Object.entries(validated)) {
    merged[key] = [...new Set([...(merged[key] ?? []), ...values])]
  }
  return { config: { ...config, ...preset, permission_rules: merged } as Config, profile }
}
