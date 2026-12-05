import { expect, test } from "bun:test"
import {
  artifactDiagramPosition,
  clearConversationUiState,
  conversationUiStore,
  loadConversationUiStateForSource,
  setArtifactDiagramPosition,
  type DiagramReadingPosition,
} from "../src/store/conversation-ui"

const publication = JSON.stringify(["artifact-reader", "interactive", "handover-work", "handover-diagram"])
const position: DiagramReadingPosition = { naturalSize: true, left: 127.5, top: 1482 }

test("a retired diagram retains its complete mode and native scroll across source changes", () => {
  const authority = { revision: 901 }
  loadConversationUiStateForSource({ kind: "session", id: "handover-work" }, authority)
  setArtifactDiagramPosition(publication, position, authority)
  clearConversationUiState()
  loadConversationUiStateForSource({ kind: "session", id: "other-work" }, authority)
  loadConversationUiStateForSource({ kind: "session", id: "handover-work" }, authority)
  expect(artifactDiagramPosition(publication, authority)).toEqual(position)
})

test("the captured diagram owner accepts its latest retired fit view after active source changes", () => {
  const authority = { revision: 902 }
  setArtifactDiagramPosition(publication, position, authority)
  loadConversationUiStateForSource({ kind: "session", id: "other-work" }, authority)
  const fit = { naturalSize: false, left: 0, top: 0 }
  setArtifactDiagramPosition(publication, fit, authority)
  expect(artifactDiagramPosition(publication, authority)).toEqual(fit)
})

test("each actual diagram and API authority retains its own complete position", () => {
  const first = { revision: 903 }, second = { revision: 904 }
  const other = JSON.stringify(["artifact-reader", "interactive", "handover-work", "overview-diagram"])
  const overview = { naturalSize: false, left: 0, top: 0 }
  const revised = { naturalSize: true, left: 64, top: 72 }
  setArtifactDiagramPosition(publication, position, first)
  setArtifactDiagramPosition(other, overview, first)
  setArtifactDiagramPosition(publication, revised, second)
  expect([
    artifactDiagramPosition(publication, first),
    artifactDiagramPosition(other, first),
    artifactDiagramPosition(publication, second),
  ]).toEqual([position, overview, revised])
})

test("the shared bound keeps the two hundred most recently retired diagrams in actual order", () => {
  const authority = { revision: 905 }
  for (let index = 0; index < 205; index++) {
    setArtifactDiagramPosition(`diagram-${index}`, { naturalSize: true, left: index, top: index * 100 }, authority)
  }
  setArtifactDiagramPosition("diagram-5", position, authority)
  expect(Object.keys(conversationUiStore.artifactDiagramPositions)).toEqual([
    ...Array.from({ length: 199 }, (_, index) => JSON.stringify([905, `diagram-${index + 6}`])),
    JSON.stringify([905, "diagram-5"]),
  ])
  expect(artifactDiagramPosition("diagram-5", authority)).toEqual(position)
})
