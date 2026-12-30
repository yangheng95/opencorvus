import { McpRuntimeNameCollisionError, type ScopedConnectionInput, type McpEntry } from "./contracts"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { createHash } from "node:crypto"
import type { Config } from "../config/config"
import { NotFoundError } from "../storage/db"
import { McpAuth } from "./auth"
import { Instance } from "../project/instance"

export const MCP_TOOL_NAME_SEPARATOR = "_" as const
export const MCP_PROMPT_NAME_SEPARATOR = ":" as const

function sanitizeMcpRuntimeIdentifier(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_")
}

export function findMcpServerRuntimeNameCollision(
  mcp: Record<string, McpEntry> | undefined,
): { left: string; right: string; projected: string } | undefined {
  if (!mcp) return undefined
  const seen = new Map<string, string>()
  for (const [serverID, entry] of Object.entries(mcp).sort(([a], [b]) => compareCanonicalStrings(a, b))) {
    if (!isMcpConfigured(entry) || entry.enabled === false) continue
    const projected = sanitizeMcpRuntimeIdentifier(serverID)
    const existing = seen.get(projected)
    if (existing && existing !== serverID) {
      return { left: existing, right: serverID, projected }
    }
    seen.set(projected, serverID)
  }
  return undefined
}

export function projectMcpRuntimeNames<T>(input: {
  ownerRef: string
  separator: "_" | ":"
  capabilities: readonly { serverID: string; capabilityName: string; value: T }[]
}): readonly { runtimeName: string; value: T }[] {
  const projected = new Map<string, { rawRef: string; value: T }>()
  for (const capability of input.capabilities) {
    const runtimeName = `${sanitizeMcpRuntimeIdentifier(capability.serverID)}${input.separator}${sanitizeMcpRuntimeIdentifier(capability.capabilityName)}`
    const rawRef = JSON.stringify([capability.serverID, capability.capabilityName])
    const existing = projected.get(runtimeName)
    if (existing && existing.rawRef !== rawRef) {
      throw new McpRuntimeNameCollisionError(
        input.ownerRef,
        runtimeName,
        Object.freeze([existing.rawRef, rawRef].sort(compareCanonicalStrings)),
      )
    }
    projected.set(runtimeName, { rawRef, value: capability.value })
  }
  return Object.freeze(
    [...projected.entries()]
      .sort(([left], [right]) => compareCanonicalStrings(left, right))
      .map(([runtimeName, entry]) => Object.freeze({ runtimeName, value: entry.value })),
  )
}

export function scopedConnectionGeneration(input: ScopedConnectionInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        canonicalConfigValue({
          serverID: input.key,
          identity: input.connectionIdentity?.trim(),
          credentialAuthority: input.credentialAuthority ?? { kind: "independent" },
          cwd: input.cwd,
          processAuthority: input.processAuthority,
          mcp: input.mcp,
          globalTimeout: input.globalTimeout ?? null,
        }),
      ),
    )
    .digest("hex")
}

export function isMcpConfigured(entry: McpEntry | undefined): entry is Config.Mcp {
  return typeof entry === "object" && entry !== null && "type" in entry
}

export function isMcpDisabledOverride(entry: McpEntry): entry is { enabled: false } {
  return (
    typeof entry === "object" &&
    entry !== null &&
    !("type" in entry) &&
    (entry as { enabled?: unknown }).enabled === false
  )
}

export function redactRemoteUrlSummary(rawUrl: string): string {
  try {
    const cleaned = rawUrl.replace(/\{env:[^}]+\}|\$\{[^}]+\}/g, "REDACTED")
    const parsed = new URL(cleaned)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return "remote-endpoint"
  }
}

export function errorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/https?:\/\/[^\s"'<>]+/gi, redactRemoteUrlSummary)
}

export function credentialSafeErrorMessage(error: unknown, credentialSecret?: string) {
  const message = errorMessage(error)
  if (!credentialSecret) return message
  const formEncoded = new URLSearchParams({ credential: credentialSecret }).toString().slice("credential=".length)
  return [...new Set([credentialSecret, encodeURIComponent(credentialSecret), formEncoded])]
    .filter(Boolean)
    .reduce((safe, sensitive) => safe.replaceAll(sensitive, "[redacted]"), message)
}

export function mcpNotFound(name: string) {
  return new NotFoundError({ message: `MCP server not found: ${name}` })
}

export function mcpAuthKey(mcpName: string): string {
  return McpAuth.scopedKey({ projectID: Instance.project.id, mcpName })
}

export function requireMcpEntry(config: NonNullable<Config.Info["mcp"]>, name: string): McpEntry {
  if (!Object.hasOwn(config, name)) throw mcpNotFound(name)
  const entry = config[name]
  if (!entry) throw mcpNotFound(name)
  return entry
}

export function canonicalConfigValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalConfigValue)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => compareCanonicalStrings(left, right))
      .map(([key, item]) => [key, canonicalConfigValue(item)]),
  )
}

export function mcpConfigIdentity(mcp: McpEntry) {
  if (!isMcpConfigured(mcp)) return JSON.stringify(canonicalConfigValue(mcp))
  return JSON.stringify(canonicalConfigValue({ ...mcp, enabled: mcp.enabled !== false }))
}

export function mcpConfigDigest(_serverID: string, mcp: McpEntry) {
  const value = isMcpConfigured(mcp) ? { ...mcp, enabled: mcp.enabled !== false } : mcp
  return createHash("sha256")
    .update(JSON.stringify(canonicalConfigValue(value)))
    .digest("hex")
}
