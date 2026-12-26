import { resolveModelContextLimit } from "../src/utils/floating-status-telemetry"
import { configDraftMergePatch } from "../src/services/config"
import { expect, test } from "bun:test"
import {
  applyProviderForm, isProviderFormDirty, mergeDiscoveredProviderModelLimits,
  parseProviderModelLimits, providerFormValues, ProviderModelLimitError,
} from "../src/services/provider-form"

test("round-trips per-model context/output limits, preserves untouched limit.input, merges discovery metadata, and validates positive integers", () => {
  const current = {
    models: {
      "astra-1m": {
        name: "Astra 1M",
        tool_call: true,
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      },
      "custom-bare": {
        name: "Custom Bare",
        tool_call: true,
      },
    },
  }
  const initial = providerFormValues(current)
  expect(initial.modelLimits.get("astra-1m")).toEqual({ input: "922000", context: "1050000", output: "128000" })
  expect(initial.modelLimits.size).toBe(1)

  // Discovery populates blank fields without overwriting existing saved limits.
  const mergedLimits = mergeDiscoveredProviderModelLimits(initial.modelLimits, {
    "astra-1m": { limit: { context: 200_000, output: 16_000 } },
    "custom-bare": { limit: { context: 131_072, output: 32_768 } },
    "discovered-new": { limit: { input: 64_000, output: 8_192 } },
  })
  expect(mergedLimits.get("astra-1m")).toEqual({ input: "922000", context: "1050000", output: "128000" })
  expect(mergedLimits.get("custom-bare")).toEqual({ input: "", context: "131072", output: "32768" })
  expect(mergedLimits.get("discovered-new")).toEqual({ input: "64000", context: "", output: "8192" })

  const saved = applyProviderForm({
    id: "local",
    initial,
    current,
    values: {
      ...initial,
      models: "astra-1m\ncustom-bare\ndiscovered-new",
      modelLimits: new Map([
        ["astra-1m", { input: "922000", context: "1050000", output: "65536" }],
        ["custom-bare", { input: "", context: "131072", output: "" }],
        ["discovered-new", { input: "64000", context: "", output: "8192" }],
      ]),
    },
  })
  expect(saved.models).toEqual({
    "astra-1m": {
      name: "Astra 1M",
      tool_call: true,
      limit: { context: 1_050_000, input: 922_000, output: 65_536 },
    },
    "custom-bare": {
      name: "Custom Bare",
      tool_call: true,
      limit: { context: 131_072 },
    },
    "discovered-new": {
      name: "discovered-new",
      tool_call: true,
      limit: { input: 64_000, output: 8_192 },
    },
  })

  // Clearing both limits deletes the empty limit object cleanly.
  const reloaded = providerFormValues(saved)
  const cleared = applyProviderForm({
    id: "local",
    initial: reloaded,
    current: saved,
    values: {
      ...reloaded,
      modelLimits: new Map([
        ["astra-1m", { input: "922000", context: "1050000", output: "65536" }],
        ["custom-bare", { input: "", context: "", output: "" }],
        ["discovered-new", { input: "", context: "", output: "" }],
      ]),
    },
  })
  expect(cleared.models?.["custom-bare"]).toEqual({ name: "Custom Bare", tool_call: true })
  expect(cleared.models?.["discovered-new"]).toEqual({ name: "discovered-new", tool_call: true })

  // Invalid positive integer input maps to a typed ProviderModelLimitError.
  let err: unknown
  try {
    parseProviderModelLimits(["custom-bare"], new Map([["custom-bare", { input: "", context: "0", output: "" }]]))
  } catch (error) {
    err = error
  }
  expect(err).toBeInstanceOf(ProviderModelLimitError)
  expect(err).toMatchObject({ modelID: "custom-bare", field: "context", reason: "invalid" })

  // Cross-field limits exceeding context window map to typed ProviderModelLimitError (F-32).
  let inputExceedsErr: unknown
  try {
    parseProviderModelLimits(
      ["custom-bare"],
      new Map([["custom-bare", { input: "200000", context: "128000", output: "8192" }]]),
    )
  } catch (error) {
    inputExceedsErr = error
  }
  expect(inputExceedsErr).toBeInstanceOf(ProviderModelLimitError)
  expect(inputExceedsErr).toMatchObject({ modelID: "custom-bare", field: "input", reason: "exceeds_context" })

  let outputExceedsErr: unknown
  try {
    parseProviderModelLimits(
      ["custom-bare"],
      new Map([["custom-bare", { input: "64000", context: "32000", output: "65536" }]]),
    )
  } catch (error) {
    outputExceedsErr = error
  }
  expect(outputExceedsErr).toBeInstanceOf(ProviderModelLimitError)
  expect(outputExceedsErr).toMatchObject({ modelID: "custom-bare", field: "input", reason: "exceeds_context" })

  let outputOnlyExceedsErr: unknown
  try {
    parseProviderModelLimits(
      ["custom-bare"],
      new Map([["custom-bare", { input: "", context: "32000", output: "65536" }]]),
    )
  } catch (error) {
    outputOnlyExceedsErr = error
  }
  expect(outputOnlyExceedsErr).toBeInstanceOf(ProviderModelLimitError)
  expect(outputOnlyExceedsErr).toMatchObject({ modelID: "custom-bare", field: "output", reason: "exceeds_context" })
})

