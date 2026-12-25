import { expect, test } from "bun:test"
import { resolveComposerVariantState } from "../src/services/composer-model"
import { reasoningEffortLabel, sortReasoningVariants } from "../src/services/reasoning-effort"
import { getLocale, setLocale, setLocaleData } from "../src/utils/i18n"
import en from "../src/i18n/en-US.json"
import zh from "../src/i18n/zh-CN.json"

test("canonical effort levels precede provider variants and preserve their identifiers", async () => {
  const sorted = sortReasoningVariants(["max", "review", " low ", "minimal", "xhigh", "none", "high", "medium", "audit/deep", "", "low"])
  expect(sorted).toEqual(["none", "minimal", "low", "medium", "high", "xhigh", "max", "audit/deep", "review"])
  const original = getLocale()
  setLocaleData("en-US", en)
  setLocaleData("zh-CN", zh)
  try {
    await setLocale("en-US")
    expect(sorted.map(level => reasoningEffortLabel(level))).toEqual(["Off", "Minimal", "Low", "Medium", "High", "Extra high", "Max", "audit/deep", "review"])
    await setLocale("zh-CN")
    expect(sorted.map(level => reasoningEffortLabel(level))).toEqual(["关闭", "极低", "低", "中", "高", "超高", "最高", "audit/deep", "review"])
  } finally {
    await setLocale(original)
  }
})

test("composer effort resolves persisted selections, matching defaults and catalog changes", () => {
  const draft = {
    selectedSource: false, effectiveModel: "p/m", composerVariant: "",
    config: { model: "p/m", variant: "low" }, availableVariants: ["high", "low"], catalogLoaded: true,
  }
  const inherited = { supported: true, effectiveVariant: "low", explicit: false, inheritedDefault: "low", availableVariants: ["low", "high"] }
  expect(resolveComposerVariantState(draft)).toEqual(inherited)
  expect(resolveComposerVariantState({ ...draft, composerVariant: "high" })).toEqual({
    ...inherited, explicit: true, effectiveVariant: "high",
  })
  const session = { ...draft, selectedSource: true, composerVariant: "high" }
  expect(resolveComposerVariantState(session)).toEqual({ ...inherited, explicit: true, effectiveVariant: "high", inheritedDefault: "low" })
  expect(resolveComposerVariantState({ ...draft, selectedSource: true, composerVariant: "", inheritedVariant: "low" })).toEqual(inherited)
  expect(resolveComposerVariantState({ ...draft, composerVariant: "high", availableVariants: [], catalogLoaded: false })).toEqual({
    supported: true, effectiveVariant: "high", explicit: true, inheritedDefault: "low", availableVariants: [],
  })
  const empty = { supported: false, effectiveVariant: "", explicit: false, inheritedDefault: "", availableVariants: [] }
  expect(resolveComposerVariantState({ ...session, effectiveModel: "" })).toEqual(empty)
  expect(resolveComposerVariantState({ ...session, availableVariants: [] })).toEqual(empty)
  expect(resolveComposerVariantState({ ...session, availableVariants: ["low"] })).toEqual({
    supported: true, effectiveVariant: "low", explicit: false, inheritedDefault: "low", availableVariants: ["low"],
  })
  expect(resolveComposerVariantState({ ...session, config: { model: "p/m" }, availableVariants: ["low"] })).toEqual({
    ...empty, supported: true, availableVariants: ["low"],
  })
  expect(resolveComposerVariantState({ ...draft, effectiveModel: "p/other" })).toEqual({
    ...empty, supported: true, availableVariants: ["low", "high"],
  })
})
