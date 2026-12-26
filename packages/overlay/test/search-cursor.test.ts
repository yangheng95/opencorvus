import { collectRanges } from "./fixtures/cursor"
import { expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { getSearchQuery, search, SearchQuery, setSearchQuery } from "@codemirror/search"
import { Compartment, EditorState } from "@codemirror/state"
import { unicodeSimpleCaseFold } from "@opencorvus-ai/util/unicode-search"

// Text algorithm contracts: real immutable states and public cursors, without a view or DOM.
function matches(query: SearchQuery, state: EditorState, start = 0, end = state.doc.length) {
  return collectRanges(query.getCursor(state, start, end)).map(({ from, to, precise }) => ({
    from, to, precise, text: state.sliceDoc(from, to),
  }))
}

function stateFor(doc: string) {
  return EditorState.create({ doc, extensions: search({ caseFold: unicodeSimpleCaseFold }) })
}

test.each(["ΟΣ", "οσ", "ος"])("literal %s returns the original range after dotted I and an emoji", (term) => {
  const state = stateFor("交接标识：İ-🙂-ΟΣ\n原始字段：N07\n")
  expect(matches(new SearchQuery({ search: term }), state)).toEqual([
    { from: 10, to: 12, precise: true, text: "ΟΣ" },
  ])
})

test("every official simple mapping returns original text through the installed query cursor", async () => {
  const source = await readFile(new URL("../../../specs/artifacts/2026-11-29-archive-recovery/CaseFolding-17.0.0.txt", import.meta.url), "utf8")
  let pairs = 0
  for (const line of source.split(/\r?\n/)) {
    const body = line.split("#")[0]!.trim()
    if (!body) continue
    const [code, status, target] = body.split(";").map((field) => field.trim())
    if (status !== "C" && status !== "S") continue
    const left = String.fromCodePoint(parseInt(code!, 16))
    const right = String.fromCodePoint(parseInt(target!, 16))
    for (const [term, original] of [[left, right], [right, left]] as const) {
      const state = stateFor(`İ🙂|${original}|`)
      expect(matches(new SearchQuery({ search: term! }), state, 4, 4 + original!.length)).toEqual([
        { from: 4, to: 4 + original!.length, precise: true, text: original },
      ])
    }
    pairs += 1
  }
  expect(pairs).toBe(1512)
})

test.each([
  ["ΟΣ", 0], ["οσ", 3], ["ος", 6],
] as const)("case-sensitive %s keeps the exact original case", (term, from) => {
  expect(matches(new SearchQuery({ search: term, caseSensitive: true }), stateFor("ΟΣ οσ ος"))).toEqual([
    { from, to: from + 2, precise: true, text: term },
  ])
})

test("whole-word matching uses original word boundaries with the same fold", () => {
  expect(matches(new SearchQuery({ search: "οσ", wholeWord: true }), stateFor("ΟΣ ΟΣΑ ΑΟΣ ος"))).toEqual([
    { from: 0, to: 2, precise: true, text: "ΟΣ" },
    { from: 11, to: 13, precise: true, text: "ος" },
  ])
})

test("compatibility decomposition retains complete and partial original ranges", () => {
  const state = stateFor("🙂 ﬁ café")
  expect(matches(new SearchQuery({ search: "fi" }), state)).toEqual([
    { from: 3, to: 4, precise: true, text: "ﬁ" },
  ])
  expect(matches(new SearchQuery({ search: "f" }), state)).toEqual([
    { from: 3, to: 4, precise: false, text: "ﬁ" },
    { from: 7, to: 8, precise: true, text: "f" },
  ])
  expect(matches(new SearchQuery({ search: "CAFE\u0301" }), state)).toEqual([
    { from: 5, to: 9, precise: true, text: "café" },
  ])
})

test("literal symbols and escaped line breaks use the original query contract", () => {
  const state = stateFor("[A+B].*?\nΟΣ\nN07")
  expect(matches(new SearchQuery({ search: "[A+B].*?" }), state)).toEqual([
    { from: 0, to: 8, precise: true, text: "[A+B].*?" },
  ])
  expect(matches(new SearchQuery({ search: "ος\\nN07" }), state)).toEqual([
    { from: 9, to: 15, precise: true, text: "ΟΣ\nN07" },
  ])
})

test("regular expression matching retains original capture groups and source context", () => {
  const state = stateFor("🙂 ΟΣ.\nN07")
  const result = new SearchQuery({ search: "Ο(Σ)(?=\\.\\nN07)", regexp: true, caseSensitive: true }).getCursor(state).next().value
  expect({ from: result.from, to: result.to, text: state.sliceDoc(result.from, result.to) }).toEqual({ from: 3, to: 5, text: "ΟΣ" })
  expect("match" in result ? [...result.match] : []).toEqual(["ΟΣ", "Σ"])
})

test("configuration changes reuse the original query and read the current state policy", () => {
  const policy = new Compartment()
  const query = new SearchQuery({ search: "οσ" })
  const initial = EditorState.create({ doc: "ΟΣ οσ", extensions: policy.of(search({ caseFold: unicodeSimpleCaseFold })) })
  const folded = initial.update({ effects: setSearchQuery.of(query) }).state
  expect(matches(getSearchQuery(folded), folded)).toEqual([
    { from: 0, to: 2, precise: true, text: "ΟΣ" },
    { from: 3, to: 5, precise: true, text: "οσ" },
  ])
  const current = folded.update({ effects: policy.reconfigure(search({ caseFold: (text) => text })) }).state
  expect(getSearchQuery(current)).toBe(query)
  expect(matches(getSearchQuery(current), current)).toEqual([
    { from: 3, to: 5, precise: true, text: "οσ" },
  ])
})
