import { expect, test } from "bun:test"
import { fileReferenceRange, fileReferenceReveal, parseFileReference } from "../src/utils/file-reference"
import { markdownProjectFileReference } from "../src/utils/markdown"
import { extractFileReference } from "../src/utils/markdown.links"
import { resolveDocumentFilePath } from "../src/utils/server-path"
import { citedFileTargets } from "../src/utils/conversation-source"

test("line citations select the exact earlier project sources within the answer's session", async () => {
  const directory = async () => ({ entries: [], files: 0, directories: 0, logicalDirectories: 0, bytes: 0 })
  const source = (path: string, sessionID = "here") => ({ type: "source-file", sessionID, path, sourceId: path })
  const answer = { type: "text", sessionID: "here", messageID: "answer" }
  const parts = [
    source("/project/other/app.js", "other"),
    source("/project2/unrelated/app.js"),
    { ...source("/project/files/app.js"), origin: "attachment" },
    source("/project/scripts/APP.js"),
    source("/project/src/app.js"),
    source("/project/src/app.js"),
    answer,
    source("/project/future/app.js"),
  ]
  expect(await citedFileTargets(parseFileReference("app.js:182–184"), "/project", parts, "here", "answer", directory))
    .toEqual([{ path: "src/app.js" }])
  const paths = [source("C:\\repo\\甲\\App.js"), source("C:/repo/乙/app.js"), answer]
  expect(await citedFileTargets(parseFileReference("app.js#L43"), "c:/REPO", paths, "here", "answer", directory))
    .toEqual([{ path: "甲/App.js" }, { path: "乙/app.js" }])
  const network = [source("\\\\host\\share\\图表\\app.js"), answer]
  expect(await citedFileTargets(parseFileReference("app.js:54:5"), "//HOST/share", network, "here", "answer", directory))
    .toEqual([{ path: "图表/app.js" }])
})

test("cited member paths keep directory positions and original archives distinct within the current answer", async () => {
  const path = "回执/登记.csv"
  const item = (file: string, position: number, sessionID = "current") => ({
    type: "source-file", origin: "attachment", provider: "opencorvus-read", sourceId: file + position,
    path: file, title: "报名.zip", sessionID, symbol: `${position} · ${path}`, snippet: "报名表",
  })
  const original = item("/data/a.zip", 2)
  const parts = [
    item("/data/other.zip", 2, "other"), original, original, item("/data/a.zip", 4), item("/data/b.zip", 4),
    { type: "source-file", path: "/project/回执/登记.csv", sessionID: "current", sourceId: "local" },
    { type: "text", messageID: "answer", sessionID: "current" }, item("/data/future.zip", 4),
  ]
  const directory = async () => ({
    entries: ["规则.txt", path, "往年/登记.csv", path].map((path, index) =>
      ({ path, index, directory: false, encrypted: false, bytes: 20 })),
    files: 4, directories: 0, logicalDirectories: 2, bytes: 80,
  })
  expect(await citedFileTargets(parseFileReference(path), "/project", parts, "current", "answer", directory)).toEqual([
    { path: "/data/a.zip", archive: { title: "报名.zip", number: 1, member: { index: 1, path }, excerpt: "报名表" } },
    { path: "/data/a.zip", archive: { title: "报名.zip", number: 1, member: { index: 3, path }, excerpt: "报名表" } },
    { path: "/data/b.zip", archive: { title: "报名.zip", number: 2, member: { index: 1, path }, excerpt: undefined } },
    { path: "/data/b.zip", archive: { title: "报名.zip", number: 2, member: { index: 3, path }, excerpt: "报名表" } },
    { path },
  ])
})

