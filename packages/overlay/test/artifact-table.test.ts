import { expect, test } from "bun:test"
import {
  compareArtifactTableBooleans,
  compareArtifactTableDates,
  compareArtifactTableNumbers,
  createArtifactTablePresentation,
} from "../src/services/artifact-table"

const columns = [
  { id: "id", dataType: "string" },
  { id: "region", dataType: "string" },
  { id: "note", dataType: "string" },
  { id: "amount", dataType: "number" },
  { id: "refund", dataType: "boolean" },
  { id: "date", dataType: "date" },
].map((column) => ({ ...column, label: column.id })) as Parameters<ReturnType<typeof createArtifactTablePresentation>["matchesRow"]>[2]
const rows = [
  { id: "A001", region: "华东", note: "普通订单", amount: 10.1, refund: false, date: "2026-11-27T12:00:00" },
  { id: "A003", region: "华东", note: "退款", amount: -2.05, refund: true, date: "2026-11-27T12:00:00" },
  { id: "A004", region: "华南", note: "免费样品", amount: 0, refund: false, date: "2026-11-27T12:00:00" },
]
const zh = createArtifactTablePresentation("zh-CN", { yes: "是", no: "否" })
const en = createArtifactTablePresentation("en-US", { yes: "Yes", no: "No" })
const select = (query: string, presentation = zh) => rows.filter((row) => presentation.matchesRow(query, row, columns)).map((row) => row.id)

test("numeric cells order refunds, zero and precise positive values before stable original scalar placeholders", () => {
  const source = [
    { id: "positive", value: 12.5 }, { id: "pending", value: "待核对" },
    { id: "small-refund", value: -0.5 }, { id: "refund", value: -12.5 },
    { id: "text-number", value: "7" }, { id: "zero", value: 0 },
    { id: "null", value: null }, { id: "fraction", value: 1.25 },
    { id: "missing", value: undefined }, { id: "negative-zero", value: -0 },
  ]
  expect(source.toSorted((a, b) => compareArtifactTableNumbers(a.value, b.value)).map((row) => row.id))
    .toEqual(["refund", "small-refund", "zero", "negative-zero", "fraction", "positive", "pending", "text-number", "null", "missing"])
  expect(source.toSorted((a, b) => compareArtifactTableNumbers(b.value, a.value)).map((row) => row.id))
    .toEqual(["pending", "text-number", "null", "missing", "positive", "fraction", "zero", "negative-zero", "small-refund", "refund"])
})

test("boolean cells order actual false and true while retaining the distinct original scalar group", () => {
  const source = [
    { id: "yes-first", value: true }, { id: "text-false", value: "false" },
    { id: "no-first", value: false }, { id: "null", value: null },
    { id: "zero", value: 0 }, { id: "no-second", value: false },
    { id: "yes-second", value: true }, { id: "missing", value: undefined },
  ]
  expect(source.toSorted((a, b) => compareArtifactTableBooleans(a.value, b.value)).map((row) => row.id))
    .toEqual(["no-first", "no-second", "yes-first", "yes-second", "text-false", "null", "zero", "missing"])
  expect(source.toSorted((a, b) => compareArtifactTableBooleans(b.value, a.value)).map((row) => row.id))
    .toEqual(["text-false", "null", "zero", "missing", "yes-first", "yes-second", "no-first", "no-second"])
  expect(source.map((row) => zh.formatCell(row.value, "boolean")))
    .toEqual(["是", "false", "否", "—", "0", "否", "是", "—"])
})

test("declared scalar comparisons retain valid-value order across the full and filtered original collections", () => {
  const numbers = [12.5, -12.5, -2.5, 2.5, 0, 3.75, 10.25, -0.5, 1.25, 4.5, "待核对", null, "7"]
  const booleans = [true, false, true, false, true, false, true, false, null, true, "false", null, "待核对"]
  const orderedNumbers = numbers.toSorted(compareArtifactTableNumbers)
  const orderedBooleans = booleans.toSorted(compareArtifactTableBooleans)
  expect(orderedNumbers).toEqual([-12.5, -2.5, -0.5, 0, 1.25, 2.5, 3.75, 4.5, 10.25, 12.5, "待核对", null, "7"])
  expect(numbers.filter((value) => typeof value === "number").toSorted(compareArtifactTableNumbers))
    .toEqual(orderedNumbers.slice(0, 10).filter(value => typeof value === "number"))
  expect(orderedBooleans).toEqual([false, false, false, false, true, true, true, true, true, null, "false", null, "待核对"])
  expect(booleans.filter((value) => typeof value === "boolean").toSorted(compareArtifactTableBooleans))
    .toEqual(orderedBooleans.slice(0, 9).filter(value => typeof value === "boolean"))
})

