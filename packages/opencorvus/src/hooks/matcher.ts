import z from "zod"
import { isHttpWebpageUrl } from "@/util/web-url"
export const MAX_TIMEOUT_MS = 120_000
export const ALL_DECLARATIVE_HOOK_EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PreCompact",
  "Stop",
  "SubagentStop",
  "Notification",
] as const

export const DeclarativeHookEventSchema = z.enum(ALL_DECLARATIVE_HOOK_EVENTS)
export type DeclarativeHookEvent = z.infer<typeof DeclarativeHookEventSchema>

export const DeclarativeHookEntrySchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    matcher: z
      .string()
      .trim()
      .min(1, "Hook matcher must contain non-whitespace characters when explicitly specified.")
      .max(256)
      .optional()
      .describe("Optional tool matcher: exact name, pipe-separated names ('edit|write'), glob ('mcp_*'), or /regex/."),
    type: z.enum(["command", "http"]).optional(),
    command: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0, "command hook requires a non-empty 'command' field")
      .describe("Shell command to execute; receives redacted event JSON on stdin.")
      .optional(),
    url: z
      .string()
      .refine(isHttpWebpageUrl, "HTTP hook URL must use an http: or https: URL with a host")
      .describe("HTTP webhook endpoint for type='http' hooks; receives redacted event JSON POST.")
      .optional(),
    headers: z.record(z.string(), z.string()).optional(),
    timeout_ms: z.number().int().min(100).max(MAX_TIMEOUT_MS).optional(),
    cwd: z.string().min(1).optional(),
    env: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
    async: z
      .boolean()
      .optional()
      .describe("When true, execute asynchronously without blocking the triggering turn or tool execution."),
    fail_closed: z
      .boolean()
      .optional()
      .describe("When true, unexpected non-zero exit codes, HTTP failures, or timeouts also block execution."),
    allow_private_network: z
      .boolean()
      .optional()
      .describe(
        "When true, permit HTTP hooks targeting loopback or private network addresses (default false to prevent SSRF).",
      ),
  })
  .strict()
  .superRefine((entry, ctx) => {
    const hasCommand = typeof entry.command === "string" && entry.command.trim().length > 0
    const hasUrl = typeof entry.url === "string" && entry.url.trim().length > 0
    if (hasCommand && hasUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [entry.type === "http" ? "command" : "url"],
        message: "hook entry must specify either 'command' or 'url', not both",
      })
    }
    const kind = resolveDeclarativeHookKind(entry)
    if (kind === "command" && !hasCommand) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["command"],
        message: "command hook requires a non-empty 'command' field",
      })
    }
    if (kind === "http" && !hasUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["url"],
        message: "http hook requires a valid 'url' field",
      })
    }
    if (entry.type === "command" && hasUrl && !hasCommand) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["url"],
        message: "command hook cannot specify 'url'",
      })
    }
    if (entry.type === "http" && hasCommand && !hasUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["command"],
        message: "http hook cannot specify 'command'",
      })
    }
    if (entry.async === true && entry.fail_closed === true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fail_closed"],
        message: "async hooks cannot set fail_closed: true because asynchronous execution cannot block the triggering action",
      })
    }
    if (entry.matcher) {
      const trimmed = entry.matcher.trim()
      if (trimmed.startsWith("/") && trimmed.endsWith("/") && trimmed.length >= 2) {
        try {
          new RegExp(trimmed.slice(1, -1))
        } catch (error) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["matcher"],
            message: `Invalid hook matcher regular expression: ${error instanceof Error ? error.message : String(error)}`,
          })
        }
      } else {
        const alternatives = trimmed
          .split("|")
          .map((item) => item.trim())
          .filter(Boolean)
        if (alternatives.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["matcher"],
            message: "Hook matcher must include at least one non-empty tool pattern",
          })
        }
      }
    }
  })

export type DeclarativeHookEntry = z.infer<typeof DeclarativeHookEntrySchema>

export function resolveDeclarativeHookKind(
  entry: Pick<DeclarativeHookEntry, "type" | "command" | "url">,
): "command" | "http" {
  if (entry.type) return entry.type
  const hasUrl = typeof entry.url === "string" && entry.url.trim().length > 0
  const hasCommand = typeof entry.command === "string" && entry.command.trim().length > 0
  return hasUrl && !hasCommand ? "http" : "command"
}

export const TOOL_MATCHED_EVENTS = new Set<DeclarativeHookEvent>([
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
])

