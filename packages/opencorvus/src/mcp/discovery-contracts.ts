import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { MCP_DISCOVERY_IMPORT_LIMIT } from "@opencorvus-ai/transport-protocol"

export interface McpDiscoveryProbeEnv {
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly projectDir?: string
}
export const Scope = z.enum(["project", "global"]).meta({ ref: "McpDiscoveryScope" })
export type Scope = z.infer<typeof Scope>

export const Ecosystem = z.enum(["claude", "codex", "dsh", "cursor"]).meta({ ref: "McpDiscoveryEcosystem" })
export type Ecosystem = z.infer<typeof Ecosystem>

export const Transport = z
  .enum(["stdio", "streamable-http", "sse", "unknown"])
  .meta({ ref: "McpDiscoveryTransport" })
export type Transport = z.infer<typeof Transport>

export const Status = z
  .enum(["importable", "name_conflict", "already_configured", "native_equivalent", "unsupported"])
  .meta({ ref: "McpDiscoveryStatus" })
export type Status = z.infer<typeof Status>

export const NativeEquivalent = z
  .object({
    kind: z.enum(["tool", "skill"]),
    id: z.string(),
    title: z.string(),
  })
  .strict()
  .meta({ ref: "McpDiscoveryNativeEquivalent" })

export const Item = z
  .object({
    id: z.string(),
    fingerprint: z.string(),
    name: z.string(),
    suggestedTargetName: z.string(),
    ecosystem: Ecosystem,
    sourceScope: Scope,
    sourceLabel: z.string(),
    sourcePath: z.string(),
    transport: Transport,
    summary: z.string(),
    envVarNames: z.array(z.string()),
    missingEnvVars: z.array(z.string()),
    status: Status,
    reason: z.string().optional(),
    nativeEquivalent: NativeEquivalent.optional(),
    recommendedTargetScope: Scope,
    dismissed: z.boolean(),
  })
  .strict()
  .meta({ ref: "McpDiscoveryItem" })
export type Item = z.infer<typeof Item>

export const Issue = z
  .object({
    sourcePath: z.string(),
    message: z.string(),
  })
  .strict()
  .meta({ ref: "McpDiscoveryIssue" })

export const Report = z
  .object({
    scannedAt: z.number().int().nonnegative(),
    scope: Scope,
    items: z.array(Item),
    issues: z.array(Issue),
  })
  .strict()
  .meta({ ref: "McpDiscoveryReport" })
export type Report = z.infer<typeof Report>

export const ImportRequestItem = z
  .object({
    targetID: z.string().trim().min(1),
    targetName: z.string().trim().min(1).optional(),
  })
  .strict()
  .meta({ ref: "McpDiscoveryImportRequestItem" })

export const ImportInput = z
  .object({
    items: z.array(ImportRequestItem).min(1).max(MCP_DISCOVERY_IMPORT_LIMIT),
    targetScope: Scope.optional(),
  })
  .strict()
  .meta({ ref: "McpDiscoveryImportInput" })
export type ImportInput = z.infer<typeof ImportInput>

export const ImportedEntry = z
  .object({
    targetID: z.string(),
    name: z.string(),
    targetScope: Scope,
  })
  .strict()
  .meta({ ref: "McpDiscoveryImportedEntry" })

export const ImportResult = z
  .object({
    imported: z.array(ImportedEntry),
    skipped: z.array(
      z
        .object({
          targetID: z.string(),
          reason: z.string(),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ ref: "McpDiscoveryImportResult" })
export type ImportResult = z.infer<typeof ImportResult>

export const DismissInput = z
  .object({
    fingerprints: z.array(z.string().trim().min(1)).max(256),
    restore: z.boolean().optional(),
  })
  .strict()
  .meta({ ref: "McpDiscoveryDismissInput" })

export const DismissResult = z
  .object({
    ok: z.literal(true),
    dismissedCount: z.number().int().nonnegative(),
  })
  .strict()
  .meta({ ref: "McpDiscoveryDismissResult" })

export const TargetNotFoundError = NamedError.create(
  "McpDiscoveryTargetNotFoundError",
  z.object({
    targetID: z.string(),
    message: z.string(),
  }),
)

export const TargetChangedError = NamedError.create(
  "McpDiscoveryTargetChangedError",
  z.object({
    code: z.literal("discovery_target_changed"),
    targetID: z.string(),
    currentTargetID: z.string(),
    currentRevision: z.string(),
    message: z.string(),
  }),
)
