import { describe, expect, test } from "bun:test"
import { questionAnswers } from "@/channel/ingress/interaction"
import { CreateTaskInput } from "@/engine/model-task"
import { DeclarativeHookMapSchema, readHookEntries } from "@/hooks/matcher"
import { Memory } from "@/memory"

describe("Round 36 Backend Astra Remediation (Wave 195)", () => {
  test("EP-01: questionAnswers preserves leading/trailing whitespace for single-question answers", () => {
    const payload = {
      questions: [
        {
          question: "Pick a color",
          header: "Color",
          options: [
            { value: "blue", label: "Blue", description: "Blue color" },
            { value: "red", label: "Red", description: "Red color" },
          ],
          custom: false,
        },
      ],
    }
    expect(questionAnswers(payload, " blue ")).toEqual([[" blue "]])
    expect(questionAnswers(payload, "blue")).toEqual([["blue"]])
    expect(questionAnswers({ activity_reconciliation: true }, " acknowledge_unknown ")).toEqual([
      ["acknowledge_unknown"],
    ])
  })

  test("EP-04: CreateTaskInput validates channelBinding using validateChannelDestination", () => {
    const invalid = CreateTaskInput.safeParse({
      productPillar: "work",
      promptProfile: "dynamic",
      request: "Check binding",
      channelBinding: {
        platform: "telegram",
        channel: "12345",
        thread: "bad-topic",
      },
    })
    expect(invalid.success).toBe(false)
    if (!invalid.success) {
      expect(invalid.error.issues.some((issue) => issue.path.includes("thread"))).toBe(true)
    }

    const valid = CreateTaskInput.safeParse({
      productPillar: "work",
      promptProfile: "dynamic",
      request: "Check binding",
      channelBinding: {
        platform: "telegram",
        channel: "12345",
        thread: "67890",
      },
    })
    expect(valid.success).toBe(true)
  })

  test("EP-05: DeclarativeHookMapSchema and readHookEntries reject tool matcher on non-tool events", () => {
    const invalid = DeclarativeHookMapSchema.safeParse({
      UserPromptSubmit: [{ matcher: "read", command: "echo hi" }],
    })
    expect(invalid.success).toBe(false)
    if (!invalid.success) {
      expect(invalid.error.issues[0]?.path).toEqual(["UserPromptSubmit", 0, "matcher"])
    }

    const valid = DeclarativeHookMapSchema.safeParse({
      PreToolUse: [{ matcher: "read", command: "echo hi" }],
      UserPromptSubmit: [{ command: "echo hi" }],
    })
    expect(valid.success).toBe(true)

    const reported: Array<{ event: string; index?: number }> = []
    const parsed = readHookEntries(
      {
        UserPromptSubmit: [{ matcher: "read", command: "echo hi" }],
        PreToolUse: [{ matcher: "read", command: "echo hi" }],
      },
      (event, index) => reported.push({ event, index }),
    )
    expect(reported).toEqual([{ event: "UserPromptSubmit", index: 0 }])
    expect(parsed.UserPromptSubmit).toEqual([])
    expect(parsed.PreToolUse?.length).toBe(1)
  })

  test("EO-04: Memory.searchPreview reports full_file only when onlyChunk is true and snippet matches content", () => {
    const full = Memory.searchPreview(
      {
        chunkId: "c1",
        fileId: "f1",
        fileTitle: "Doc",
        content: "exact body",
        source: "memory/doc.md",
        kind: "fact",
        importance: 1,
        confidence: 1,
        timeCreated: 1,
        score: 1,
        scope: "project",
        onlyChunk: true,
      },
      100,
    )
    expect(full.textCoverage).toBe("full_file")

    const trimmedExcerpt = Memory.searchPreview(
      {
        chunkId: "c2",
        fileId: "f2",
        fileTitle: "Doc",
        content: "trimmed body",
        source: "memory/doc2.md",
        kind: "fact",
        importance: 1,
        confidence: 1,
        timeCreated: 1,
        score: 1,
        scope: "project",
        onlyChunk: false,
      },
      100,
    )
    expect(trimmedExcerpt.textCoverage).toBe("excerpt")
  })
})
