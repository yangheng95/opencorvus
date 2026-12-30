import { beforeAll, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import { setLocaleData } from "../src/utils/i18n"
import { displayToolDetail } from "../src/utils/tool.details"
import { formatSessionRewindPreviewMessage } from "../src/services/rewind"
import { composerPrimaryAction } from "../src/services/composer-primary-action"
import { workLedgerConversationOrdinals, workLedgerConversationTitle, type WorkLedgerChatRow } from "../src/services/work-ledger"

beforeAll(() => {
  setLocaleData("en-US", enUS as Record<string, unknown>)
})

describe("Round 1 chat & composer contracts", () => {
  test("displayToolDetail formats pending/running apply_patch paths without raw JSON", () => {
    const singlePatch = [
      "*** Begin Patch",
      "*** Update File: src/notes.ts",
      "@@",
      "-old",
      "+new",
      "*** End Patch",
    ].join("\n")
    expect(displayToolDetail("apply_patch", { patchText: singlePatch }, { status: "running" })).toBe("src/notes.ts")

    const multiPatch = [
      "*** Begin Patch",
      "*** Update File: src/notes.ts",
      "*** Add File: test/notes.test.ts",
      "*** End Patch",
    ].join("\n")
    expect(displayToolDetail("apply_patch", { patchText: multiPatch }, { status: "pending" })).toContain("2")
  })

  test("formatSessionRewindPreviewMessage places delete count before trailing colon", () => {
    const text = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 5,
      patchCount: 2,
      checkpointCount: 2,
      affectedFiles: ["src/calc.ts", "test/format.test.ts"],
      affectedFileOperations: [
        { path: "src/calc.ts", operation: "restore" },
        { path: "test/format.test.ts", operation: "delete" },
      ],
      skippedFiles: [],
      completeness: "complete",
    })
    const firstLine = text.split("\n")[0] ?? ""
    expect(firstLine).toMatch(/\(.*1\):$/)
  })

  test("composerPrimaryAction stays stop during new-chat submission", () => {
    expect(composerPrimaryAction({ activeWork: true, hasDraft: false })).toBe("stop")
    expect(composerPrimaryAction({ activeWork: true, hasDraft: true })).toBe("send")
  })

  test("duplicate fork-suffixed chat titles receive distinct ordinals and formatted titles", () => {
    const a: WorkLedgerChatRow = {
      kind: "chat",
      experience: "work",
      id: "ses_1",
      sessionID: "ses_1",
      title: "Invoice Audit (fork #1)",
      directory: "D:/repo",
      created: 100,
      started: 100,
      updated: 110,
      pinned: false,
      status: "idle",
    }
    const b: WorkLedgerChatRow = { ...a, id: "ses_2", sessionID: "ses_2", created: 200, started: 200 }
    const ordinals = workLedgerConversationOrdinals([a, b])
    expect(ordinals.get("ses_1")).toBe(1)
    expect(ordinals.get("ses_2")).toBe(2)
    expect(workLedgerConversationTitle(a, ordinals.get("ses_1"))).not.toBe(
      workLedgerConversationTitle(b, ordinals.get("ses_2")),
    )
  })
})
