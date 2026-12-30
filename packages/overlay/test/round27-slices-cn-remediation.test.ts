import { afterEach, describe, expect, test } from "bun:test"
import { nativeCatalog } from "../../channel-config/src/native-catalog"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { ApiError } from "../src/services/api"
import { commitReviewToChangeGroups } from "../src/services/diff"
import { selectNextPendingReviewTarget } from "../src/components/FileEditorPane.disk-review"
import { handleComposerSlashKeyDown } from "../src/components/ChatComposer.contract"
import { composerDialogErrorMessage, partitionDroppedAttachments } from "../src/components/ChatComposer.shared"

afterEach(async () => {
  await setLocale("en-US")
})

describe("Round 27 Slice CN overlay pure-logic remediation", () => {
  test("CN-01: every required channel field hint placeholder describes its value instead of marking it optional in both locales", () => {
    const en = enUS as Record<string, string>
    const zh = zhCN as Record<string, string>
    const optionalLabels = new Set(["optional", "可选"])

    for (const channel of nativeCatalog) {
      for (const field of channel.fields) {
        if (!("required" in field) || !field.required) continue
        if (!("placeholder" in field) || !field.placeholder || field.placeholder.kind !== "hint") continue
        const key = field.placeholder.key
        const enValue = en[key]?.trim() ?? ""
        const zhValue = zh[key]?.trim() ?? ""
        expect(enValue.length).toBeGreaterThan(0)
        expect(zhValue.length).toBeGreaterThan(0)
        expect(optionalLabels.has(enValue.toLowerCase())).toBe(false)
        expect(optionalLabels.has(zhValue)).toBe(false)
      }
    }

    expect(en["channel.placeholder.feishu.verificationToken"]).toBe("Verification token")
    expect(zh["channel.placeholder.feishu.verificationToken"]).toBe("验证令牌")
  })

  test("CN-02: commitReviewToChangeGroups projects immutable commit patches into read-only review groups", () => {
    const patch = [
      "diff --git a/src/sample.ts b/src/sample.ts",
      "index 1111111..2222222 100644",
      "--- a/src/sample.ts",
      "+++ b/src/sample.ts",
      "@@ -1,2 +1,2 @@",
      "-export const a = 1",
      "+export const a = 10",
      " export const b = 2",
      "",
    ].join("\n")

    const groups = commitReviewToChangeGroups("/repo/project-cn", {
      head: "29ec114f909a0000000000000000000000000000",
      base: "aa22f9080ff30000000000000000000000000000",
      files: 3,
      additions: 1,
      deletions: 1,
      changes: [
        { file: "src/sample.ts", status: "modified", additions: 1, deletions: 1, patch },
        { file: "square.png", status: "added", additions: 0, deletions: 0 },
        { file: "huge.log", status: "modified", additions: 500, deletions: 0, patchTruncated: true },
      ],
    })

    expect(groups).toHaveLength(1)
    const group = groups[0]!
    expect(group.gitScope).toBeUndefined()
    expect(group.commitRef).toBe("29ec114f909a0000000000000000000000000000")
    expect(group.changes).toHaveLength(3)
    expect(group.changes[0]).toMatchObject({
      file: "src/sample.ts",
      openPath: "src/sample.ts",
      status: "modified",
      isText: true,
      before: "export const a = 1\nexport const b = 2\n",
      after: "export const a = 10\nexport const b = 2\n",
      additions: 1,
      deletions: 1,
    })
    expect(group.changes[0]?.gitPatch).toBeUndefined()
    expect(group.changes[1]).toMatchObject({ file: "square.png", isText: false, additions: null, deletions: null })
    expect(group.changes[2]).toMatchObject({
      file: "huge.log",
      isText: true,
      evidence: { kind: "incomplete", reason: "excerpt" },
    })
  })

  test("CN-03: selectNextPendingReviewTarget advances to the next pending hunk and wraps when resolving the last hunk", () => {
    const hunks = [{ index: 0, id: "h0" }, { index: 2, id: "h2" }, { index: 4, id: "h4" }]
    expect(selectNextPendingReviewTarget(hunks, 1)?.id).toBe("h2")
    expect(selectNextPendingReviewTarget(hunks, 2)?.id).toBe("h2")
    expect(selectNextPendingReviewTarget(hunks, 5)?.id).toBe("h0")
    expect(selectNextPendingReviewTarget([{ index: 0, id: "h0" }], 1)?.id).toBe("h0")
    expect(selectNextPendingReviewTarget([], 0)).toBeUndefined()
  })

  test("CN-04: handleComposerSlashKeyDown releases Tab when no slash option matches and selects when an option matches", () => {
    let dismissed = ""
    let prevented = false
    const unmatchedEvent = {
      key: "Tab",
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault() {
        prevented = true
      },
      stopPropagation() {},
    } as unknown as KeyboardEvent

    const handledEmpty = handleComposerSlashKeyDown(unmatchedEvent, {
      activeSlashQuery: () => ({ raw: "/zzcn999", query: "zzcn999", start: 0, end: 8 }),
      selectedSlashOption: () => null,
      moveSlashHighlight: () => {},
      selectSlashOption: () => {},
      setDismissedSlashQueryKey: (key) => {
        dismissed = key
      },
    })
    expect(handledEmpty).toBe(false)
    expect(prevented).toBe(false)
    expect(dismissed.length).toBeGreaterThan(0)

    let selectedName = ""
    let matchedPrevented = false
    const matchedEvent = {
      ...unmatchedEvent,
      preventDefault() {
        matchedPrevented = true
      },
    } as unknown as KeyboardEvent
    const handledMatched = handleComposerSlashKeyDown(matchedEvent, {
      activeSlashQuery: () => ({ raw: "/he", query: "he", start: 0, end: 3 }),
      selectedSlashOption: () => ({
        name: "help",
        description: "Help",
        source: "builtin",
        runsOnEnter: true,
      }) as never,
      moveSlashHighlight: () => {},
      selectSlashOption: (opt) => {
        selectedName = opt.name
      },
      setDismissedSlashQueryKey: () => {},
    })
    expect(handledMatched).toBe(true)
    expect(matchedPrevented).toBe(true)
    expect(selectedName).toBe("help")
  })

  test("CN-05: composerDialogErrorMessage localizes typed attachment API errors and browser DOMExceptions in en-US and zh-CN", async () => {
    setLocaleData("en-US", enUS as Record<string, unknown>)
    setLocaleData("zh-CN", zhCN as Record<string, unknown>)
    const unreadable = new ApiError(
      422,
      "API 422: Uploaded image/png attachment is not a valid readable image.",
      {
        name: "AttachmentInvalidImageError",
        data: {
          mime: "image/png",
          size: 32,
          reason: "unreadable",
          message: "Uploaded image/png attachment is not a valid readable image.",
        },
      },
    )
    const emptyImage = new ApiError(422, "API 422: Uploaded image/png attachment is empty (0 bytes).", {
      name: "AttachmentInvalidImageError",
      data: { mime: "image/png", size: 0, reason: "empty", message: "empty" },
    })
    const mismatchImage = new ApiError(422, "API 422: format mismatch", {
      name: "AttachmentInvalidImageError",
      data: { mime: "image/png", size: 120, reason: "format_mismatch", message: "mismatch" },
    })
    const tooLarge = new ApiError(413, "API 413: too large", { message: "too large" })
    const domNotFound = new DOMException(
      "A requested file or directory could not be found at the time an operation was processed.",
      "NotFoundError",
    )

    await setLocale("zh-CN")
    expect(composerDialogErrorMessage(unreadable)).toBe("所选 image/png 文件不是有效且可读的图片。")
    expect(composerDialogErrorMessage(emptyImage)).toBe("所选 image/png 图片文件为空。")
    expect(composerDialogErrorMessage(mismatchImage)).toBe("文件内容与声明的 image/png 图片格式不匹配。")
    expect(composerDialogErrorMessage(tooLarge)).toBe("文件大小超过 50 MB 的附件上传上限。")
    expect(composerDialogErrorMessage(domNotFound)).toBe("浏览器无法读取该本地项目，请改选单个可读文件重试。")

    await setLocale("en-US")
    expect(composerDialogErrorMessage(unreadable)).toBe("The selected image/png file is not a valid readable image.")
    expect(composerDialogErrorMessage(emptyImage)).toBe("The selected image/png image file is empty.")
    expect(composerDialogErrorMessage(mismatchImage)).toBe("The file contents do not match the declared image/png image format.")
    expect(composerDialogErrorMessage(tooLarge)).toBe("This file exceeds the 50 MB attachment upload limit.")
    expect(composerDialogErrorMessage(domNotFound)).toBe("This local item could not be read. Select an individual readable file instead.")
  })

  test("CN-06: partitionDroppedAttachments separates dropped folders from valid sibling files before reading bytes", () => {
    const validFile = new File(["hello"], "square.png", { type: "image/png" })
    const dirFile = new File([], "docs", { type: "" })
    const items = [
      {
        kind: "file",
        getAsFile: () => dirFile,
        webkitGetAsEntry: () => ({ isDirectory: true, name: "docs" }),
      },
      {
        kind: "file",
        getAsFile: () => validFile,
        webkitGetAsEntry: () => ({ isDirectory: false, name: "square.png" }),
      },
    ]

    const result = partitionDroppedAttachments({
      items: items as unknown as DataTransferItemList,
      files: [dirFile, validFile] as unknown as FileList,
    })
    expect(result.directoryNames).toEqual(["docs"])
    expect(result.files).toEqual([validFile])

    const filesOnly = partitionDroppedAttachments({
      items: [] as unknown as DataTransferItemList,
      files: [validFile] as unknown as FileList,
    })
    expect(filesOnly.directoryNames).toEqual([])
    expect(filesOnly.files).toEqual([validFile])
  })
})