test.each([
  ["output/订单%20账本.sqlite", "output/订单 账本.sqlite"],
  ["output/订单 账本.sqlite", "output/订单 账本.sqlite"],
  ["ledger.db", "ledger.db"],
  ["exports/release.zip", "exports/release.zip"],
  ["exports/release.tar.gz", "exports/release.tar.gz"],
  ["state/会话.custom-state", "state/会话.custom-state"],
  [".gitignore", ".gitignore"],
  ["C:\\data\\订单 账本.sqlite", "C:\\data\\订单 账本.sqlite"],
  ["output/part%2520name.bundle", "output/part%20name.bundle"],
])("authored file destinations retain their path in the workbench: %s", (raw, path) => {
  expect(markdownProjectFileReference(raw)).toEqual({ path, workbenchOnly: true })
})

test("an authored custom file destination resolves against its actual document", () => {
  const reference = markdownProjectFileReference("data/状态.store")
  expect(reference).toEqual({ path: "data/状态.store", workbenchOnly: true })
  expect(resolveDocumentFilePath(reference!.path, { directory: "C:/project", path: "notes/guide.md" })).toBe(
    "notes/data/状态.store",
  )
})

test("an authored custom text file retains its original cited range", () => {
  const reference = markdownProjectFileReference("records/原始.record#L2-L4")
  expect(reference).toEqual({ path: "records/原始.record", line: 2, endLine: 4, workbenchOnly: true })
  expect(fileReferenceReveal(reference!)).toEqual({ startLine: 2, endLine: 4 })
})

test.each([
  ["data/服务%20请求.jsonl", "data/服务 请求.jsonl"],
  ["data/服务 请求.jsonl", "data/服务 请求.jsonl"],
  ["reports/REQUESTS.JSONL", "reports/REQUESTS.JSONL"],
  ["data/part%2520name.jsonl", "data/part%20name.jsonl"],
  ["data/服务%20请求.ndjson", "data/服务 请求.ndjson"],
  ["data/服务 请求.ndjson", "data/服务 请求.ndjson"],
  ["reports/REQUESTS.NDJSON", "reports/REQUESTS.NDJSON"],
  ["data/part%2520name.ndjson", "data/part%20name.ndjson"],
])("JSON Lines destinations retain their exact project path: %s", (raw, path) => {
  expect(markdownProjectFileReference(raw)).toEqual({ path })
})

test.each(["jsonl", "ndjson"])("%s document links retain their source range and document origin", (extension) => {
  const reference = markdownProjectFileReference(`../data/服务%20请求.${extension}#L2-L4`)
  expect(reference).toEqual({ path: `../data/服务 请求.${extension}`, line: 2, endLine: 4 })
  expect(fileReferenceReveal(reference!)).toEqual({ startLine: 2, endLine: 4 })
  expect(resolveDocumentFilePath(reference!.path, { directory: "C:/project", path: "notes/guide.md" })).toBe(
    `data/服务 请求.${extension}`,
  )
})

test.each(["jsonl", "ndjson"])("a Windows %s destination retains its actual cited column", (extension) => {
  const reference = markdownProjectFileReference(`C:\\logs\\服务 请求.${extension}:2:3`)
  expect(reference).toEqual({ path: `C:\\logs\\服务 请求.${extension}`, line: 2, column: 3 })
  expect(fileReferenceReveal(reference!)).toEqual({ startLine: 2, endLine: 2, startColumn: 3 })
})

test.each(["jsonl", "ndjson"])("an authored %s en-dash range maps to its inclusive editor range", (extension) => {
  const reference = markdownProjectFileReference(`data/服务 请求.${extension}:2–4`)
  expect(reference).toEqual({ path: `data/服务 请求.${extension}`, line: 2, endLine: 4 })
  expect(fileReferenceReveal(reference!)).toEqual({ startLine: 2, endLine: 4 })
})

test.each(["jsonl", "ndjson"])("a located %s filename retains its real line", (extension) => {
  const reference = markdownProjectFileReference(`requests.${extension}#L4`)
  expect(reference).toEqual({ path: `requests.${extension}`, line: 4 })
  expect(fileReferenceReveal(reference!)).toEqual({ startLine: 4, endLine: 4 })
})

