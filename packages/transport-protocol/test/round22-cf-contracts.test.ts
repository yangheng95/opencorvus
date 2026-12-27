import { expect, test } from "bun:test"
import { decodePreviewSelection } from "../src/native/preview"
import { visibleComposerReferences, visibleMentionDirectiveRanges } from "../src/visible-mentions"

const bounds = { x: 0, y: 1, width: 20, height: 10, label: "target" }

test.each([500, 501, 16_384])("preview identity survives %i Unicode code points intact", (length) => {
  const identity = " " + "𠮷".repeat(length - 2) + " "
  const selection = { ...bounds, selector: identity, jsPath: identity, domPath: identity, pageUrl: identity }
  const result = decodePreviewSelection({
    kind: "comment",
    selection: { ...selection, textPreview: "🙂".repeat(501) },
    comment: "inspect",
  })
  expect(result).toEqual({
    kind: "comment",
    selection: { ...selection, textPreview: "🙂".repeat(500) },
    comment: "inspect",
  })
})

test("oversized preview identities produce a selection validation error", () => {
  const selection = { ...bounds, selector: "𠮷".repeat(16_385) }
  expect(() => decodePreviewSelection({ kind: "comment", selection, comment: "inspect" })).toThrow(
    "browser preview selection comment result is invalid",
  )
})

test("mention boundaries use the preceding Unicode character and retain editor offsets", () => {
  const prefix = 'a@skill("ascii") 中文@skill("example") 𠮷@mission("letter") 𝟙@squad("digit") 🙂'
  const skill = '@skill("valid")'
  const text = prefix + skill + '，@mission(“review”) @squad("base")'
  expect(visibleMentionDirectiveRanges(text)[0]).toEqual({
    start: prefix.length,
    end: prefix.length + skill.length,
    kind: "skill",
    value: "valid",
  })
  expect(visibleComposerReferences(text)).toEqual({
    skillNames: ["valid"],
    missionSkillNames: ["review"],
    expertSquadIDs: ["base"],
  })
})

test("guest comments preserve 2000 Unicode code points and fractional dimensions", () => {
  const selection = { ...bounds, width: 0.25, height: 0.125 }
  const payload = { kind: "comment" as const, selection, comment: "𠮷".repeat(2000) }
  expect(decodePreviewSelection(payload)).toEqual(payload)
  expect(() => decodePreviewSelection({ ...payload, comment: payload.comment + "界" })).toThrow(
    "browser preview selection comment exceeds 2000 code points",
  )
})
