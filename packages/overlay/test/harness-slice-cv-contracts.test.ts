import { describe, expect, test } from "bun:test"
import { autoGrowHeight } from "../src/components/ui/AutoGrowTextareaMetrics"
import { providerProjectionIssues } from "../src/services/config-load"
import { classifyAutomationProviderLoad } from "../src/components/settings/scheduled-automations/model"
import { classifySpaceGalleryTransition } from "../src/components/ArtifactSpace.gallery"
import { categoricalChartPalette, isDarkSurfaceColor } from "../src/components/interactive-artifact/theme-color"

describe("CV-01 · AutoGrowTextareaMetrics maxHeight cap", () => {
  test("clamps natural line growth to the pane CSS max-height ceiling when tighter than maxLines", () => {
    const uncapped = autoGrowHeight({
      scrollHeight: 260,
      lineHeight: 22,
      padTop: 8,
      padBottom: 8,
      borderTop: 0,
      borderBottom: 0,
      borderBox: true,
      maxLines: 10,
    })
    expect(uncapped).toBe(236)

    const capped = autoGrowHeight({
      scrollHeight: 260,
      lineHeight: 22,
      padTop: 8,
      padBottom: 8,
      borderTop: 0,
      borderBottom: 0,
      borderBox: true,
      maxLines: 10,
      maxHeight: 84,
    })
    expect(capped).toBe(84)
  })
})

describe("CV-02 · Scheduled automations provider readiness classification", () => {
  test("catalog.read issues classify as catalog resource and setup-failed when zero models are available", () => {
    const issues = providerProjectionIssues({
      issues: [
        {
          phase: "catalog.read",
          message: "Model catalog models.json is missing required provider opencorvus",
        },
      ],
    })
    expect(issues).toEqual([
      {
        resource: "catalog",
        phase: "catalog.read",
        message: "Model catalog models.json is missing required provider opencorvus",
      },
    ])

    const classified = classifyAutomationProviderLoad({ ok: true, issues, availableModelCount: 0 })
    expect(classified).toEqual({
      messageKey: "automations.error.provider_setup_failed",
      details: "Model catalog models.json is missing required provider opencorvus",
    })
  })

  test("provider-scoped issue degrades to setup-failed when zero usable models exist and partial warning when models remain", () => {
    const providerIssues = providerProjectionIssues({
      issues: [{ phase: "provider.load", providerID: "openai", message: "Auth refresh failed" }],
    })
    expect(providerIssues[0]?.resource).toBe("provider")

    expect(classifyAutomationProviderLoad({ ok: true, issues: providerIssues, availableModelCount: 0 })).toEqual({
      messageKey: "automations.error.provider_setup_failed",
      details: "Auth refresh failed",
    })

    expect(classifyAutomationProviderLoad({ ok: true, issues: providerIssues, availableModelCount: 2 })).toEqual({
      messageKey: "automations.error.provider_partial_warning_named",
      messageParams: { providers: "openai" },
      details: "Auth refresh failed",
      tone: "warning",
    })
  })
})

describe("CV-04 · Artifact Space Settings round-trip transition classification", () => {
  test("temporary inactivity and return with identical query preserve selection while query or intent changes reset", () => {
    const queryKey = JSON.stringify({ search: "Telemetry", sort: "newest", limit: 40 })
    const initial = classifySpaceGalleryTransition(null, { active: true, queryKey, intent: undefined })
    expect(initial).toBe("reset")

    const suspend = classifySpaceGalleryTransition(
      { initialized: true, active: true, queryKey, intent: undefined },
      { active: false, queryKey, intent: undefined },
    )
    expect(suspend).toBe("suspend")

    const resume = classifySpaceGalleryTransition(
      { initialized: true, active: false, queryKey, intent: undefined },
      { active: true, queryKey, intent: undefined },
    )
    expect(resume).toBe("resume")

    const queryChanged = classifySpaceGalleryTransition(
      { initialized: true, active: true, queryKey, intent: undefined },
      { active: true, queryKey: JSON.stringify({ search: "Rainfall", sort: "newest", limit: 40 }), intent: undefined },
    )
    expect(queryChanged).toBe("reset")

    const newIntent = classifySpaceGalleryTransition(
      { initialized: true, active: false, queryKey, intent: undefined },
      { active: true, queryKey, intent: { id: "ia:ses_1:art_1", origin: null } },
    )
    expect(newIntent).toBe("reset")
  })
})

describe("CV-05 · Theme-aware 12-color categorical chart palette", () => {
  test("provides 12 strictly distinct colors for both dark and light surfaces", () => {
    expect(isDarkSurfaceColor("#141416")).toBe(true)
    expect(isDarkSurfaceColor("rgb(24, 24, 27)")).toBe(true)
    expect(isDarkSurfaceColor("#ffffff")).toBe(false)
    expect(isDarkSurfaceColor("rgb(250, 250, 250)")).toBe(false)

    const dark = categoricalChartPalette("#141416")
    const light = categoricalChartPalette("#ffffff")
    expect(dark).toHaveLength(12)
    expect(light).toHaveLength(12)
    expect(new Set(dark).size).toBe(12)
    expect(new Set(light).size).toBe(12)
    expect(dark).not.toEqual(light)
  })
})
