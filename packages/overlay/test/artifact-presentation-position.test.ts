import { expect, test } from "bun:test"
import {
  artifactPresentationPosition,
  clearConversationUiState,
  conversationUiStore,
  loadConversationUiStateForSource,
  setArtifactPresentationPosition,
  type PresentationReadingPosition,
} from "../src/store/conversation-ui"

const publication = JSON.stringify(["artifact-reader", "interactive", "handover-work", "handover-deck"])
const position: PresentationReadingPosition = {
  indices: { h: 1, v: 0, f: 2 }, notesVisible: true, notesScrollTop: 482,
}

test("a retired presentation retains its complete reading position across conversation changes", () => {
  const authority = { revision: 501 }
  loadConversationUiStateForSource({ kind: "session", id: "handover-work" }, authority)
  setArtifactPresentationPosition(publication, position, authority)
  clearConversationUiState()
  loadConversationUiStateForSource({ kind: "session", id: "other-work" }, authority)
  loadConversationUiStateForSource({ kind: "session", id: "handover-work" }, authority)
  expect(artifactPresentationPosition(publication, authority)).toEqual(position)
})

test("a retired reader writes through its captured owner after the active conversation changes", () => {
  const authority = { revision: 502 }
  loadConversationUiStateForSource({ kind: "session", id: "other-work" }, authority)
  setArtifactPresentationPosition(publication, position, authority)
  clearConversationUiState()
  const updated = { indices: { h: 3, v: 0 }, notesVisible: false, notesScrollTop: 0 }
  setArtifactPresentationPosition(publication, updated, authority)
  expect(artifactPresentationPosition(publication, authority)).toEqual(updated)
})

test("publications and API authorities retain their own native positions", () => {
  const first = { revision: 503 }, second = { revision: 504 }
  const other = JSON.stringify(["artifact-reader", "interactive", "handover-work", "revised-deck"])
  const updated = { indices: { h: 2, v: 0, f: 0 }, notesVisible: true, notesScrollTop: 0 }
  setArtifactPresentationPosition(publication, position, first)
  setArtifactPresentationPosition(other, updated, first)
  setArtifactPresentationPosition(publication, updated, second)
  expect([
    artifactPresentationPosition(publication, first),
    artifactPresentationPosition(other, first),
    artifactPresentationPosition(publication, second),
  ]).toEqual([position, updated, updated])
})

test("the existing bound retains the two hundred most recently retired presentations", () => {
  const authority = { revision: 505 }
  for (let index = 0; index < 205; index++) {
    setArtifactPresentationPosition(`deck-${index}`, { ...position, indices: { h: index, v: 0 } }, authority)
  }
  setArtifactPresentationPosition("deck-5", position, authority)
  expect(Object.keys(conversationUiStore.artifactPresentationPositions)).toEqual([
    ...Array.from({ length: 199 }, (_, index) => JSON.stringify([505, `deck-${index + 6}`])),
    JSON.stringify([505, "deck-5"]),
  ])
  expect(artifactPresentationPosition("deck-5", authority)).toEqual(position)
})
