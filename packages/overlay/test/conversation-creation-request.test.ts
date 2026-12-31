import { afterEach, expect, test } from "bun:test"
import { once } from "node:events"
import { createServer } from "node:http"
import { configure } from "../src/services/api"
import { composerDraftText, setComposerDraft, workspaceComposerDraftKey } from "../src/services/composer-draft"
import { compactConversationSession, createConversationSession, createGlobalConversationSession } from "../src/services/conversation-session"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { createTauriTransport } from "../src/services/tauri-transport"
import { boardStore } from "../src/store/board"
import { DEFAULT_SETTINGS } from "../src/store/settings"
import { useDraftRecord } from "./fixtures/draft-record"

useDraftRecord()

const directory = "/isolated/project-conversation-retry"
const draftKey = workspaceComposerDraftKey("", "", directory)
const globalDraftKey = workspaceComposerDraftKey("", "", "")

afterEach(() => {
  __setHostTransportForTest(undefined)
  configure({ serverUrl: DEFAULT_SETTINGS.serverUrl, directory: "" })
})

function interruptSessionRequest(interrupted: TypeError): TransportRequest[] {
  const requests: TransportRequest[] = []
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request(request) {
      requests.push(request)
      throw interrupted
    },
    openStream() { throw new Error("This fixture only handles the session request") },
    async native() { throw new Error("This fixture only handles the session request") },
  } satisfies HostTransport)
  return requests
}

test("manual compaction waits for the server receipt and carries the caller's cancellation signal", async () => {
  configure({ serverUrl: "http://isolated-compaction.invalid", directory })
  const interrupted = new TypeError("The summary receipt was interrupted")
  const requests = interruptSessionRequest(interrupted)
  const { signal } = new AbortController()
  await expect(compactConversationSession({
    directory, sessionID: "ses_compact", model: "openai/gpt-6.1-sol", signal,
  })).rejects.toBe(interrupted)
  expect(requests[0]).toMatchObject({
    method: "POST", path: "session/ses_compact/summarize", query: { directory },
    body: { kind: "json", value: { providerID: "openai", modelID: "gpt-6.1-sol", auto: false } },
    timeoutMilliseconds: null,
  })
  expect(requests[0]?.signal).toBe(signal)
})

test("project conversation retry preserves the exact authored draft and repeats its creation identity", async () => {
  configure({ serverUrl: "http://isolated-conversation-review.invalid", directory })
  setComposerDraft(draftKey, "A user-authored draft")
  const interrupted = new TypeError("The create receipt was interrupted")
  const requests = interruptSessionRequest(interrupted)
  const { signal } = new AbortController()
  const options = { directory, experience: "chat" as const, composerDraftKey: draftKey, selectionEpoch: boardStore.selectEpoch, signal }
  await expect(createConversationSession(options)).rejects.toBe(interrupted)
  await expect(createConversationSession({ ...options, model: "  " })).rejects.toBe(interrupted)

  const [first, retry] = requests
  expect(first).toMatchObject({ path: "coding/chat/session", method: "POST", query: { directory }, timeoutMilliseconds: null })
  expect(first?.signal).toBe(signal)
  expect(first?.body).toMatchObject({ kind: "json", value: { requestID: expect.stringMatching(/^msg_/) } })
  expect(retry?.body).toEqual(first?.body)
  expect(composerDraftText(draftKey)).toBe("A user-authored draft")
})

test("global Work retry keeps its own request identity and authored input", async () => {
  configure({ serverUrl: "http://isolated-global-conversation-review.invalid", directory: "" })
  setComposerDraft(globalDraftKey, "An authored Work request")
  const interrupted = new TypeError("The global create receipt was interrupted")
  const requests = interruptSessionRequest(interrupted)
  const options = { experience: "work" as const, composerDraftKey: globalDraftKey, selectionEpoch: boardStore.selectEpoch }
  await expect(createGlobalConversationSession(options)).rejects.toBe(interrupted)
  await expect(createGlobalConversationSession(options)).rejects.toBe(interrupted)

  const [first, retry] = requests
  expect(first).toMatchObject({ path: "global/work", method: "POST", timeoutMilliseconds: null })
  expect(first?.body).toMatchObject({ kind: "json", value: { requestID: expect.stringMatching(/^msg_/) } })
  expect(retry?.body).toEqual(first?.body)
  expect(composerDraftText(globalDraftKey)).toBe("An authored Work request")
})

test("a slow global creation delivers the server's conflict receipt to the original draft", async () => {
  const server = createServer(async (request, response) => {
    request.resume()
    await new Promise(resolve => setTimeout(resolve, 16_500))
    response.writeHead(409, { "Content-Type": "application/json", "x-opencorvus-request-id": "req_creation" })
    response.end(JSON.stringify({ name: "GlobalCreationAcceptedTargetConflictError" }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Expected an HTTP listener")
    configure({ serverUrl: `http://127.0.0.1:${address.port}`, directory: "" })
    __setHostTransportForTest(createTauriTransport("browser"))
    setComposerDraft(globalDraftKey, "A slow project")
    await expect(createGlobalConversationSession({
      experience: "work", composerDraftKey: globalDraftKey, selectionEpoch: boardStore.selectEpoch,
    })).rejects.toMatchObject({
      name: "ApiError", method: "POST", path: "global/work", status: 409,
      body: { name: "GlobalCreationAcceptedTargetConflictError" }, requestID: "req_creation",
    })
    expect(composerDraftText(globalDraftKey)).toBe("A slow project")
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    })
  }
}, 30_000)