test("table terms combine the order identity and other cells in the same row", () => {
  expect(select("A003 华东 退款")).toEqual(["A003"])
  expect(select("华东 普通订单")).toEqual(["A001"])
})

test("table terms accept reordered repeated words, mixed case and Unicode whitespace", () => {
  expect(select("  退款\t华东\u00a0a003  华东 ")).toEqual(["A003"])
})

test("table returns the original collection order for single and blank queries", () => {
  expect(select("华东")).toEqual(["A001", "A003"])
  expect(select(" \t\u00a0")).toEqual(["A001", "A003", "A004"])
})

test("table searches raw scalar values and current localized boolean and date text", () => {
  expect(select("a003 -2.05 true", en)).toEqual(["A003"])
  expect(select("A003 Yes", en)).toEqual(["A003"])
  expect(select("华南 否")).toEqual(["A004"])
  expect(select("A003 2026年11月27日")).toEqual(["A003"])
})

test("table searches declared values after an empty first cell at full numeric precision", () => {
  const source = { id: null, amount: 1234.567890125, region: "精确" }
  expect([source].filter((row) => en.matchesRow("精确 1,234.567890125", row, columns))).toEqual([source])
  expect(en.formatCell(source.amount, "number")).toBe("1,234.567890125")
})

test("table treats punctuation and path fragments as literal terms", () => {
  const source = [
    { id: "literal", region: "100%_lab", note: "C++ [v2] C:\\数据\\报告.csv" },
    { id: "plain", region: "1000lab", note: "C++ v2 C:\\数据\\报告.csv" },
  ]
  expect(source.filter((row) => zh.matchesRow("[v2] 100%_lab 数据\\报告.csv", row, columns)).map((row) => row.id)).toEqual(["literal"])
})

test("table uses the declared cells as its searchable fields", () => {
  const source = [{ key: "receipt-label", note: "first" }, { key: "second", note: "receipt-label" }]
  expect(source.filter((row) => zh.matchesRow("receipt-label", row, [columns[2]])).map((row) => row.key)).toEqual(["second"])
})

test("table preserves mixed scalar types when formatting boolean columns", () => {
  expect([true, false, "false", 0, null].map((value) => zh.formatCell(value, "boolean"))).toEqual(["是", "否", "false", "0", "—"])
})

test("table dates order offset timestamps by their actual instant in either direction", () => {
  const source = [
    { id: "R01", date: "2026-11-28T23:30:00-05:00" },
    { id: "R02", date: "2026-11-29T01:00:00+14:00" },
    { id: "R03", date: "2026-11-28T18:00:00Z" },
    { id: "R04", date: "2026-11-27T23:30:00-12:00" },
  ]
  expect(source.toSorted((a, b) => compareArtifactTableDates(a.date, b.date)).map((row) => row.id))
    .toEqual(["R02", "R04", "R03", "R01"])
  expect(source.toSorted((a, b) => compareArtifactTableDates(b.date, a.date)).map((row) => row.id))
    .toEqual(["R01", "R03", "R04", "R02"])
})

test("table dates compare equivalent instants and date-only values consistently", () => {
  expect(compareArtifactTableDates("2026-11-29T01:00:00+14:00", "2026-11-28T11:00:00Z")).toBe(0)
  expect(compareArtifactTableDates("2026-11-28", "2026-11-28T00:00:00Z")).toBe(0)
  expect(compareArtifactTableDates("2026-11-28", "2026-11-28T11:00:00Z")).toBe(-1)
})

test("text comparison orders complete long integer identities and numbered labels naturally", () => {
  const source = ["9007199254741005", "9007199254741004", "9007199254740993", "9007199254740992"]
  expect(source.toSorted(zh.compareText)).toEqual([
    "9007199254740992", "9007199254740993", "9007199254741004", "9007199254741005",
  ])
  expect(["记录10", "记录2", "记录1"].toSorted(zh.compareText)).toEqual(["记录1", "记录2", "记录10"])
  expect(["part9007199254740993", "part9007199254740992"].toSorted(en.compareText))
    .toEqual(["part9007199254740992", "part9007199254740993"])
})

