import { expect, test } from "bun:test"
import { delimitedTextFormat } from "@opencorvus-ai/util/mime"
import {
  delimitedArtifactTable,
  delimitedCellComparator,
  DelimitedTableLimitError,
} from "../src/services/delimited-text-table"

const table = (source: string) =>
  delimitedArtifactTable("summary.csv", source, "csv", (position) => `Column ${position}`)

test("declared CSV and TSV media types select their explicit delimiter", () => {
  expect(
    ["text/csv", "text/csv; charset=utf-8", "TEXT/TAB-SEPARATED-VALUES; charset=UTF-8"].map(delimitedTextFormat),
  ).toEqual(["csv", "csv", "tsv"])
})

test("bounded tables count logical records and reject wide rows before rectangular expansion", () => {
  const parse = (source: string) =>
    delimitedArtifactTable("manifest.csv", source, "csv", String, { columns: 2, rows: 1 })
  const source = 'id,label\r\n0001,"first\nsecond"'
  expect(parse(source).rows).toEqual([{ "column-0": "0001", "column-1": "first\nsecond" }])
  expect(() => parse(source + "\n0002,extra")).toThrow(DelimitedTableLimitError)
  expect(() => parse(source + ",extra")).toThrow(DelimitedTableLimitError)
})

test("TSV retains duplicate header positions, quoted tabs, CRLF, literal commas and long integer identities", () => {
  const source =
    '\uFEFF序号\t备注\t备注\t金额\r\n9007199254740993\t"含\t制表符"\t"第一行\r\n第二行"\t-2.50\r\n0001\t"say ""hello"",Café Ω 😀"\t=SUM(A1)\t0.10\r\n'
  const result = delimitedArtifactTable("逐行 核对.tsv", source, "tsv", (position) => `Column ${position}`)
  expect(result).toEqual({
    schemaVersion: "1",
    renderer: "table@1",
    title: "逐行 核对.tsv",
    columns: [
      { id: "column-0", label: "序号", dataType: "string" },
      { id: "column-1", label: "备注", dataType: "string" },
      { id: "column-2", label: "备注", dataType: "string" },
      { id: "column-3", label: "金额", dataType: "string" },
    ],
    rows: [
      { "column-0": "9007199254740993", "column-1": "含\t制表符", "column-2": "第一行\r\n第二行", "column-3": "-2.50" },
      { "column-0": "0001", "column-1": 'say "hello",Café Ω 😀', "column-2": "=SUM(A1)", "column-3": "0.10" },
    ],
  })
  expect(
    result.rows.slice().sort((left, right) => delimitedCellComparator("en-US")(right["column-3"], left["column-3"])),
  ).toEqual([result.rows[1], result.rows[0]])
})

test("TSV empty documents, unnamed columns, wide and short records have complete positional output", () => {
  const tsv = (source: string) => delimitedArtifactTable("原件.tsv", source, "tsv", (position) => `列 ${position}`)
  expect(tsv("\uFEFF")).toEqual({
    schemaVersion: "1",
    renderer: "table@1",
    title: "原件.tsv",
    columns: [{ id: "column-0", label: "列 1", dataType: "string" }],
    rows: [],
  })
  expect(tsv("列甲\t\r\n").rows).toEqual([])
  const result = tsv("列甲\t\r\n\uFEFF原值\t\t字面,逗号\r\n末项\r\n")
  expect(result.columns.map(({ id, label }) => [id, label])).toEqual([
    ["column-0", "列甲"],
    ["column-1", "列 2"],
    ["column-2", "列 3"],
  ])
  expect(result.rows).toEqual([
    { "column-0": "\uFEFF原值", "column-1": "", "column-2": "字面,逗号" },
    { "column-0": "末项", "column-1": "", "column-2": "" },
  ])
})

test("decimal comparison orders exact amounts, signs, exponents and large integers with original strings", () => {
  const compare = delimitedCellComparator("en-US")
  expect(["150.00", "50.00", "100.00"].sort(compare)).toEqual(["50.00", "100.00", "150.00"])
  expect(["9.2", "9.11", "-2", "-10", "1e2", "001", ".05"].sort(compare)).toEqual([
    "-10",
    "-2",
    ".05",
    "001",
    "9.11",
    "9.2",
    "1e2",
  ])
  expect(["9007199254740993", "9007199254740992"].sort(compare)).toEqual(["9007199254740992", "9007199254740993"])
})

test("mixed CSV values form ordered empty, decimal and localized text groups", () => {
  expect(["row10", "2", "", "row2", "-1", "row1"].sort(delimitedCellComparator("en-US"))).toEqual([
    "",
    "-1",
    "2",
    "row1",
    "row2",
    "row10",
  ])
})

