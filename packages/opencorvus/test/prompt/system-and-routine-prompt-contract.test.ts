import { describe, expect, test } from "bun:test"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { capabilityRecoveryGuidance } from "@/capability/recovery-guidance"
import { deferredRoutineToolNames, routineToolPrompt } from "@/capability/routine-tools"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import { Config } from "@/config/config"
import { PromptCatalog } from "@/config/prompt-catalog"
import { activeCapabilityGuidanceSectionIDs, renderCapabilityBoundGuidance } from "@/prompt/capability-guidance"
import { SOFTWARE_ENGINEERING_DISCIPLINE } from "@/prompt/fragments/software-engineering-discipline"
import PROMPT_SYSTEM from "@/session/prompt/system.txt"

const platformTool = (local_ref: string) =>
  capabilityRef({
    kind: "tool",
    source: "platform",
    owner_ref: "tool-registry",
    local_ref,
  })

describe("System prompt and routine tool prompt contracts", () => {
  test("universal system prompt is role-neutral and tool-agnostic while software-engineering and tool guidance live in dedicated layers", () => {
    const headings = PROMPT_SYSTEM.split("\n").filter((line) => line.startsWith("# "))
    expect(headings).toEqual([
      "# Evidence and honesty",
      "# Autonomy and scope",
      "# Tone and style",
      "# Professional objectivity",
      "# Doing tasks",
    ])
    const seHeadings = SOFTWARE_ENGINEERING_DISCIPLINE.split("\n").filter((line) => line.startsWith("# "))
    expect(seHeadings).toEqual([
      "# Software engineering conventions",
      "# Code quality",
      "# Git and workspace",
      "# Code references",
    ])
    expect(SOFTWARE_ENGINEERING_DISCIPLINE).toContain(
      "Follow the target repository's compatibility, migration, and error-handling conventions. Prefer explicit errors over silent fallback paths that hide root causes.",
    )
    expect(SOFTWARE_ENGINEERING_DISCIPLINE).toContain(
      "Match the file's existing language, encoding, and style conventions when writing prompts, comments, documentation, or user-facing strings.",
    )
    const minimalGuidance = renderCapabilityBoundGuidance({
      agentID: "coding",
      permanentToolIDs: ["bash", "edit", "glob", "process", "read", "search_code", "write"],
    })
    expect(
      activeCapabilityGuidanceSectionIDs({
        agentID: "coding",
        permanentToolIDs: ["bash", "edit", "glob", "process", "read", "search_code", "write"],
      }),
    ).toEqual(["file-tools", "shell-tools", "parallel-reads"])
    expect(minimalGuidance).toContain("Prefer dedicated file tools over shell commands for file operations")
    expect(minimalGuidance).toContain("Use `edit` for file modifications")

    const delegatedGuidance = renderCapabilityBoundGuidance({
      agentID: "coding",
      permanentToolIDs: ["read", "edit", "delegate_agent"],
    })
    expect(delegatedGuidance).toContain('isolation: "worktree"')
    expect(delegatedGuidance).toContain('action: "discard"')
  })

  test("PromptCatalog exposes the universal system prompt as the core_header default", async () => {
    const entries = await PromptCatalog.list({ config: Config.Info.parse({}) })
    const core = entries.find((entry) => entry.scope === "system" && entry.key === "core_header")
    expect(core).toBeDefined()
    expect(core!.default_prompt).toBe(PROMPT_SYSTEM)
  })

  test("routineToolPrompt returns empty string for an empty ref set", () => {
    expect(routineToolPrompt([])).toBe("")
  })

  test("routineToolPrompt emits the concise two-section contract without duplicating per-tool schema descriptions", () => {
    const refs = [
      platformTool("bash"),
      platformTool("capability_search"),
      platformTool("edit"),
      platformTool("question"),
      platformTool("read"),
      platformTool("write"),
    ]
    const rendered = routineToolPrompt(refs)
    const expected = [
      "# Available routine capabilities",
      "The tools declared in your active tool definitions are already callable for this role. Use them directly; do not search for or reveal them first. Their tool definitions provide the exact input contracts. Use capability_search only when a needed specialist or extension capability is not already callable.",
      "# Capability and permission recovery",
      capabilityRecoveryGuidance(refs.map((ref) => ref.local_ref)),
    ].join("\n")

    expect(rendered).toBe(expected)
    expect(rendered.split("\n")).toHaveLength(4)
  })

  test("routineToolPrompt routes recovery guidance to request_orchestrator_decision when present", () => {
    const refs = [platformTool("capability_search"), platformTool("read"), platformTool("request_orchestrator_decision")]
    const rendered = routineToolPrompt(refs)
    expect(rendered).toContain("Use the callable request_orchestrator_decision")
    expect(rendered.split("\n")).toHaveLength(4)
  })

  test("routineToolPrompt appends a single static cache-stable deferred capability guidance line when deferred tools exist", () => {
    const refs = [platformTool("capability_search"), platformTool("read"), platformTool("edit")]
    const grants = createHarnessGrantSet({
      context: { kind: "conversation", agent_id: "work" },
      owner_revision: "deferred-index-test",
      grants: [
        ...refs.map((ref) => ({ ref, access: "discover_execute" as const })),
        { ref: platformTool("work_artifact_author"), access: "discover_execute" as const },
        { ref: platformTool("publish_interactive_artifact"), access: "discover_execute" as const },
        { ref: platformTool("schedule"), access: "discover_execute" as const },
      ],
    })
    const deferred = deferredRoutineToolNames({
      harness: grants,
      visibleToolIDs: ["capability_search", "read", "edit", "work_artifact_author", "publish_interactive_artifact", "schedule"],
      permanentRefs: refs,
    })
    expect(deferred).toEqual(["publish_interactive_artifact", "schedule", "work_artifact_author"])
    const rendered = routineToolPrompt(refs, { deferredToolNames: deferred })
    expect(rendered).toContain(
      "Additional authorized specialist and extension tools are deferred out of active definitions to keep this prompt lean. Use active definitions directly; call capability_search with exact names or keywords to mount missing definitions before invoking them.",
    )
    expect(rendered.split("\n")).toHaveLength(5)
  })
})