test.each([
  ["../release%20bundle.zip", "../release bundle.zip", "release bundle.zip"],
  ["../LICENSE", "../LICENSE", "LICENSE"],
  ["./报告%20%2523.bundle", "./报告 %23.bundle", "notes/报告 %23.bundle"],
])("explicit relative Markdown files resolve under the document directory: %s", (raw, path, resolved) => {
  const reference = markdownProjectFileReference(raw)
  expect(reference).toEqual({ path, workbenchOnly: true })
  expect(resolveDocumentFilePath(reference!.path, { directory: "C:/project", path: "notes/guide.md" })).toBe(resolved)
})

test("an explicitly relative extensionless reference retains its cited lines", () => {
  const reference = markdownProjectFileReference("../LICENSE#L2-L3")
  expect(reference).toEqual({ path: "../LICENSE", line: 2, endLine: 3, workbenchOnly: true })
  expect(fileReferenceReveal(reference!)).toEqual({ startLine: 2, endLine: 3 })
})

test("Markdown file links retain headings and the existing source-line grammar", () => {
  const section = markdownProjectFileReference("./notes/target.md#implementation-details-1")
  expect(section).toEqual({ path: "./notes/target.md", markdownSection: "implementation-details-1" })
  expect(fileReferenceReveal(section!)).toEqual({ markdownSection: "implementation-details-1" })

  const source = markdownProjectFileReference("./notes/target.md#L3-L4")
  expect(source).toEqual({ path: "./notes/target.md", line: 3, endLine: 4 })
  expect(fileReferenceReveal(source!)).toEqual({ startLine: 3, endLine: 4 })
})

test("document paths decode separately from encoded Markdown headings", () => {
  expect(markdownProjectFileReference("../保留%20%2523.MDX#%E9%AA%8C%E6%94%B6%E7%BB%93%E6%9E%9C")).toEqual({
    path: "../保留 %23.MDX",
    markdownSection: "%E9%AA%8C%E6%94%B6%E7%BB%93%E6%9E%9C",
  })
})

test.each([
  ["替换票 126.csv:2-3", "替换票 126.csv", { startLine: 2, endLine: 3 }],
  ["./场次 资料/西站  核对.md#L6-L9", "./场次 资料/西站  核对.md", { startLine: 6, endLine: 9 }],
  ["C:\\Gate Logs\\当日 记录.jsonl:7:5", "C:\\Gate Logs\\当日 记录.jsonl", { startLine: 7, endLine: 7, startColumn: 5 }],
] as const)("a located path with spaces keeps its exact filename and range: %s", (text, path, range) => {
  const result = extractFileReference(text)
  expect(result?.reference.path).toBe(path)
  expect(fileReferenceReveal(result!.reference)).toEqual(range)
})

test("a cited location is split off the path it qualifies", () => {
  expect(parseFileReference("src/engine/pipeline.ts:42")).toEqual({ path: "src/engine/pipeline.ts", line: 42 })
  expect(parseFileReference("src/engine/pipeline.ts:42:7")).toEqual({
    path: "src/engine/pipeline.ts",
    line: 42,
    column: 7,
  })
  expect(parseFileReference("  src/a.ts:3  ")).toEqual({ path: "src/a.ts", line: 3 })
})

test("a path without a well-formed location survives intact", () => {
  expect(parseFileReference("src/engine/pipeline.ts")).toEqual({ path: "src/engine/pipeline.ts" })
  // A Windows drive letter is not a location separator: the numeric tail has to
  // run to the end of the string.
  expect(parseFileReference("C:\\repo\\src\\a.ts")).toEqual({ path: "C:\\repo\\src\\a.ts" })
  expect(parseFileReference("C:\\repo\\src\\a.ts:42")).toEqual({ path: "C:\\repo\\src\\a.ts", line: 42 })
  expect(parseFileReference("src/a.ts:0")).toEqual({ path: "src/a.ts:0" })
  expect(parseFileReference("src/a.ts:12.5")).toEqual({ path: "src/a.ts:12.5" })
  expect(parseFileReference("")).toEqual({ path: "" })
})

