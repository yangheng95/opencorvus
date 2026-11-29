import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { readFile } from "node:fs/promises"
import { unicodeCaseInsensitiveGlob, unicodeCaseInsensitiveIncludes, unicodeFuzzySearchKey, unicodeSimpleCaseFold } from "../src/unicode-search"

test("every official simple case mapping selects the same literal substring in SQLite and the shared matcher", async () => {
  const source = await readFile(new URL("../../../specs/artifacts/2026-11-29-archive-recovery/CaseFolding-17.0.0.txt", import.meta.url), "utf8")
  const database = new Database(":memory:")
  const query = database.query<{ matched: number }, [string, string]>("SELECT ? GLOB ? AS matched")
  let pairs = 0
  try {
    for (const line of source.split(/\r?\n/)) {
      const body = line.split("#")[0]!.trim()
      if (!body) continue
      const [code, status, target] = body.split(";").map((field) => field.trim())
      if (status !== "C" && status !== "S") continue
      const left = String.fromCodePoint(parseInt(code!, 16))
      const right = String.fromCodePoint(parseInt(target!, 16))
      expect(unicodeSimpleCaseFold(left)).toBe(right)
      expect(unicodeSimpleCaseFold(right)).toBe(right)
      expect(unicodeSimpleCaseFold(left).length).toBe(left.length)
      for (const [term, point] of [[left, right], [right, left]]) {
        const text = `prefix${point}suffix`
        expect(unicodeCaseInsensitiveIncludes(text, term!)).toBe(true)
        expect(query.get(text, unicodeCaseInsensitiveGlob(term!))).toEqual({ matched: 1 })
      }
      pairs += 1
    }
    expect(pairs).toBe(1512)
  } finally {
    query.finalize()
    database.close()
  }
})

test.each([
  ["批次标识：İ-🙂-ΟΣ", "批次标识：İ-🙂-οσ", "批次标识：İ-🙂-ΟΣ"],
  ["前İ-🙂-ΟΣ后", "ος", "ΟΣ"],
  ["原İ🙂𐐀件", "𐐨", "𐐀"],
  ["原İ🙂ẞ件", "ß", "ẞ"],
])("simple folding returns the original substring at the matched UTF-16 position in %s", (text, term, original) => {
  const folded = unicodeSimpleCaseFold(text)
  const needle = unicodeSimpleCaseFold(term)
  const index = folded.indexOf(needle)
  expect(index).toBe(text.indexOf(original))
  expect(text.slice(index, index + needle.length)).toBe(original)
  expect(folded.length).toBe(text.length)
})

test.each([
  ["UserInterfaceController.ts", "UserInterfaceController.ts"],
  ["éÉ-ΟΣ-ος-οσ", "éé-οσ-οσ-οσ"],
  ["KK Sſ ẞß", "Kk Ss ßß"],
  ["İ🙂𐐀-КЛИЕНТ", "İ🙂𐐨-клиент"],
])("fuzzy keys preserve scoring boundaries and project case-equivalent non-ASCII code points in %s", (text, expected) => {
  expect(unicodeFuzzySearchKey(text)).toBe(expected)
  expect(unicodeFuzzySearchKey(text).length).toBe(text.length)
})

test.each([
  ["équipe", "北仓Équipe退款核对"],
  ["οσ", "ΟΣ"],
  ["ος", "ΟΣ"],
  ["клиент", "КЛИЕНТ"],
  ["𐐨", "𐐀"],
  ["Ꭰ", "ꭰ"],
  ["中文🙂", "原中文🙂件"],
  ["ẞ", "原ß件"],
  ["S", "原ſ件"],
])("%s selects the expected original text", (term, text) => {
  const database = new Database(":memory:")
  try {
    expect(unicodeCaseInsensitiveIncludes(text, term)).toBe(true)
    expect(database.query("SELECT ? AS original WHERE ? GLOB ?").get(text, text, unicodeCaseInsensitiveGlob(term))).toEqual({ original: text })
  } finally {
    database.close()
  }
})

test("query punctuation stays literal in a native bound pattern and the shared matcher", () => {
  const originals = ["pré *?[]-^_%\\ fin", "prÉ Ab-^_100\\ fin", "prÉ *?[]-^_x\\ fin"]
  const term = "*?[]-^_%\\"
  const database = new Database(":memory:")
  try {
    database.run("CREATE TABLE sample (id INTEGER PRIMARY KEY, original TEXT)")
    const insert = database.query("INSERT INTO sample (id, original) VALUES (?, ?)")
    originals.forEach((text, id) => insert.run(id, text))
    insert.finalize()
    expect(database.query("SELECT id, original FROM sample WHERE original GLOB ? ORDER BY id").all(unicodeCaseInsensitiveGlob(term))).toEqual([{ id: 0, original: originals[0] }])
    expect(originals.filter((text) => unicodeCaseInsensitiveIncludes(text, term))).toEqual([originals[0]!])
  } finally {
    database.close()
  }
})
