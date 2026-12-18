import { expect, test } from "bun:test"
import { generalization } from "../../src/rsi/generalization"
const rows = Array.from({ length: 50 }, (_, i) => ({
  projectID: "p" + Math.floor(i / 10),
  familyID: "f" + Math.floor(i / 10),
  occurrenceID: "occ" + i,
  bundleOID: "bundle",
  authorized: true,
  training: i < 30,
  gain: 0.125,
}))
test("five independent projects have two unseen holdouts, a paired benefit, and deduplicated occurrences", () => {
  expect(generalization([...rows, ...rows], "bundle")).toEqual({
    qualified: true,
    projectIDs: ["p0", "p1", "p2", "p3", "p4"],
    taskFamilies: ["f0", "f1", "f2", "f3", "f4"],
    holdouts: ["p3", "p4"],
    occurrences: 50,
    gain: 0.125,
    lower99: 0.125,
  })
  expect(generalization(rows.slice(1), "bundle")).toMatchObject({ qualified: false, occurrences: 49 })
  expect(
    generalization([...rows, ...rows.map((s, i) => ({ ...s, projectID: "p0", occurrenceID: "extra" + i }))], "bundle"),
  ).toMatchObject({ qualified: false, occurrences: 100 })
  expect(generalization(rows, "bundle", 5, new Set(["p3"]))).toMatchObject({ qualified: false, holdouts: ["p4"] })
})
