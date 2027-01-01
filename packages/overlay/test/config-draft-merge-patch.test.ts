import { expect, test } from "bun:test"
import { configDraftMergePatch, mergeLocalEnvironmentDraft } from "../src/services/config"

test("renaming and deleting environment keys sends the precise project merge patch", () => {
  const original = {
    locale: "en-US",
    local_environment: { name: "Review", variables: { KEEP: "original", REMOVE: "remove", OLD: "rename" } },
  }
  const edited = {
    locale: "en-US",
    local_environment: { name: "Review", variables: { KEEP: "original", RENAMED: "rename" } },
  }

  expect(configDraftMergePatch(original, edited)).toEqual({
    local_environment: { variables: { REMOVE: null, OLD: null, RENAMED: "rename" } },
  })
})

test("clearing the last environment variable and setup source expresses both deletions", () => {
  const original = {
    local_environment: { name: "Review", variables: { LAST: "original" }, setup_script: "echo reviewed" },
  }

  expect(configDraftMergePatch(original, { local_environment: { name: "Review", variables: {} } })).toEqual({
    local_environment: { variables: { LAST: null }, setup_script: null },
  })
})

test("creating an environment carries its exact new name and empty variable value", () => {
  const edited = { local_environment: { name: "Review", variables: { EMPTY: "" } } }

  expect(configDraftMergePatch({}, edited)).toEqual(edited)
})

test("a reviewed conflict takes the saved reserve and resubmits only the independent capacity edit", () => {
  const original = { name: "Depot", variables: { CAPACITY: "11", RESERVE: "5" } }
  const edited = { name: "Depot", variables: { CAPACITY: "10", RESERVE: "8" } }
  const current = { name: "South", variables: { CAPACITY: "11", RESERVE: "4", EXTRA: "new" } }
  const merged = mergeLocalEnvironmentDraft(original, edited, current, ["local_environment.variables.RESERVE"])
  expect(merged).toEqual({ name: "South", variables: { CAPACITY: "10", RESERVE: "4", EXTRA: "new" } })
  expect(configDraftMergePatch({ local_environment: current }, { local_environment: merged })).toEqual({
    local_environment: { variables: { CAPACITY: "10" } },
  })
})

test("reviewing a conflict preserves independent deletions and handles renamed variables and new writes", () => {
  const original = { name: "Depot", variables: { OLD: "8", SLOT: "7", "zone.A": "a" }, setup_script: "echo morning" }
  const edited = { name: "Day", variables: { NEW: "", SLOT: "5", "zone.A": "b" } }
  const current = { name: "Depot", variables: { OLD: "8", slot: "6", "zone.A": "c" }, setup_script: "echo morning" }
  const merged = mergeLocalEnvironmentDraft(original, edited, current, ["local_environment.variables.SLOT"])
  expect(merged).toEqual({ name: "Day", variables: { NEW: "", slot: "6", "zone.A": "c" } })
  expect(configDraftMergePatch({ local_environment: current }, { local_environment: merged })).toEqual({
    local_environment: { name: "Day", variables: { OLD: null, NEW: "" }, setup_script: null },
  })
})

test("concurrent creation keeps the accepted setup while preserving local additions", () => {
  const merged = mergeLocalEnvironmentDraft(
    undefined,
    { name: "Local", variables: { COUNT: "9" }, setup_script: "echo first" },
    { name: "Shared", variables: { TEAM: "West" }, setup_script: "echo second" },
    ["local_environment.name", "local_environment.setup_script"],
  )
  expect(merged).toEqual({ name: "Shared", variables: { COUNT: "9", TEAM: "West" }, setup_script: "echo second" })
})
