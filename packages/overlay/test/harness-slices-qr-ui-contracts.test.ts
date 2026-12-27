import { describe, expect, test } from "bun:test"
import { buildArtifactSpaceProjectOptions } from "../src/services/artifact-space"
import { distinctOptionDescription } from "../src/utils/question-option"
import { resolveAutomationModelDisplay } from "../src/components/settings/scheduled-automations/model"
import { getLocale, loadLocale } from "../src/utils/i18n"

await loadLocale(getLocale())

describe("Slices Q-R Overlay pure logic contracts", () => {
  test("R-05: project options deduplicate active and facet paths while retaining implicit directories", () => {
    const implicitDir = "C:/Users/tester/.local/workspaces/2026/12/27/825f6cce-7f64-49f8-a26c-7b9c3d01d243"
    const options = buildArtifactSpaceProjectOptions({
      facetProjects: [{ projectID: "prj_a", directory: "C:/work/proj-alpha", name: "proj-alpha", count: 2 }],
      projectDirectories: ["C:/work/proj-alpha", implicitDir],
      activeDirectory: "C:/work/proj-alpha",
    })
    expect(options.map((opt) => opt.value)).toEqual(["", "C:/work/proj-alpha", implicitDir])
  })

  test("R-07: distinctOptionDescription drops identical repeated labels and keeps informative descriptions", () => {
    expect(distinctOptionDescription("Spring", "Spring")).toBeUndefined()
    expect(distinctOptionDescription("Spring", "  Spring  ")).toBeUndefined()
    expect(distinctOptionDescription("Spring", "   ")).toBeUndefined()
    expect(distinctOptionDescription("Spring", "Mild rainfall season")).toBe("Mild rainfall season")
  })

  test("R-08: connected automation model resolves the saved provider/model identity", () => {
    const connected = [
      {
        value: "deepseek/deepseek-flash",
        providerID: "deepseek",
        providerLabel: "DeepSeek",
        modelID: "deepseek-flash",
        modelLabel: "DeepSeek V4.1 Flash",
        variants: [],
      },
    ]
    const model = { providerID: "deepseek", modelID: "deepseek-flash" }
    expect(resolveAutomationModelDisplay(model, "global", connected).secondary).toBe(connected[0]!.value)
  })
})
