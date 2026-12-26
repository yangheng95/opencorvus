import { beforeAll, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { customProviderDisplayStatus } from "../src/components/settings/providers/model"
import { resolveResponsiveCategoryAxisLayout } from "../src/services/artifact-vega-layout"
import { artifactSpaceProjectDisplayName, buildArtifactSpaceProjectOptions } from "../src/services/artifact-space"
import { distinctOptionDescription } from "../src/utils/question-option"
import { resolveAutomationModelDisplay } from "../src/components/settings/scheduled-automations/model"
import { setLocale, setLocaleData } from "../src/utils/i18n"

beforeAll(async () => {
  setLocaleData("en-US", enUS)
  setLocaleData("zh-CN", zhCN)
  await setLocale("en-US")
})

describe("Slices Q-R Overlay pure logic contracts", () => {
  test("R-02: customProviderDisplayStatus separates untested configured providers from verified or failed probes", async () => {
    await setLocale("en-US")
    const rawConnected = { tone: "active" as const, label: "Connected", detail: "Connected" }

    const untested = customProviderDisplayStatus(rawConnected)
    expect(untested).toEqual({ tone: "neutral", label: "Configured · Untested" })

    const verified = customProviderDisplayStatus(rawConnected, {
      kind: "result",
      result: { ok: true, providerID: "astra-test", modelID: "sample-1", code: "ok" },
    })
    expect(verified).toEqual({ tone: "ok", label: "Verified" })

    const failed = customProviderDisplayStatus(rawConnected, {
      kind: "result",
      result: { ok: false, providerID: "astra-test", modelID: "sample-1", code: "network_error", message: "unreachable" },
    })
    expect(failed?.tone).toBe("bad")

    await setLocale("zh-CN")
    expect(customProviderDisplayStatus(rawConnected)).toEqual({ tone: "neutral", label: "已配置 · 未测试" })
  })

  test("R-04: resolveResponsiveCategoryAxisLayout prevents label collision in narrow dock and relaxes when expanded", () => {
    const cities = [
      { city: "Boston", rain: 27 },
      { city: "Hangzhou", rain: 90 },
      { city: "Paris", rain: 49 },
      { city: "Seoul", rain: 40 },
      { city: "Shanghai", rain: 54 },
      { city: "Tokyo", rain: 83 },
    ]
    const explicitHorizontalSpec = {
      mark: "bar",
      encoding: {
        x: { field: "city", type: "nominal", axis: { labelAngle: 0 } },
        y: { field: "rain", type: "quantitative" },
      },
    }
    const narrowExplicit = resolveResponsiveCategoryAxisLayout({
      spec: explicitHorizontalSpec,
      data: cities,
      measuredWidth: 320,
      containerSized: true,
    })
    expect(narrowExplicit.key).toStartWith("explicit:")
    expect(narrowExplicit.axisX).toMatchObject({
      labelOverlap: "greedy",
      labelSeparation: 8,
      labelFlush: true,
      labelBound: true,
    })
    expect(typeof narrowExplicit.axisX?.labelLimit).toBe("number")
    expect(narrowExplicit.axisX?.labelLimit as number).toBeLessThanOrEqual(40)

    const wideExplicit = resolveResponsiveCategoryAxisLayout({
      spec: explicitHorizontalSpec,
      data: cities,
      measuredWidth: 900,
      containerSized: true,
    })
    expect(wideExplicit.key).toBe("fit")
    expect(wideExplicit.axisX).toBeUndefined()

    const autoAngleSpec = {
      mark: "bar",
      encoding: {
        x: { field: "city", type: "nominal" },
        y: { field: "rain", type: "quantitative" },
      },
    }
    const narrowAuto = resolveResponsiveCategoryAxisLayout({
      spec: autoAngleSpec,
      data: cities,
      measuredWidth: 320,
      containerSized: true,
    })
    expect(narrowAuto.key).toStartWith("angled:")
    expect(narrowAuto.axisX).toMatchObject({
      labelAngle: -45,
      labelAlign: "right",
      labelBaseline: "top",
      labelOverlap: "greedy",
    })
  })

  test("R-05: Artifact Space maps implicit workspace UUID paths to Workspace <suffix> in both locales", async () => {
    const implicitDir = "C:/Users/tester/.local/workspaces/2026/12/27/825f6cce-7f64-49f8-a26c-7b9c3d01d243"
    await setLocale("en-US")
    expect(artifactSpaceProjectDisplayName(implicitDir)).toBe("Workspace 01d243")
    expect(artifactSpaceProjectDisplayName(implicitDir, "825f6cce-7f64-49f8-a26c-7b9c3d01d243")).toBe("Workspace 01d243")
    expect(artifactSpaceProjectDisplayName(implicitDir, "Custom Lab")).toBe("Custom Lab")

    const options = buildArtifactSpaceProjectOptions({
      facetProjects: [{ projectID: "prj_a", directory: "C:/work/proj-alpha", name: "proj-alpha", count: 2 }],
      projectDirectories: ["C:/work/proj-alpha", implicitDir],
      activeDirectory: "C:/work/proj-alpha",
    })
    expect(options.find((opt) => opt.value === implicitDir)?.label).toBe("Workspace 01d243")

    await setLocale("zh-CN")
    expect(artifactSpaceProjectDisplayName(implicitDir)).toBe("工作区 01d243")
  })

  test("R-07: distinctOptionDescription drops identical repeated labels and keeps informative descriptions", () => {
    expect(distinctOptionDescription("Spring", "Spring")).toBeUndefined()
    expect(distinctOptionDescription("Spring", "  Spring  ")).toBeUndefined()
    expect(distinctOptionDescription("Spring", "   ")).toBeUndefined()
    expect(distinctOptionDescription("Spring", "Mild rainfall season")).toBe("Mild rainfall season")
  })

  test("R-08: resolveAutomationModelDisplay resolves display labels for connected models and marks retained models", async () => {
    await setLocale("zh-CN")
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
    expect(
      resolveAutomationModelDisplay({ providerID: "deepseek", modelID: "deepseek-flash" }, "global", connected),
    ).toEqual({
      primary: "DeepSeek · DeepSeek V4.1 Flash",
      secondary: "deepseek/deepseek-flash",
    })

    expect(
      resolveAutomationModelDisplay({ providerID: "custom", modelID: "retired-1" }, "global", connected),
    ).toEqual({
      primary: "custom/retired-1 · 已保存",
    })
  })
})
