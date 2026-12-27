import { describe, expect, test } from "bun:test"
import { ExpertSquadInvalidArchiveError } from "../src/utils/expert-squad-import-error"
import { mailboxPresentation } from "../src/utils/mailbox-presentation"

describe("Slices AQ-AR Overlay data contracts (AR-05, AR-07)", () => {
  test("AR-05: empty squad archives retain the error code and raw diagnostic", () => {
    const detail = 'Archive "empty-review.zip" is empty (0 bytes)'
    const err = new ExpertSquadInvalidArchiveError(detail)
    expect(err.code).toBe("empty_archive")
    expect(err.message).toBe(detail)
  })

  test("AR-07: task.settled is a system message that preserves the raw mailbox body", () => {
    const raw = [
      "**Verification result for `notes/samples.csv`**",
      "",
      "- **Data row count:** 60",
      "- **Calculation basis:**",
      "  - Header row: none; line 1 is already a data row (`item-1,color-1,20`).",
    ].join("\n")

    const presented = mailboxPresentation({
      eventType: "task.settled",
      sourceAgentID: "task-control",
      taskTitle: "Verify samples.csv",
      body: raw,
    })
    expect(presented).toMatchObject({ kind: "system", eventType: "task.settled", body: raw })
  })
})
