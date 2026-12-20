import type { Config } from "@opencorvus-ai/sdk"

const observations = [
  "read", "glob", "list", "search_code", "code_intel", "external_code_search",
  "websearch", "webfetch", "computer_observe", "vision_inspect",
]

// Deny takes precedence over allow. Unmatched tools follow the mode, so a
// catch-all deny would also block every named observation.
const profiles = {
  restricted: {
    security_preset: "read-only",
    permission_mode: "ask",
    permission_rules: {
      allow: observations,
      deny: [
        "question", "bash", "run_script", "edit", "write", "apply_patch", "computer_act",
        "browser_act", "delegate_agent", "skill", "skill_market", "schedule", "memory",
      ],
    },
  },
  standard: {
    security_preset: "auto",
    permission_mode: "workspace_auto",
    permission_rules: { allow: observations, deny: ["question"] },
  },
  permissive: {
    security_preset: "full-access",
    permission_mode: "full_access",
    permission_rules: {},
  },
  passthrough: {},
} satisfies Record<string, Pick<Config, "security_preset" | "permission_mode" | "permission_rules">>

export type PermissionProfile = keyof typeof profiles

export function pickPermissionProfile(input: string | undefined): PermissionProfile {
  const raw = input?.trim().toLowerCase()
  if (!raw) return "standard"
  if (Object.hasOwn(profiles, raw)) return raw as PermissionProfile
  throw new Error(
    `Unknown OPENCORVUS_CHANNEL_PERMISSION_PROFILE="${input}". Valid profiles: ${Object.keys(profiles).join(", ")}`,
  )
}

export function permissionForProfile(profile: PermissionProfile) {
  return structuredClone(profiles[profile])
}
