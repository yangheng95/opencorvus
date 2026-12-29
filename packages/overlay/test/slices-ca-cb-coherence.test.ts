import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { formatSessionRewindPreviewMessage, watchRewindOwnership } from "../src/services/rewind"
import { setLocale } from "../src/utils/i18n"

describe("Round 22 Slices CA & CB pure logic coherence", () => {
  test("CB-01: watchRewindOwnership triggers abort callback immediately when reactive ownership drops", () => {
    const [selectedSession, setSelectedSession] = createSignal("ses-parent")
    const [selectEpoch, setSelectEpoch] = createSignal(1)
    let aborted = 0

    const stop = watchRewindOwnership(
      () => selectedSession() === "ses-parent" && selectEpoch() === 1,
      () => {
        aborted += 1
      },
    )
    expect(aborted).toBe(0)

    // Fork / conversation switch changes selectedSession and selectEpoch.
    setSelectedSession("ses-fork-1")
    setSelectEpoch(2)
    expect(aborted).toBe(1)

    // Subsequent changes do not double-fire after disposal.
    setSelectedSession("ses-other")
    expect(aborted).toBe(1)
    stop()
  })

  test("CB-04: formatSessionRewindPreviewMessage distinguishes partial coverage with zero checkpointed files in EN and ZH", async () => {
    await setLocale("en-US")
    const enPartialEmpty = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 0,
      checkpointCount: 0,
      affectedFiles: [],
      completeness: "partial",
      evictedCount: 0,
      uncheckpointedFiles: [],
    })
    expect(enPartialEmpty).toContain("no checkpointed file edits to revert automatically")
    expect(enPartialEmpty).toContain("Uncheckpointed edits may still remain on disk")

    const enCompleteEmpty = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 0,
      checkpointCount: 0,
      affectedFiles: [],
      completeness: "complete",
      evictedCount: 0,
    })
    expect(enCompleteEmpty).toContain("no workspace file edits to revert")

    await setLocale("zh-CN")
    const zhPartialEmpty = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 0,
      checkpointCount: 0,
      affectedFiles: [],
      completeness: "partial",
      evictedCount: 0,
      uncheckpointedFiles: [],
    })
    expect(zhPartialEmpty).toContain("没有可自动恢复的已检查点文件修改")
    expect(zhPartialEmpty).toContain("未纳入检查点的修改可能仍留在磁盘上")
    await setLocale("en-US")
  })
})
