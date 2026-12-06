import { expect, test } from "bun:test"
import { EditorSelection } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import {
  artifactDiffPosition, setArtifactDiffPosition, conversationUiStore,
  clearConversationUiState, loadConversationUiStateForSource, type DiffReadingPosition,
} from "../src/store/conversation-ui"

const reader = (work: string, artifact: string) => JSON.stringify(["artifact-reader", "interactive", work, artifact])
const position = (at: number, lineWrapping = false): DiffReadingPosition => ({
  original: {
    selection: EditorSelection.create([EditorSelection.range(at + 8, at), EditorSelection.cursor(at + 12)], 1),
    scroll: EditorView.scrollIntoView(at, { x: "start", xMargin: 213.5 }),
  },
  modified: {
    selection: EditorSelection.single(at + 20, at + 27),
    scroll: EditorView.scrollIntoView(at + 10, { x: "start", xMargin: 411.5 }),
  },
  lineWrapping,
  scroll: { top: 2337.5 + at, left: 0 },
  expanded: { original: [0, 431], modified: [0, 437] },
})

test("a canonical Diff returns both native sides, shared wrapping and root position across Work changes", () => {
  const authority = { revision: 12001 }, id = reader("work-a", "published-diff"), saved = position(12)
  loadConversationUiStateForSource({ kind: "session", id: "work-a" }, authority)
  setArtifactDiffPosition(id, saved, authority)
  clearConversationUiState()
  loadConversationUiStateForSource({ kind: "session", id: "work-b" }, authority)
  const current = artifactDiffPosition(id, authority)!
  expect(current.original.selection.toJSON()).toEqual(saved.original.selection.toJSON())
  expect(current.modified.selection.toJSON()).toEqual(saved.modified.selection.toJSON())
  expect([current.original.scroll, current.modified.scroll]).toEqual([saved.original.scroll, saved.modified.scroll])
  expect({ scroll: current.scroll, wrapping: current.lineWrapping, expanded: current.expanded }).toEqual({
    scroll: { top: 2349.5, left: 0 }, wrapping: false, expanded: { original: [0, 431], modified: [0, 437] },
  })
})

test("a retiring captured Diff owner stores its latest values after the active source changes", () => {
  const authority = { revision: 12002 }, id = reader("work-a", "published-diff")
  setArtifactDiffPosition(id, position(2), authority)
  loadConversationUiStateForSource({ kind: "session", id: "work-b" }, { revision: 12003 })
  const latest = position(30, true)
  setArtifactDiffPosition(id, latest, authority)
  expect(artifactDiffPosition(id, authority)).toEqual(latest)
  expect(conversationUiStore.artifactDiffPositions[JSON.stringify([12002, id])]).toEqual(latest)
})

test("different actual artifacts, Work identities and API authorities retain complete independent positions", () => {
  const first = { revision: 12004 }, other = { revision: 12005 }
  const a = reader("work-a", "diff-a"), b = reader("work-a", "diff-b"), c = reader("work-b", "diff-a")
  const values = [position(1), position(2, true), position(3), position(4, true)]
  setArtifactDiffPosition(a, values[0]!, first)
  setArtifactDiffPosition(b, values[1]!, first)
  setArtifactDiffPosition(c, values[2]!, first)
  setArtifactDiffPosition(a, values[3]!, other)
  expect([artifactDiffPosition(a, first), artifactDiffPosition(b, first), artifactDiffPosition(c, first), artifactDiffPosition(a, other)]).toEqual(values)
})

test("the existing two hundred entry bound keeps a refreshed native Diff record and the latest complete readers", () => {
  const authority = { revision: 12006 }
  for (let n = 0; n < 205; n++) setArtifactDiffPosition(`diff-${n}`, position(n), authority)
  const latest = position(8, true)
  setArtifactDiffPosition("diff-5", latest, authority)
  expect(Object.keys(conversationUiStore.artifactDiffPositions)).toEqual([
    ...Array.from({ length: 199 }, (_, n) => JSON.stringify([12006, `diff-${n + 6}`])), JSON.stringify([12006, "diff-5"]),
  ])
  expect(artifactDiffPosition("diff-5", authority)).toEqual(latest)
})
