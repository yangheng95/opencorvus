import z from "zod"

export const SandboxModeSchema = z.enum(["read-only", "workspace-write", "full-access"])
export type SandboxMode = z.infer<typeof SandboxModeSchema>
