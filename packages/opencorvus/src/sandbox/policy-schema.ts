import z from "zod"
import { SandboxModeSchema } from "./mode"
export const SandboxPolicySchema = z
  .object({
    mode: SandboxModeSchema,
    modeSource: z.enum(["explicit", "default"]).default("explicit"),
    networkSource: z.enum(["explicit", "default"]).default("default"),
    requireKernelIsolation: z.boolean().default(false),
    replay: z.literal(true).optional(),
    workspaceRoot: z.string().min(1),
    cwd: z.string().min(1).optional(),
    allowNetwork: z.boolean().default(false),
    allowedDomains: z.array(z.string().min(1)).default([]),
    extraWritablePaths: z.array(z.string().min(1)).default([]),
    protectedWorkspaceSubpaths: z.array(z.string().min(1)).optional(),
    deniedSensitiveSubpaths: z.array(z.string().min(1)).optional(),
  })
  .strict()

export type SandboxPolicy = z.infer<typeof SandboxPolicySchema>
