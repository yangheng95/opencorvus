import { describe, expect, test } from "bun:test"
import { mailboxPresentation, matchesMailboxSearch } from "../src/utils/mailbox-presentation"
import { MissionModelUnavailableError } from "../src/services/composer-model.catalog"

describe("R30 Overlay pure TypeScript contracts", () => {
  test("R30-08: mailboxPresentation maps host sourceAgentID to localized runtime key and matches localized search", () => {
    const item = {
      subject: "Preflight test task",
      body: "Task failed during preflight",
      sourceAgentID: "host",
      expertSquadID: "base",
      taskTitle: "Preflight test task",
      taskDirectory: "C:\\workspace\\proj-a",
      category: "notification" as const,
      eventType: "task.infrastructure.failed",
    }

    expect(mailboxPresentation(item)).toEqual({
      kind: "system",
      eventType: "task.infrastructure.failed",
      body: "Task failed during preflight",
      sourceKey: "review.stream.step.runtime",
      summary: { key: "common.error" },
      detail: "Task failed during preflight",
    })

    const enTranslations: Record<string, string> = {
      "review.stream.step.runtime": "Runtime",
      "common.error": "Error",
      "mailbox.category.notification": "Notice",
    }
    const zhTranslations: Record<string, string> = {
      "review.stream.step.runtime": "运行时",
      "common.error": "错误",
      "mailbox.category.notification": "通知",
    }

    expect(
      matchesMailboxSearch(item, "Runtime", {
        translate: (key) => enTranslations[key] ?? key,
      }),
    ).toBe(true)
    expect(
      matchesMailboxSearch(item, "运行时", {
        translate: (key) => zhTranslations[key] ?? key,
      }),
    ).toBe(true)
  })

  test("R30-07: MissionModelUnavailableError preserves typed identity and Error inheritance", () => {
    const error = new MissionModelUnavailableError("No projected model")
    expect(error).toBeInstanceOf(Error)
    expect(error).toBeInstanceOf(MissionModelUnavailableError)
    expect(error.name).toBe("MissionModelUnavailableError")
    expect(error.message).toBe("No projected model")
  })
})