test("a cited line becomes an editor range", () => {
  expect(fileReferenceRange(parseFileReference("src/a.ts:42"))).toEqual({ startLine: 42, endLine: 42 })
})

test("a cited column survives the location-to-range data mapping", () => {
  expect(fileReferenceRange(parseFileReference("src/a.ts:42:7"))).toEqual({ startLine: 42, endLine: 42, startColumn: 7 })
})

test.each([
  ["src/example.ts#L30", { path: "src/example.ts", line: 30 }],
  ["资料/例子.md#L30-L32", { path: "资料/例子.md", line: 30, endLine: 32 }],
  ["C:\\repo\\example.ts#L30-L30", { path: "C:\\repo\\example.ts", line: 30, endLine: 30 }],
])("a file line anchor retains its exact location: %s", (raw, expected) => {
  expect(parseFileReference(raw as string)).toEqual(expected)
})

test("an anchored line range becomes the inclusive editor range", () => {
  expect(fileReferenceRange(parseFileReference("src/example.ts#L30-L32"))).toEqual({ startLine: 30, endLine: 32 })
  expect(fileReferenceRange(parseFileReference("src/example.ts#L30"))).toEqual({ startLine: 30, endLine: 30 })
})

test.each([
  ["src/example.ts:20-22", { path: "src/example.ts", line: 20, endLine: 22 }],
  ["资料/范围示例.txt:20-22", { path: "资料/范围示例.txt", line: 20, endLine: 22 }],
  ["C:\\repo\\example.ts:20-22", { path: "C:\\repo\\example.ts", line: 20, endLine: 22 }],
  ["example.ts:20-20", { path: "example.ts", line: 20, endLine: 20 }],
])("a source-style colon range retains its complete location: %s", (raw, expected) => {
  expect(parseFileReference(raw as string)).toEqual(expected)
})

test("a source-style range becomes the same inclusive workbench range", () => {
  expect(fileReferenceRange(parseFileReference("资料/范围示例.txt:20-22"))).toEqual({ startLine: 20, endLine: 22 })
})

test.each([
  ["records.csv:1–5", { path: "records.csv", line: 1, endLine: 5 }, { startLine: 1, endLine: 5 }],
  ["资料/范围示例.csv:20–22", { path: "资料/范围示例.csv", line: 20, endLine: 22 }, { startLine: 20, endLine: 22 }],
  ["C:\\repo\\records.csv:5–8", { path: "C:\\repo\\records.csv", line: 5, endLine: 8 }, { startLine: 5, endLine: 8 }],
  ["records.csv:5–5", { path: "records.csv", line: 5, endLine: 5 }, { startLine: 5, endLine: 5 }],
])("an authored en-dash range maps to the complete inclusive file location: %s", (raw, expected, range) => {
  const reference = parseFileReference(raw as string)
  expect(reference).toEqual(expected)
  expect(fileReferenceReveal(reference)).toEqual(range)
})

test.each(["src/example.ts:0-2", "src/example.ts:20-0", "src/example.ts:22-20", "src/example.ts:20-9007199254740992"])(
  "an uninterpreted colon range retains the original reference: %s", (raw) => {
    expect(parseFileReference(raw)).toEqual({ path: raw })
  },
)

test("chat line suffixes resolve to the same inclusive ranges as anchored and numeric citations", () => {
  const path = "C:\\workspace\\a.ts"
  for (const suffix of [":L12-L17", "#L12-L17", ":12-17"]) {
    expect(parseFileReference(path + suffix)).toEqual({ path, line: 12, endLine: 17 })
  }
  expect(parseFileReference(path + ":L12")).toEqual({ path, line: 12 })
})

test.each(["src/example.ts#section", "src/example.ts#L0", "src/example.ts#L30-L12", "src/example.ts#L9007199254740992"])(
  "an uninterpreted fragment retains the complete original reference: %s", (raw) => {
    expect(parseFileReference(raw)).toEqual({ path: raw })
  },
)
