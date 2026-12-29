import { describe, expect, test } from "bun:test"
import { parseAutomationRecurrence } from "../src/services/automation-recurrence"
import {
  canonicalAutomationDraft,
  canSubmitAutomationDraft,
  isAutomationEditDirty,
  shouldShowAutomationBlocker,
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
  test("global drafts share one submission identity across inactive project and session fields", () => {
    const global = { ...unchangedDraft(), scope: "global" as const, projectTargets: [] }
    const stale = { ...global, sessionID: "session", projectTargets: unchangedDraft().projectTargets, executionMode: "worktree" as const }
    expect(canonicalAutomationDraft(stale)).toEqual(global)
    const definition = { ...baseDefinition, target: { scope: "global" as const } }
    expect([stale, { ...stale, name: "edited" }].map(draft => isAutomationEditDirty(definition, draft)))
      .toEqual([false, true])
  })

  test("a changed prompt survives normalization of whitespace and project order", () => {
    const draft = unchangedDraft()
    const reordered = {
      ...draft, name: "  Daily Status Brief  ", reasoningEffort: " medium ",
      projectTargets: [...draft.projectTargets].reverse(),
    }
    const prompts = [" Summarize project changes ", " Summarize test results "]
    expect(prompts.map(prompt => isAutomationEditDirty(baseDefinition, { ...reordered, prompt }))).toEqual([false, true])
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

  test("reveals create validation blockers only after user interaction while keeping edit blockers immediate", () => {
    const pristineCreate = {
      creating: true,
      touchedName: false,
      touchedPrompt: false,
      touchedAdvancedRule: false,
      name: "",
      prompt: "",
      calendarComplete: true,
      formDirty: false,
    }
    expect(shouldShowAutomationBlocker(pristineCreate)).toBe(false)
    expect(shouldShowAutomationBlocker({ ...pristineCreate, formDirty: true })).toBe(true)
    expect(shouldShowAutomationBlocker({ ...pristineCreate, touchedName: true })).toBe(true)
    expect(shouldShowAutomationBlocker({ ...pristineCreate, touchedPrompt: true })).toBe(true)
    expect(shouldShowAutomationBlocker({ ...pristineCreate, touchedAdvancedRule: true })).toBe(true)
    expect(shouldShowAutomationBlocker({ ...pristineCreate, name: "Daily" })).toBe(true)
    expect(shouldShowAutomationBlocker({ ...pristineCreate, prompt: "Summarize" })).toBe(true)
    expect(shouldShowAutomationBlocker({ ...pristineCreate, calendarComplete: false })).toBe(true)
    expect(shouldShowAutomationBlocker({ ...pristineCreate, creating: false })).toBe(true)
  })
})
