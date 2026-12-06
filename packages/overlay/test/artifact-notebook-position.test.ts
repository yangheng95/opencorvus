import { expect, test } from "bun:test"
import {
  artifactNotebookPosition,
  conversationUiStore,
  loadConversationUiStateForSource,
  setArtifactNotebookPosition,
} from "../src/store/conversation-ui"

test("notebook positions retain the latest native fractional scroll under each captured owner", () => {
  const first = { revision: 761 }
  const second = { revision: 762 }
  const id = JSON.stringify(["artifact-reader", "interactive", "session-ledger", "notebook-ledger"])
  const image = JSON.stringify(["artifact-reader", "interactive", "session-images", "notebook-images"])
  loadConversationUiStateForSource({ kind: "session", id: "ledger" }, first)
  setArtifactNotebookPosition(id, { left: 0, top: 2831.5 }, first)
  setArtifactNotebookPosition(image, { left: 12.25, top: 1670.5 }, first)
  loadConversationUiStateForSource({ kind: "session", id: "other-work" }, second)
  setArtifactNotebookPosition(id, { left: 5, top: 600 }, second)
  setArtifactNotebookPosition(id, { left: 0, top: 2204.75 }, first)
  expect([
    artifactNotebookPosition(id, first),
    artifactNotebookPosition(image, first),
    artifactNotebookPosition(id, second),
  ]).toEqual([{ left: 0, top: 2204.75 }, { left: 12.25, top: 1670.5 }, { left: 5, top: 600 }])
  setArtifactNotebookPosition(id, { left: 0, top: 0 }, first)
  expect(artifactNotebookPosition(id, first)).toEqual({ left: 0, top: 0 })
})

test("refreshing a notebook position retains the actual latest two hundred entries", () => {
  const authority = { revision: 763 }
  for (let index = 0; index < 205; index++) {
    setArtifactNotebookPosition(`notebook-${index}`, { left: index / 4, top: index * 100 }, authority)
  }
  setArtifactNotebookPosition("notebook-5", { left: 0, top: 700.5 }, authority)
  setArtifactNotebookPosition("notebook-205", { left: 1, top: 20500 }, authority)
  expect(Object.keys(conversationUiStore.artifactNotebookPositions)).toEqual([
    ...Array.from({ length: 198 }, (_, index) => JSON.stringify([authority.revision, `notebook-${index + 7}`])),
    JSON.stringify([authority.revision, "notebook-5"]),
    JSON.stringify([authority.revision, "notebook-205"]),
  ])
  expect(artifactNotebookPosition("notebook-5", authority)).toEqual({ left: 0, top: 700.5 })
})
