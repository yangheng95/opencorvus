import { describe, expect, test } from "bun:test"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { capabilityRecoveryGuidance } from "@/capability/recovery-guidance"
import { deferredRoutineToolNames, routineToolPrompt } from "@/capability/routine-tools"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import { Config } from "@/config/config"
import { PromptCatalog } from "@/config/prompt-catalog"
import PROMPT_SYSTEM from "@/session/prompt/system.txt"

const platformTool = (local_ref: string) =>
  capabilityRef({
    kind: "tool",
    source: "platform",
    owner_ref: "tool-registry",
    local_ref,
  })

describe("System prompt and routine tool prompt contracts", () => {
  test("universal system prompt declares target-repo conventions and unified file tool guidance", () => {
    const headings = PROMPT_SYSTEM.split("\n").filter((line) => line.startsWith("# "))
    expect(headings).toEqual([
      "# External evidence",
      "# Autonomy and scope",
      "# Tone and style",
      "# Professional objectivity",
      "# Task management",
      "# Doing tasks",
      "# Following conventions",
      "# Code quality",
      "# Tool usage policy",
      "# Git and workspace",
      "# Code references",
    ])
    expect(PROMPT_SYSTEM).toContain(
      "Follow the target repository's compatibility, migration, and error-handling conventions. Prefer explicit errors over silent fallback paths that hide root causes.",
    )
    expect(PROMPT_SYSTEM).toContain(
      "Match the file's existing language, encoding, and style conventions when writing prompts, comments, documentation, or user-facing strings.",
    )
    expect(PROMPT_SYSTEM).toContain(
      "Use the available file tools instead of shell commands for file operations (`read` instead of `cat`/`head`/`tail`, and the available file-editing/patching or write tools instead of `sed`/`awk`/heredocs).",
    )
    expect(PROMPT_SYSTEM).toContain('isolation: "worktree"')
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

  test("routineToolPrompt appends a single zero-schema deferred authorized tool index line when deferred tools exist", () => {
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
      "Deferred authorized tools (call capability_search with exact tool names or keywords to load schemas on demand): publish_interactive_artifact, schedule, work_artifact_author",
    )
    expect(rendered.split("\n")).toHaveLength(5)
  })
})
