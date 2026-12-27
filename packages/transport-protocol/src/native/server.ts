import { z } from "zod"
import { parseServerBaseUrl } from "./settings"

const OverlayServerInfoSchema = z
  .object({
    url: z.string(),
    port: z.number().int().min(1).max(65535),
    pid: z.number().int().positive().max(0xffff_ffff),
    occurrenceId: z.string().trim().min(1),
    sidecarLogPath: z.string().min(1).optional(),
  })
  .strict()
  .superRefine(({ url, port }, ctx) => {
    let parsed: URL
    try {
      parsed = parseServerBaseUrl(url)
    } catch {
      ctx.addIssue({ code: "custom", path: ["url"], message: "Invalid managed server base URL" })
      return
    }
    const effectivePort = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80
    if (effectivePort !== port) {
      ctx.addIssue({ code: "custom", path: ["port"], message: "Managed server port must match its URL" })
    }
  })

const StartupFailureKindSchema = z.enum([
  "databaseLocked",
  "databaseVersionAhead",
  "databaseMigrationBlocked",
  "databaseCorrupt",
  "startupTimeout",
  "other",
])

const ManagedStartupFailureSchema = z
  .object({
    executionId: z.string().min(1),
    stage: z.enum(["settings", "prepare", "stop", "spawn", "health"]),
    detail: z.string().min(1),
    logPath: z.string().min(1).optional(),
    failureKind: StartupFailureKindSchema.optional(),
    errorCode: z.string().min(1).optional(),
    databasePath: z.string().min(1).optional(),
    backupPath: z.string().min(1).optional(),
    recovery: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("notRequired") }).strict(),
      z.object({ kind: z.literal("stopped") }).strict(),
      z.object({ kind: z.literal("failed"), detail: z.string().min(1) }).strict(),
    ]),
  })
  .strict()

export const ManagedServerOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("external") }).strict(),
  z.object({ kind: z.literal("ready"), value: OverlayServerInfoSchema }).strict(),
  z.object({ kind: z.literal("failed"), value: ManagedStartupFailureSchema }).strict(),
])

export type OverlayServerInfo = z.infer<typeof OverlayServerInfoSchema>

export type ManagedServerOutcome = z.infer<typeof ManagedServerOutcomeSchema>
