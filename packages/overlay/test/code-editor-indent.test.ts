import { describe, expect, test } from "bun:test"
import {
  codeEditorIndentString,
  cycleCodeEditorIndent,
  detectCodeEditorIndent,
} from "../src/utils/code-editor-indent"
import { activeDocumentSymbolAtLine, extractDocumentSymbols } from "../src/utils/document-symbols"

describe("code-editor-indent and active breadcrumb symbol", () => {
  test("detects 2-space, 4-space, and tab indentation cleanly", () => {
    expect(
      detectCodeEditorIndent(["export function add(a: number, b: number) {", "  const sum = a + b", "  return sum", "}"].join("\n")),
    ).toEqual({ kind: "spaces", size: 2 })

    expect(
      detectCodeEditorIndent(["def calculate(items):", "    total = 0", "    for item in items:", "        total += item", "    return total"].join("\n")),
    ).toEqual({ kind: "spaces", size: 4 })

    expect(
      detectCodeEditorIndent(["func main() {", "\tfmt.Println(\"ok\")", "\tif true {", "\t\treturn", "\t}", "}"].join("\n")),
    ).toEqual({ kind: "tabs", size: 4 })
  })

  test("cycles indentation modes and resolves exact indent unit string", () => {
    const first = { kind: "spaces", size: 2 } as const
    const second = cycleCodeEditorIndent(first)
    const third = cycleCodeEditorIndent(second)
    const fourth = cycleCodeEditorIndent(third)

    expect(second).toEqual({ kind: "spaces", size: 4 })
    expect(third).toEqual({ kind: "tabs", size: 4 })
    expect(fourth).toEqual({ kind: "spaces", size: 2 })
    expect(codeEditorIndentString(first)).toBe("  ")
    expect(codeEditorIndentString(second)).toBe("    ")
    expect(codeEditorIndentString(third)).toBe("\t")
  })

  test("resolves the active enclosing document symbol for a cursor line", () => {
    const source = [
      "// header",
      "export interface Config {",
      "  timeout: number",
      "}",
      "",
      "export function computeTotal(values: number[]) {",
      "  return values.reduce((a, b) => a + b, 0)",
      "}",
      "",
      "export const formatTotal = (n: number) => `${n}`",
    ].join("\n")

    const symbols = extractDocumentSymbols(source, "src/math.ts")
    expect(activeDocumentSymbolAtLine(symbols, 1)).toBeNull()
    expect(activeDocumentSymbolAtLine(symbols, 3)?.name).toBe("Config")
    expect(activeDocumentSymbolAtLine(symbols, 7)?.name).toBe("computeTotal")
    expect(activeDocumentSymbolAtLine(symbols, 10)?.name).toBe("formatTotal")
  })
})