test("independent limits survive discovery, partial edits, clear patches and reopening", () => {
  const current = { models: { a: { limit: { input: 700, context: 1000, output: 100 } } } }
  const initial = providerFormValues(current)
  const limits = mergeDiscoveredProviderModelLimits(initial.modelLimits, {
    b: { limit: { input: 33 } }, c: { limit: { context: 44 } },
  })
  limits.set("a", { input: "", context: "1000", output: "100" })
  const values = { ...initial, models: "a\nb\nc", modelLimits: limits }
  expect(isProviderFormDirty({ id: "local", initial, values, apiKey: "" })).toBe(true)
  const saved = applyProviderForm({ id: "local", initial, current, values })
  expect(configDraftMergePatch({ provider: { local: current } }, { provider: { local: saved } }))
    .toMatchObject({ provider: { local: { models: { a: { limit: { input: null } } } } } })
  expect(providerFormValues(saved).modelLimits).toEqual(limits)
  const catalog = { all: [{ id: "local", models: saved.models }] }
  expect(resolveModelContextLimit(catalog, "local/b")).toBe(33)
  expect(resolveModelContextLimit(catalog, "local/c")).toBe(44)
  expect(resolveModelContextLimit({ all: [{ id: "local", models: current.models }] }, "local/a")).toBe(1000)
})

test("historical inconsistent limits can be corrected, cleared or removed", () => {
  const current = { models: { saved: { limit: { context: 32, output: 64 } } } }
  const initial = providerFormValues(current)
  const input = { id: "local", current, initial }
  expect(isProviderFormDirty({ ...input, values: initial, apiKey: "" })).toBe(false)
  for (const output of ["8", ""]) {
    const values = { ...initial, modelLimits: new Map([["saved", { input: "", context: "32", output }]]) }
    expect(applyProviderForm({ ...input, values }).models.saved.limit)
      .toEqual(output ? { context: 32, output: 8 } : { context: 32 })
  }
  expect(applyProviderForm({ ...input, values: { ...initial, models: "" } }).models).toEqual({})
})

test("limit edits validate the canonical merge and preserve compatible concurrent changes", () => {
  const initial = providerFormValues({ models: { saved: { limit: { context: 128, output: 8 } } } })
  const values = { ...initial, modelLimits: new Map([["saved", { input: "", context: "32", output: "8" }]]) }
  const save = (output: number) => applyProviderForm({
    id: "local", initial, values, current: { models: { saved: { limit: { context: 128, output } } } },
  })
  let conflict: unknown
  try { save(64) } catch (error) { conflict = error }
  expect(conflict).toBeInstanceOf(ProviderModelLimitError)
  expect(conflict).toMatchObject({
    modelID: "saved", field: "output", reason: "exceeds_context", limit: { context: 32, output: 64 },
  })
  expect(save(16).models.saved.limit).toEqual({ context: 32, output: 16 })
})