test("text comparison retains the same exact identity order across full and selected collections", () => {
  const source = [5, 4, 3, 2, 1, 8, 7, 6, 11, 10, 9, 13, 12]
    .map((index) => ({ index, id: String(9007199254740992n + BigInt(index)) }))
  const ascending = source.toSorted((a, b) => en.compareText(a.id, b.id))
  expect(ascending.map((row) => row.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
  expect(source.filter((row) => row.index <= 5).toSorted((a, b) => en.compareText(a.id, b.id)))
    .toEqual(ascending.filter((row) => row.index <= 5))
  expect(source.toSorted((a, b) => en.compareText(b.id, a.id)).map((row) => row.index))
    .toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
})

test("text comparison preserves source order for collated equals and compares localized displayed scalars", () => {
  const source = [{ id: "001", position: 1 }, { id: "1", position: 2 }, { id: "01", position: 3 }]
  expect(source.toSorted((a, b) => en.compareText(a.id, b.id))).toEqual(source)
  expect(["z", "ä", "a"].toSorted(createArtifactTablePresentation("de-DE", { yes: "Ja", no: "Nein" }).compareText))
    .toEqual(["a", "ä", "z"])
  expect(["z", "ä", "a"].toSorted(createArtifactTablePresentation("sv-SE", { yes: "Ja", no: "Nej" }).compareText))
    .toEqual(["a", "z", "ä"])
  expect([true, 10, 2, null].toSorted(en.compareText).map((value) => en.formatCell(value, "string")))
    .toEqual(["—", "2", "10", "true"])
})

test("table dates retain source order within the unparsed scalar group", () => {
  const source = [
    { id: "missing", date: undefined },
    { id: "later", date: "2026-11-29T00:00:00Z" },
    { id: "blank", date: "" },
    { id: "null", date: null },
    { id: "text", date: "待核对" },
    { id: "earlier", date: "2026-11-28T00:00:00Z" },
    { id: "boolean", date: true },
  ]
  expect(source.toSorted((a, b) => compareArtifactTableDates(a.date, b.date)).map((row) => row.id))
    .toEqual(["earlier", "later", "missing", "blank", "null", "text", "boolean"])
  expect(source.toSorted((a, b) => compareArtifactTableDates(b.date, a.date)).map((row) => row.id))
    .toEqual(["missing", "blank", "null", "text", "boolean", "later", "earlier"])
  expect(source.map((row) => zh.formatCell(row.date, "date")))
    .toEqual(["—", "2026年11月29日", "", "—", "待核对", "2026年11月28日", "true"])
})

test("date columns preserve numeric and boolean source scalars in either presentation locale", () => {
  const source = [0, 7, 12, -1, 1700000000000, false, true, null, undefined]
  const displayed = ["0", "7", "12", "-1", "1700000000000", "false", "true", "—", "—"]
  expect(source.map((value) => zh.formatCell(value, "date"))).toEqual(displayed)
  expect(source.map((value) => en.formatCell(value, "date"))).toEqual(displayed)
})

test("date strings order by their instant beside one stable group of original mixed scalars", () => {
  const source = [
    { id: "R01", date: "2026-12-05" }, { id: "R02", date: 0 },
    { id: "R03", date: "2026-12-04T23:30:00+08:00" }, { id: "R04", date: 7 },
    { id: "R05", date: false }, { id: "R06", date: 12 },
    { id: "R07", date: null }, { id: "R08", date: -1 },
    { id: "R09", date: "待核对" }, { id: "R10", date: "2026-12-06T00:00:00Z" },
  ]
  expect(source.toSorted((a, b) => compareArtifactTableDates(a.date, b.date)).map((row) => row.id))
    .toEqual(["R03", "R01", "R10", "R02", "R04", "R05", "R06", "R07", "R08", "R09"])
  expect(source.toSorted((a, b) => compareArtifactTableDates(b.date, a.date)).map((row) => row.id))
    .toEqual(["R02", "R04", "R05", "R06", "R07", "R08", "R09", "R10", "R01", "R03"])
})

test("date-column search returns the original row for literal numeric placeholders", () => {
  const source = [{ id: "R02", date: 0 }, { id: "R04", date: 7 }, { id: "R08", date: -1 }]
  expect(source.filter((row) => zh.matchesRow("R02 0", row, columns))).toEqual([source[0]])
  expect(source.filter((row) => en.matchesRow("R08 -1", row, columns))).toEqual([source[2]])
})
