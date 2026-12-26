import { expect, test } from "bun:test"
import {
  ExpertSquadVersionSchema,
  expertSquadVersionForTimestamp,
  nextExpertSquadVersion,
} from "../src/expert-squad/version"

test("publication increments exact daily revisions and preserves a later publication day", () => {
  const now = Date.UTC(2026, 11, 26)
  const next = (current: string) => nextExpertSquadVersion({ current, now })
  expect(expertSquadVersionForTimestamp("2026-12-26", 9007199254740993n)).toBe("2026.12.26.9007199254740993")
  expect(next("2026.12.25.99")).toBe("2026.12.26.1")
  expect(next("2026.12.26.9007199254740992")).toBe("2026.12.26.9007199254740993")
  expect(next("2026.12.27.99999999999999999999")).toBe("2026.12.27.100000000000000000000")
  expect(ExpertSquadVersionSchema.safeParse("2026.02.29.1").error?.issues[0]?.message).toBe(
    "version date must be a real calendar date",
  )
})
