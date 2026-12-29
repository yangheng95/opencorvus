import { expect, test } from "bun:test"
import { createTable, getCoreRowModel, getFilteredRowModel, getPaginationRowModel, getSortedRowModel } from "@tanstack/solid-table"
import { INTERACTIVE_TABLE_LIMITS } from "@opencorvus-ai/util/interactive-artifact-limits"
import { DelimitedTableLimitError, projectDelimitedTable } from "../src/services/delimited-text-table"
import { cellInputValue, DelimitedEditError, editDelimitedDocument, readDelimitedDocument, type TableEdit } from "../src/utils/delimited-text-edit"
import { formatDocumentContextForChat } from "../src/services/right-dock-chat-bridge"

const owner = { file: "project/summary", loadGeneration: 1, draftRevision: 3 }
const edit = (source: string, command: TableEdit, format: "csv" | "tsv" = "csv") =>
  editDelimitedDocument(readDelimitedDocument(source, format), command, owner, owner)
const cell = (sourceRecord: number, column: number, originalValue: string, value: string): TableEdit =>
  ({ kind: "set", sourceRecord, column: "column-" + column, originalValue, value })

test("TanStack's filtered and sorted second page retains the original row index", () => {
  const rows = Array.from({ length: 120 }, (_, i) => String(i).padStart(3, "0") + (i % 2 ? ",odd" : ",even"))
  const source = "id,name\n" + rows.join("\n")
  const data = readDelimitedDocument(source, "csv")
  const projection = projectDelimitedTable("example", data, String)
  const model = createTable({
    data: projection.rows,
    columns: projection.columns.map(({ id }) => ({ id, accessorKey: id })),
    state: {
      columnFilters: [{ id: "column-1", value: "odd" }],
      sorting: [{ id: "column-0", desc: true }], pagination: { pageIndex: 1, pageSize: 50 },
    },
    onStateChange: () => {}, renderFallbackValue: "",
    getCoreRowModel: getCoreRowModel(), getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(), getPaginationRowModel: getPaginationRowModel(),
  })
  const row = model.getRowModel().rows[0]
  expect([row.index, row.getValue<string>("column-0")]).toEqual([19, "019"])
  expect(editDelimitedDocument(data, cell(row.index + 1, 1, "odd", "checked"), owner, owner))
    .toBe(source.replace("019,odd", "019,checked"))
})

test("one parse preserves logical record widths and projects positional cells", () => {
  const source = '\uFEFFid,id,\r\n0001,"a\r\nb",  x \n9007199254740993\r"unchanged",7'
  const data = readDelimitedDocument(source, "csv")
  expect(data.records.map(row => row.length)).toEqual([3, 3, 1, 2])
  expect(data.ranges.map(r => source.slice(r.from, r.end))).toEqual([
    "id,id,\r\n", '0001,"a\r\nb",  x \n', "9007199254740993\r", '"unchanged",7',
  ])
  const table = projectDelimitedTable("t", data, String)
  const [first] = table.rows.map((row, index) => ({ row, index }))
    .filter(({ row }) => String(row["column-0"]).startsWith("9"))
  expect(edit(source, cell(first.index + 1, 2, "", '=A1,"quoted"\n二'))).toBe(
    '\uFEFFid,id,\r\n0001,"a\r\nb",  x \n9007199254740993,,"=A1,""quoted""\n二"\r"unchanged",7')
  expect(edit(source, cell(2, 0, "9007199254740993", "001"))).toBe(source.replace("9007199254740993", "001"))
})

test("selection quotes the visible text and exact original record and column", () => {
  expect(formatDocumentContextForChat({
    kind: "delimited", text: "0001", sourceRecord: 112, column: 4, name: "goods.csv",
  }, "", key => key, "en-US")).toBe("goods.csv · table_edit.record 112 · table_edit.column 4\n" +
    "\x60\x60\x60text\n0001\n\x60\x60\x60")
})

test.each(["=B3", "+123", "-1", "@note"])("source stores formula-like text literally: %s", value => {
  expect(edit("h\nx\n", cell(1, 0, "x", value))).toBe("h\n" + value + "\n")
})

