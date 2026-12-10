import { z } from "zod"

export const CheckSelector = z.enum([
  "build",
  "test",
  "lint",
  "verify_cmd",
  "ui_review",
  "code_quality",
  "code_review",
  "dead_code_review",
  "startup",
  "spec_check",
])
export type CheckSelector = z.infer<typeof CheckSelector>

export const CheckFamily = z.enum(["build", "test", "lint", "verify_cmd"])
export type CheckFamily = z.infer<typeof CheckFamily>

/**
 * Check family must be explicitly declared in NamedCheckConfig.
 * If not provided, defaults to "build".
 */
export function inferFamily(_key: string): CheckFamily {
  return "build"
}
