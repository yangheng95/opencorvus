import { describe, expect, test } from "bun:test"
import { permissionForProfile, pickPermissionProfile } from "../src/permission-profile"

describe("channel permission profile", () => {
  test("defaults to standard profile", () => {
    const result = pickPermissionProfile(undefined)
    expect(result).toBe("standard")
  })

  test("rejects unknown profile instead of using standard", () => {
    expect(() => pickPermissionProfile("unknown")).toThrow("Unknown OPENCORVUS_CHANNEL_PERMISSION_PROFILE")
  })

  test("restricted denies mutations and allows observations", () => {
    expect(permissionForProfile("restricted")).toMatchObject({
      security_preset: "read-only",
      permission_mode: "ask",
      permission_rules: {
        allow: expect.arrayContaining(["search_code", "external_code_search", "vision_inspect"]),
        deny: expect.arrayContaining(["bash", "edit", "write", "computer_act", "apply_patch"]),
      },
    })
  })

  test("standard leaves workspace admission to the permission engine", () => {
    expect(permissionForProfile("standard")).toMatchObject({
      security_preset: "auto",
      permission_mode: "workspace_auto",
      permission_rules: { deny: ["question"] },
    })
  })

  test("permissive explicitly selects full access", () => {
    expect(permissionForProfile("permissive")).toEqual({
      security_preset: "full-access",
      permission_mode: "full_access",
      permission_rules: {},
    })
  })
})
