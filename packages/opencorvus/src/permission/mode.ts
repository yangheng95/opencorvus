import z from "zod"

export const PermissionMode = z.enum(["full_access", "workspace_auto", "ask"]).meta({ ref: "PermissionMode" })
export type PermissionMode = z.infer<typeof PermissionMode>
