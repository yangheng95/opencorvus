import z from "zod"
import { Identifier } from "@/id/id"
import { PermissionDecision } from "./decision"
import { PermissionMode } from "./mode"

export const PermissionProviderKind = z.enum([
  "builtin",
  "plugin",
  "skill",
  "mcp",
  "mcp_app",
  "browser",
  "computer",
  "projected",
  "schedule",
  "external",
])
export type PermissionProviderKind = z.infer<typeof PermissionProviderKind>

export const PermissionIdentity = z
  .string()
  .max(Identifier.MAX_LENGTH)
  .regex(Identifier.canonicalPattern("permission"), { message: "Invalid canonical permission identifier" })
  .meta({ ref: "PermissionIdentity" })

export { PermissionMode }

export const PermissionRequest = z
  .object({
    id: PermissionIdentity,
    projectID: z.string().min(1),
    taskID: z.string().min(1).optional(),
    sessionID: z.string().min(1),
    messageID: z.string().min(1),
    toolCallID: z.string().min(1),
    parentToolCallID: z.string().min(1).optional(),
    parentToolName: z.string().min(1).optional(),
    mode: PermissionMode,
    policyRevision: z.string().min(1),
    providerKind: PermissionProviderKind,
    providerID: z.string().describe("Exact provider identifier. A configured MCP connection may have an empty name."),
    providerDigest: z.string().min(1),
    toolName: z.string().min(1),
    effectClass: z.string().min(1),
    scopeVersion: z.string().min(1),
    scope: z.record(z.string(), z.unknown()),
    fingerprint: z.string().min(1),
    summary: z.string().min(1),
    projectGrantEligible: z.boolean(),
    choices: PermissionDecision.array(),
    timeCreated: z.number().int().positive(),
  })
  .superRefine((request, context) => {
    if (Boolean(request.parentToolCallID) !== Boolean(request.parentToolName)) {
      context.addIssue({
        code: "custom",
        message: "parentToolCallID and parentToolName must be supplied together",
        path: [request.parentToolCallID ? "parentToolName" : "parentToolCallID"],
      })
    }
    if (request.providerID.length > 0 || request.providerKind === "mcp" || request.providerKind === "mcp_app") return
    context.addIssue({ code: "too_small", origin: "string", minimum: 1, inclusive: true, path: ["providerID"] })
  })
  .meta({ ref: "PermissionRequest" })
export type PermissionRequest = z.infer<typeof PermissionRequest>
