import { describe, expect, test } from "bun:test"
import { AgentProfileRegistry, DELEGATED_SUBAGENT_PROFILE_IDS } from "@/agent/profile"
import { AgentRoleContract } from "@/agent/role-contract"
import { RuntimeTemplateID } from "@/agent/runtime-template-id"
import { CapabilityRules } from "@/capability/rules"

describe("Declarative AgentProfileRegistry", () => {
  test("indexes every AgentRoleID, RuntimeTemplateID, and session-local delegated profile as deeply frozen profiles", () => {
    const allIDs = new Set(AgentProfileRegistry.ids())
    for (const roleID of AgentRoleContract.ids) {
      expect(allIDs.has(roleID)).toBe(true)
      const profile = AgentProfileRegistry.get(roleID)
      expect(Object.isFrozen(profile)).toBe(true)
      expect(Object.isFrozen(profile.toolSet)).toBe(true)
    }
    for (const templateID of RuntimeTemplateID.ids) {
      expect(allIDs.has(templateID)).toBe(true)
      const profile = AgentProfileRegistry.get(templateID)
      expect(profile.kind).toBe("runtime-template")
      expect(profile.runtime.dispatchAdapterID).toBeTruthy()
      expect(profile.prompt.mode).toBe("complete")
      expect(profile.prompt.seed?.length).toBeGreaterThan(0)
    }
    for (const delegatedID of DELEGATED_SUBAGENT_PROFILE_IDS) {
      expect(allIDs.has(delegatedID)).toBe(true)
      expect(AgentProfileRegistry.get(delegatedID).kind).toBe("session-local-subagent")
    }
    expect(AgentProfileRegistry.list("runtime-template").length).toBe(RuntimeTemplateID.ids.length)
  })

  test("declares canonical worktree and read-only policies across profiles", () => {
    expect(AgentProfileRegistry.get("build").worktreePolicy).toBe("isolated-task-worktree")
    expect(AgentProfileRegistry.get("orchestrator").worktreePolicy).toBe("explicit")
    expect(AgentProfileRegistry.get("explore").worktreePolicy).toBe("inherit")
    expect(AgentProfileRegistry.get("explore").permission.readOnly).toBe(true)
    expect(AgentProfileRegistry.get("build").permission.readOnly).toBe(false)
  })

  test("resolves delegated subagent profiles and merges read-only denials over parent permissions", () => {
    const defaultProfile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly: false })
    const readOnlyProfile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly: true })

    expect(defaultProfile.id).toBe("delegated-default")
    expect(defaultProfile.permission.readOnly).toBe(false)
    expect(defaultProfile.toolSet.defaultSwitches.delegate_agent).toBe(false)

    expect(readOnlyProfile.id).toBe("delegated-read-only")
    expect(readOnlyProfile.permission.readOnly).toBe(true)
    expect(readOnlyProfile.toolSet.defaultSwitches.edit).toBe(false)
    expect(readOnlyProfile.toolSet.defaultSwitches.write).toBe(false)
    expect(readOnlyProfile.toolSet.defaultSwitches.bash).toBe(false)
    expect(readOnlyProfile.toolSet.defaultSwitches.process).toBe(false)

    const merged = AgentProfileRegistry.mergeDelegatedPermissions(
      readOnlyProfile,
      CapabilityRules.fromConfig({ read: "allow", edit: "allow", bash: "allow" }),
    )
    expect(CapabilityRules.evaluate("edit", "*", merged).action).toBe("deny")
    expect(CapabilityRules.evaluate("write", "*", merged).action).toBe("deny")
    expect(CapabilityRules.evaluate("bash", "*", merged).action).toBe("deny")
    expect(CapabilityRules.evaluate("read", "*", merged).action).toBe("allow")
  })
})
