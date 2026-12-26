import { describe, expect, test } from "bun:test"
import {
  canManageInstalledSquadPackage,
  hasAvailablePackageActions,
} from "../src/components/settings/expert-squad/presentation"

describe("expert squad package action availability", () => {
  test("keeps package actions enabled for built-in squads with configuration while blocking package management", () => {
    const configurableBuiltin = {
      built_in: true,
      source: { kind: "built_in" as const },
      configuration: { fields: [{ key: "name", label: "Name", type: "text" as const, required: false }] },
    }
    expect(canManageInstalledSquadPackage(configurableBuiltin)).toBe(false)
    expect(hasAvailablePackageActions(configurableBuiltin)).toBe(true)
  })

  test("enables package management and package actions for installed packages in project and global scopes", () => {
    const projectPackage = {
      built_in: false,
      source: {
        kind: "installed_package" as const,
        installation_scope: "project" as const,
        namespace: "acme",
        package_digest: "sha256:proj",
        root: "/workspace/.opencorvus/expert-squads/acme/audit",
        manifest_path: "/workspace/.opencorvus/expert-squads/acme/audit/expert-squad.jsonc",
        readme_path: "/workspace/.opencorvus/expert-squads/acme/audit/README.md",
      },
      configuration: undefined,
    }
    const globalPackage = {
      built_in: false,
      source: {
        kind: "installed_package" as const,
        installation_scope: "global" as const,
        namespace: "acme",
        package_digest: "sha256:glob",
        root: "/home/.opencorvus/expert-squads/acme/audit",
        manifest_path: "/home/.opencorvus/expert-squads/acme/audit/expert-squad.jsonc",
        readme_path: "/home/.opencorvus/expert-squads/acme/audit/README.md",
      },
      configuration: undefined,
    }
    expect(canManageInstalledSquadPackage(projectPackage)).toBe(true)
    expect(hasAvailablePackageActions(projectPackage)).toBe(true)
    expect(canManageInstalledSquadPackage(globalPackage)).toBe(true)
    expect(hasAvailablePackageActions(globalPackage)).toBe(true)
  })
})