for (const locale of ["en-US", "zh-CN"]) {
  test(`${locale} decimal text orders signed values beyond exponent limits and keeps equal values stable`, () => {
    const values = [
      "2e9000000000000001", "1e9000000000000001", "2e-9000000000000001", "1e-9000000000000001",
      "-1e9000000000000001", "-2e9000000000000001", "-1e-9000000000000001", "-2e-9000000000000001",
      "-0e999999999999999999999", "+0e-999999999999999999999", "1e2", "-2.50",
      "10e9000000000000000", "+.10e-9000000000000000", "0.00",
    ]
    const records = values.map((value, index) => ({ id: index + 1, value }))
    const compare = delimitedCellComparator(locale)
    expect(records.toSorted((a, b) => compare(a.value, b.value)).map(({ id }) => id)).toEqual([
      6, 5, 12, 8, 7, 9, 10, 15, 4, 14, 3, 11, 2, 13, 1,
    ])
    expect(records.toSorted((a, b) => compare(b.value, a.value)).map(({ id }) => id)).toEqual([
      1, 2, 13, 11, 3, 4, 14, 9, 10, 15, 7, 8, 12, 5, 6,
    ])
  })
}

test("decimal text normalizes coefficients and arbitrary exponent offsets into exact stable order", () => {
  const values = [
    "9e900000000000000000000", "001.2300e900000000000000000000", "123e899999999999999999998",
    ".1234e900000000000000000001", "+12.300e899999999999999999999", "0e999999999999999999999",
  ]
  expect(values.toSorted(delimitedCellComparator("en-US"))).toEqual([
    values[5], values[1], values[2], values[4], values[3], values[0],
  ])
})

test("decimal text preserves exact signs, zero, decimal points and significant fractional digits", () => {
  const compare = delimitedCellComparator("en-US")
  expect(compare(".10E+2", "10.")).toBe(0)
  expect(compare("-000.0e+99999", "+0.0e-999999999999999999999")).toBe(0)
  expect(compare("1.0000000000000000000000000000000000000001", "1")).toBe(1)
  expect(compare("-1.0000000000000000000000000000000000000001", "-1")).toBe(-1)
})

test("canonical order delivery keeps its headers, region order and decimal strings", () => {
  expect(table("region,paid_count,paid_amount\n华东,2,150.00\n华北,2,50.00\n华南,2,100.00\n")).toEqual({
    schemaVersion: "1",
    renderer: "table@1",
    title: "summary.csv",
    columns: [
      { id: "column-0", label: "region", dataType: "string" },
      { id: "column-1", label: "paid_count", dataType: "string" },
      { id: "column-2", label: "paid_amount", dataType: "string" },
    ],
    rows: [
      { "column-0": "华东", "column-1": "2", "column-2": "150.00" },
      { "column-0": "华北", "column-1": "2", "column-2": "50.00" },
      { "column-0": "华南", "column-1": "2", "column-2": "100.00" },
    ],
  })
})

test("quoted commas, escaped quotes, multiline cells and literals retain their actual values", () => {
  expect(table('name,note,id,value\r\n"a,b","say ""hello""\r\nline 2",001,=SUM(A1)\r\n').rows).toEqual([
    { "column-0": "a,b", "column-1": 'say "hello"\r\nline 2', "column-2": "001", "column-3": "=SUM(A1)" },
  ])
})

test("duplicate and unnamed headers preserve positional cells and wider records", () => {
  const result = table("name,name,\na,b,c,extra\nshort\n")
  expect(result.columns.map(({ id, label }) => [id, label])).toEqual([
    ["column-0", "name"],
    ["column-1", "name"],
    ["column-2", "Column 3"],
    ["column-3", "Column 4"],
  ])
  expect(result.rows).toEqual([
    { "column-0": "a", "column-1": "b", "column-2": "c", "column-3": "extra" },
    { "column-0": "short", "column-1": "", "column-2": "", "column-3": "" },
  ])
})

test("CSV signature, header-only and empty documents have explicit table output", () => {
  expect(table("\uFEFFname\n\uFEFFliteral\n").rows).toEqual([{ "column-0": "\uFEFFliteral" }])
  expect(table("name").rows).toEqual([])
  expect(table("")).toEqual({
    schemaVersion: "1",
    renderer: "table@1",
    title: "summary.csv",
    columns: [{ id: "column-0", label: "Column 1", dataType: "string" }],
    rows: [],
  })
})
