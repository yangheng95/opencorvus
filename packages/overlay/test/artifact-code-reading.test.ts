import { expect, test } from "bun:test"
import { EditorSelection } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { CodeEditorReadingPosition } from "../src/services/code-editor-reading"
import {
  artifactCodeSource, artifactCodeReadingPosition, setArtifactCodeSource, setArtifactCodeReadingPosition,
  clearConversationUiState, loadConversationUiStateForSource, conversationUiStore,
} from "../src/store/conversation-ui"

const id = JSON.stringify(["artifact-reader", "interactive", "review-work", "review-code"])
const original = "original document\n", edited = "a complete locally reviewed document\n"
const position = (at: number, lineWrapping = false): CodeEditorReadingPosition => ({
  selection: EditorSelection.create([EditorSelection.range(at + 5, at), EditorSelection.cursor(at + 8)], 1),
  scroll: EditorView.scrollIntoView(at + 12, { y: "start", x: "start", xMargin: 239.5, yMargin: 17 }),
  lineWrapping,
})

test("the same code reader retains its draft, native selection, scroll effect and wrapping across source changes", () => {
  const authority = { revision: 1001 }, saved = position(4)
  loadConversationUiStateForSource({ kind: "session", id: "review-work" }, authority)
  setArtifactCodeSource(id, original, edited, authority)
  setArtifactCodeReadingPosition(id, saved, authority)
  clearConversationUiState()
  loadConversationUiStateForSource({ kind: "session", id: "another-work" }, authority)
  const retained = artifactCodeReadingPosition(id, authority)!
  expect(artifactCodeSource(id, original, authority)).toBe(edited)
  expect(retained.selection.toJSON()).toEqual(saved.selection.toJSON())
  expect(retained.scroll).toBe(saved.scroll)
  expect(retained.lineWrapping).toBe(false)
})

test("a retired captured owner records its latest location alongside its latest document", () => {
  const authority = { revision: 1002 }, first = position(2), latest = position(6, true)
  setArtifactCodeSource(id, original, edited, authority)
  setArtifactCodeReadingPosition(id, first, authority)
  loadConversationUiStateForSource({ kind: "session", id: "another-work" }, authority)
  const updated = edited + "reviewed again\n"
  setArtifactCodeSource(id, original, updated, authority)
  setArtifactCodeReadingPosition(id, latest, authority)
  expect(conversationUiStore.artifactCodeReaders[JSON.stringify([1002, id])]).toEqual({ source: updated, position: latest })
  expect(artifactCodeSource(id, original, authority)).toBe(updated)
})

test("readonly, editable and other-authority readers retain their own complete current values", () => {
  const first = { revision: 1003 }, second = { revision: 1004 }, other = id + "-overview"
  const primary = position(1), overview = position(0, true), remote = position(7)
  setArtifactCodeSource(id, original, edited, first)
  setArtifactCodeReadingPosition(id, primary, first)
  setArtifactCodeReadingPosition(other, overview, first)
  setArtifactCodeReadingPosition(id, remote, second)
  expect([artifactCodeReadingPosition(id, first), artifactCodeReadingPosition(other, first), artifactCodeReadingPosition(id, second)]).toEqual([primary, overview, remote])
  expect([artifactCodeSource(id, original, first), artifactCodeSource(other, original, first), artifactCodeSource(id, original, second)]).toEqual([edited, original, original])
})

test("one existing two-hundred-reader bound expires code drafts and positions together", () => {
  const authority = { revision: 1005 }
  for (let index = 0; index < 205; index++) {
    setArtifactCodeSource(`review-${index}`, original, `document-${index}\n`, authority)
    setArtifactCodeReadingPosition(`review-${index}`, position(index), authority)
  }
  const latest = position(8, true)
  setArtifactCodeReadingPosition("review-5", latest, authority)
  expect(Object.keys(conversationUiStore.artifactCodeReaders)).toEqual([
    ...Array.from({ length: 199 }, (_, index) => JSON.stringify([1005, `review-${index + 6}`])), JSON.stringify([1005, "review-5"]),
  ])
  expect(conversationUiStore.artifactCodeReaders[JSON.stringify([1005, "review-5"])]).toEqual({ source: "document-5\n", position: latest })
})