const hookList = z.array(DeclarativeHookEntrySchema.meta({ ref: "DeclarativeHookEntry" })).optional()
export const DeclarativeHookMapSchema = z
  .strictObject(
    Object.fromEntries(DeclarativeHookEventSchema.options.map((event) => [event, hookList])) as Record<
      DeclarativeHookEvent,
      typeof hookList
    >,
  )
  .superRefine((hooks, ctx) => {
    for (const [event, entries] of Object.entries(hooks) as [DeclarativeHookEvent, DeclarativeHookEntry[] | undefined][]) {
      if (!entries || TOOL_MATCHED_EVENTS.has(event)) continue
      entries.forEach((entry, index) => {
        if (entry.matcher !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: [event, index, "matcher"],
            message: `Hook event "${event}" does not support tool matcher "${entry.matcher}"`,
          })
        }
      })
    }
  })

export const DeclarativeHooksFileSchema = z
  .object({
    hooks: DeclarativeHookMapSchema.default({}),
  })
  .strict()

export type DeclarativeHooksConfig = z.infer<typeof DeclarativeHooksFileSchema>

/** Stored sources can have independent errors. Keep each valid entry, including fail-closed hooks. */
export function readHookEntries(value: Record<string, unknown>, report: (event: string, index?: number) => void) {
  const hooks: DeclarativeHooksConfig["hooks"] = {}
  for (const [name, entries] of Object.entries(value)) {
    const event = DeclarativeHookEventSchema.safeParse(name)
    if (!event.success || !Array.isArray(entries)) {
      report(name)
      continue
    }
    hooks[event.data] = entries.flatMap((entry, index) => {
      const parsed = DeclarativeHookEntrySchema.safeParse(entry)
      if (parsed.success && (parsed.data.matcher === undefined || TOOL_MATCHED_EVENTS.has(event.data))) {
        return [parsed.data]
      }
      report(name, index)
      return []
    })
  }
  return hooks
}

function matchGlobPattern(pattern: string, value: string): boolean {
  let p = 0
  let v = 0
  let starIdx = -1
  let matchIdx = 0
  while (v < value.length) {
    if (p < pattern.length && pattern[p] === "*") {
      starIdx = p++
      matchIdx = v
    } else if (p < pattern.length && pattern[p] === value[v]) {
      p++
      v++
    } else if (starIdx !== -1) {
      p = starIdx + 1
      v = ++matchIdx
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === "*") p++
  return p === pattern.length
}

export function matchesTool(matcher: string | undefined, toolName: string | undefined): boolean {
  if (!matcher || matcher === "*") return true
  if (!toolName) return false
  const trimmed = matcher.trim()
  if (!trimmed || trimmed === "*") return true
  if (trimmed.startsWith("/") && trimmed.endsWith("/") && trimmed.length >= 2) {
    try {
      return new RegExp(trimmed.slice(1, -1)).test(toolName)
    } catch {
      return false
    }
  }
  const parts = trimmed
    .split("|")
    .map((item) => item.trim())
    .filter(Boolean)
  return parts.some((pattern) => {
    if (pattern === "*") return true
    if (!pattern.includes("*")) return pattern === toolName
    return matchGlobPattern(pattern, toolName)
  })
}

export function hookIdentity(event: string, entry: DeclarativeHookEntry) {
  return event + ":" + (entry.name ?? entry.matcher ?? "*")
}
export function isBlockingOrExecutable(entry: DeclarativeHookEntry) {
  return Boolean(entry.command || entry.fail_closed || !entry.async)
}
export function changedHookRisk(before?: DeclarativeHooksConfig, after?: DeclarativeHooksConfig) {
  const events = new Set<string>([
    ...Object.keys(before?.hooks ?? {}),
    ...Object.keys(after?.hooks ?? {}),
  ])
  for (const event of events) {
    const prevList = before?.hooks[event as DeclarativeHookEvent] ?? []
    const nextList = after?.hooks[event as DeclarativeHookEvent] ?? []
    const prevRisk = prevList.filter(isBlockingOrExecutable)
    const nextRisk = nextList.filter(isBlockingOrExecutable)
    if (prevRisk.length !== nextRisk.length) return true
    for (let i = 0; i < prevRisk.length; i++) {
      if (JSON.stringify(prevRisk[i]) !== JSON.stringify(nextRisk[i])) return true
    }
    // Reordering a blocking/executable hook relative to non-blocking entries can
    // still alter whether an observation hook runs before a blocking failure.
    if (prevRisk.length > 0 && JSON.stringify(prevList) !== JSON.stringify(nextList)) {
      const prevOrder = prevList.map((entry) => hookIdentity(event, entry))
      const nextOrder = nextList.map((entry) => hookIdentity(event, entry))
      if (JSON.stringify(prevOrder) !== JSON.stringify(nextOrder)) return true
    }
  }
  return false
}
