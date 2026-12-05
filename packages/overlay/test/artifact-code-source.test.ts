import { expect, test } from "bun:test"
import {
  artifactCodeSource,
  clearConversationUiState,
  conversationUiStore,
  loadConversationUiStateForSource,
  setArtifactCodeSource,
} from "../src/store/conversation-ui"

const original = 'DEFAULT_RATE = "0.06"\n'
const edited = 'DEFAULT_RATE = "0.09"\n'
const publication = JSON.stringify(["artifact-reader", "interactive", "session-invoices", "code-original"])

test("canonical code source retains the complete local edit through reader and conversation retirement", () => {
  const authority = { revision: 301 }
  loadConversationUiStateForSource({ kind: "session", id: "invoice-work" }, authority)
  setArtifactCodeSource(publication, original, edited, authority)
  clearConversationUiState()
  loadConversationUiStateForSource({ kind: "session", id: "other-work" }, authority)
  expect(artifactCodeSource(publication, original, authority)).toBe(edited)
  loadConversationUiStateForSource({ kind: "session", id: "invoice-work" }, authority)
  expect(artifactCodeSource(publication, original, authority)).toBe(edited)
})

test("same-named publications and API authorities own their independent code sources", () => {
  const first = { revision: 302 }
  const second = { revision: 303 }
  const updatedPublication = JSON.stringify(["artifact-reader", "interactive", "session-invoices", "code-updated"])
  const updated = 'DEFAULT_RATE = "0.12"\n'
  setArtifactCodeSource(publication, original, edited, first)
  setArtifactCodeSource(updatedPublication, updated, 'DEFAULT_RATE = "0.15"\n', first)
  setArtifactCodeSource(publication, original, 'DEFAULT_RATE = "0.20"\n', second)
  expect([
    artifactCodeSource(publication, original, first),
    artifactCodeSource(updatedPublication, updated, first),
    artifactCodeSource(publication, original, second),
  ]).toEqual([edited, 'DEFAULT_RATE = "0.15"\n', 'DEFAULT_RATE = "0.20"\n'])
})

test("an empty local document and restoring the published source have explicit values", () => {
  const authority = { revision: 304 }
  clearConversationUiState()
  setArtifactCodeSource(publication, original, "", authority)
  expect(artifactCodeSource(publication, original, authority)).toBe("")
  setArtifactCodeSource(publication, original, original, authority)
  expect(artifactCodeSource(publication, original, authority)).toBe(original)
})

test("the global code source owner retains the most recent two hundred edited readers", () => {
  const authority = { revision: 305 }
  for (let index = 0; index < 205; index++) {
    setArtifactCodeSource(`code-${index}`, original, `edited source ${index}\n`, authority)
  }
  expect(Object.keys(conversationUiStore.artifactCodeReaders)).toEqual(
    Array.from({ length: 200 }, (_, index) => JSON.stringify([305, `code-${index + 5}`])),
  )
  expect(artifactCodeSource("code-204", original, authority)).toBe("edited source 204\n")
})