test("TSV tabs and quotes, in-field newlines, mixed line endings and empty fields", () => {
  expect(edit('h\th\r\n"one\r\ntwo"\t0\n', cell(1, 1, "0", 'a\t"b",c'), "tsv"))
    .toBe('h\th\r\n"one\r\ntwo"\t"a\t""b"",c"\n')
  expect(cellInputValue("one\r\ntwo\rthree", "one\n2\nthree")).toBe("one\r\n2\rthree")
  expect(cellInputValue("one\r\ntwo", "one\nnew\ntwo")).toBe("one\r\nnew\ntwo")
  expect(edit("h\nvalue", cell(1, 0, "value", ""))).toBe('h\n""')
  expect(edit("h\r\n\n", cell(1, 0, "", "tail"))).toBe("h\r\ntail\n")
})

test("append preserves existing separator in CSV and TSV, defaults empty CSV to CRLF, and writes only real fields", () => {
  expect(edit("h\nx", { kind: "append" })).toBe('h\nx\n""')
  expect(edit("h\r\nx", { kind: "append" })).toBe('h\r\nx\r\n""')
  expect(edit("a,b\n001\n", { kind: "append" })).toBe("a,b\n001\n,\n")
  expect(edit("a,b\r\n001\r\n", { kind: "append" })).toBe("a,b\r\n001\r\n,\r\n")
  expect(edit("a\tb\n001\n", { kind: "append" }, "tsv")).toBe("a\tb\n001\n\t\n")
  expect(edit("\uFEFF", { kind: "append" })).toBe('\uFEFF""\r\n""')
})

test("deleting the first or final logical row preserves exact remaining values and termination", () => {
  const remove = (sourceRecord: number, ...original: string[]): TableEdit => ({ kind: "delete", sourceRecord, original })
  expect(edit('a,b\r\n"one\n1",2\n3\r4', remove(1, "one\n1", "2"))).toBe("a,b\r\n3\r4")
  expect(edit("a\n1\r\n2", remove(2, "2"))).toBe("a\n1")
  expect(edit("a\n1\r\n2\n", remove(2, "2"))).toBe("a\n1\r\n")
  expect(edit("a\n\n2", remove(2, "2"))).toBe('a\n""')
  expect(edit("a\n\n", remove(1, ""))).toBe("a\n")
  expect(edit("a\r1\r\n\n", remove(1, "1"))).toBe('a\r""\n')
})

test.each([['"bad', 0], ['a\nx"y', 1], ['a\n"1\n2"\n"x"z', 2], ['a\n"1\n2"\n"open', 2]] as const)(
  "quote errors include their source record for %j", (text, record) => {
    expect(() => readDelimitedDocument(text, "csv")).toThrow(new DelimitedEditError("format", record))
  },
)

test("stale owner, coordinate and original value return explicit conflicts", () => {
  const doc = readDelimitedDocument("x\n1", "csv")
  for (const change of [{ file: "elsewhere" }, { draftRevision: 4 }, { loadGeneration: 2 }])
    expect(() => editDelimitedDocument(doc, cell(1, 0, "1", "2"), owner, { ...owner, ...change }))
      .toThrow(new DelimitedEditError("conflict", 1))
  for (const change of [cell(1, 1, "", "2"), cell(1, 0, "0", "2"), { kind: "delete", sourceRecord: 1, original: ["2"] }] as const)
    expect(() => editDelimitedDocument(doc, change, owner, owner)).toThrow(new DelimitedEditError("conflict", 1))
})

test("row and column ceilings also bound new records", () => {
  expect(() => edit("x\n" + "1\n".repeat(INTERACTIVE_TABLE_LIMITS.rows), { kind: "append" }))
    .toThrow(DelimitedTableLimitError)
  expect(() => readDelimitedDocument(",".repeat(INTERACTIVE_TABLE_LIMITS.columns), "csv")).toThrow(DelimitedTableLimitError)
})
