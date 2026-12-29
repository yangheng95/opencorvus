import { describe, expect, test } from "bun:test"
import { setLocale } from "../src/utils/i18n"
import { formatLocalizedSessionTitle } from "../src/utils/session-title"
import { detailStamp, fullStampWithRelative } from "../src/utils/time"

describe("Round 20 Slice BX pure-logic coherence contracts", () => {
  test("BX-05: formatLocalizedSessionTitle localizes generated fork suffixes in zh-CN while keeping base title verbatim", async () => {
    await setLocale("zh-CN")
    expect(formatLocalizedSessionTitle("BXREAD Inspect Alpha notes (fork #2)")).toBe(
      "BXREAD Inspect Alpha notes（分支 #2）",
    )
    await setLocale("en-US")
    expect(formatLocalizedSessionTitle("BXREAD Inspect Alpha notes (fork #2)")).toBe(
      "BXREAD Inspect Alpha notes (fork #2)",
    )
  })

  test("BX-06: fullStampWithRelative advances relative age as the shared clock timestamp moves forward", async () => {
    await setLocale("en-US")
    const createdAt = Date.UTC(2026, 11, 29, 4, 0, 0)
    const absolute = detailStamp(createdAt)
    const immediate = fullStampWithRelative(createdAt, createdAt + 2_000)
    const fortySecondsLater = fullStampWithRelative(createdAt, createdAt + 40_000)
    const threeMinutesLater = fullStampWithRelative(createdAt, createdAt + 180_000)

    expect(immediate).toBe(`${absolute} — just now`)
    expect(fortySecondsLater).toBe(`${absolute} — 40s ago`)
    expect(threeMinutesLater).toBe(`${absolute} — 3m ago`)
  })
})
