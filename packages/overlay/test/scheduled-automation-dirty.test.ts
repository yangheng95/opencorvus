import { describe, expect, test } from "bun:test"
import { parseAutomationRecurrence } from "../src/services/automation-recurrence"
import {
  canSubmitAutomationDraft,
  isAutomationEditDirty,
  type AutomationEditDraftSnapshot,
} from "../src/components/settings/scheduled-automations/draft"

const baseDefinition = {
  name: "Daily Status Brief",
  prompt: "Summarize project changes",
  target: { scope: "project" as const, projectIds: ["proj_alpha", "proj_beta"] },
  executionMode: "local" as const,
  recurrence: "DTSTART;TZID=Asia/Shanghai:20261225T090000\nRRULE:FREQ=DAILY",
  model: { providerID: "openai", modelID: "gpt-6.1-sol" },
  reasoningEffort: "medium",
}

function unchangedDraft(def = baseDefinition): AutomationEditDraftSnapshot {
  const recurrence = parseAutomationRecurrence(def.recurrence)
  return {
    name: def.name,
    prompt: def.prompt,
    scope: def.target.scope,
    sessionID: "",
    projectTargets: def.target.projectIds.map((projectID) => ({ kind: "project" as const, projectID })),
    executionMode: def.executionMode,
    recurrence,
    model: def.model,
    reasoningEffort: def.reasoningEffort,
  }
}

describe("scheduled automation edit dirty tracking", () => {
  test("reports clean when all fields match saved automation or differ only by surrounding whitespace", () => {
    const clean = unchangedDraft()
    expect(isAutomationEditDirty(baseDefinition, clean)).toBe(false)
    expect(
      isAutomationEditDirty(baseDefinition, {
        ...clean,
        name: "  Daily Status Brief  ",
        prompt: "\nSummarize project changes  ",
        projectTargets: [
          { kind: "project", projectID: "proj_beta" },
          { kind: "project", projectID: "proj_alpha" },
        ],
        reasoningEffort: " medium ",
      }),
    ).toBe(false)
  })

  test("detects edits to name, prompt, scope, project targets, execution mode, model, reasoning, and recurrence", () => {
    const clean = unchangedDraft()
    expect(isAutomationEditDirty(baseDefinition, { ...clean, name: "Weekly Brief" })).toBe(true)
    expect(isAutomationEditDirty(baseDefinition, { ...clean, prompt: "Audit tests" })).toBe(true)
    expect(isAutomationEditDirty(baseDefinition, { ...clean, scope: "global", projectTargets: [] })).toBe(true)
    expect(
      isAutomationEditDirty(baseDefinition, {
        ...clean,
        projectTargets: [{ kind: "project", projectID: "proj_alpha" }],
      }),
    ).toBe(true)
    expect(isAutomationEditDirty(baseDefinition, { ...clean, executionMode: "worktree" })).toBe(true)
    expect(
      isAutomationEditDirty(baseDefinition, {
        ...clean,
        model: undefined,
      }),
    ).toBe(true)
    expect(isAutomationEditDirty(baseDefinition, { ...clean, reasoningEffort: "high" })).toBe(true)
    expect(
      isAutomationEditDirty(baseDefinition, {
        ...clean,
        recurrence: { ...clean.recurrence, time: "10:30" },
      }),
    ).toBe(true)
    expect(
      isAutomationEditDirty(baseDefinition, {
        ...clean,
        recurrence: { ...clean.recurrence, preset: "custom", customRule: "not-a-valid-rrule" },
      }),
    ).toBe(true)
  })

  test("gates submit readiness when an edit draft is clean", () => {
    const input = {
      busy: false,
      name: "Daily Status Brief",
      prompt: "Summarize project changes",
      scope: "project" as const,
      sessionTargetID: "",
      selectedProjectCount: 2,
      preset: "daily" as const,
      advancedRule: "",
    }
    expect(canSubmitAutomationDraft({ ...input, dirty: false })).toBe(false)
    expect(canSubmitAutomationDraft({ ...input, dirty: true })).toBe(true)
  })
})
