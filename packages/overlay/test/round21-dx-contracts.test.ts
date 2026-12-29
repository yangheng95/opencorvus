import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { fillTemplate, setLocale, setLocaleData, t, tc } from "../src/utils/i18n"

describe("Round 21 DX pure i18n and pluralization contracts", () => {
  test("DX-04 & DX-07: bilingual commit drawer close copy and file/record pluralization", async () => {
    setLocaleData("en-US", enUS as Record<string, unknown>)
    setLocaleData("zh-CN", zhCN as Record<string, unknown>)

    await setLocale("en-US")
    expect(t("diff.commit.button")).toBe("Commit")
    expect(t("diff.commit.close")).toBe("Close")
    expect(t("diff.commit.close_hint")).toBe("Close commit form")
    const oneFileThreeRecordsEn = t("files.recorded_files_and_records", {
      files: tc("files.file_count", 1, { count: "1" }),
      records: tc("files.record_count", 3, { count: "3" }),
    })
    expect(oneFileThreeRecordsEn).toBe("1 file · 3 records")
    const twoFilesOneRecordEn = t("files.recorded_files_and_records", {
      files: tc("files.file_count", 2, { count: "2" }),
      records: tc("files.record_count", 1, { count: "1" }),
    })
    expect(twoFilesOneRecordEn).toBe("2 files · 1 record")

    await setLocale("zh-CN")
    expect(t("diff.commit.button")).toBe("提交")
    expect(t("diff.commit.close")).toBe("收起")
    expect(t("diff.commit.close_hint")).toBe("收起提交表单")
    const oneFileThreeRecordsZh = t("files.recorded_files_and_records", {
      files: tc("files.file_count", 1, { count: "1" }),
      records: tc("files.record_count", 3, { count: "3" }),
    })
    expect(oneFileThreeRecordsZh).toBe("1 个文件 · 3 条变更记录")
    expect(fillTemplate("{{a}}", { a: "ok" })).toBe("ok")
  })
})
