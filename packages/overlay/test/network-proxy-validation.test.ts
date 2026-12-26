import { afterEach, expect, test } from "bun:test"
import { ApiAuthorityChangedError, captureApiAuthority, configure as configureApi } from "../src/services/api"
import { isValidNetworkProxyUrl, testNetworkProxy, validateNetworkProxyInput } from "../src/services/config"
import { HOST_CAPABILITIES, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { setAppStore } from "../src/store/app"

afterEach(() => {
  __setHostTransportForTest(undefined)
  setAppStore("connected", false)
  configureApi({ serverUrl: "http://127.0.0.1:7878", directory: "" })
})

test("isValidNetworkProxyUrl accepts credential-free http(s) URLs and rejects invalid shapes", () => {
  expect(isValidNetworkProxyUrl("http://127.0.0.1:7890")).toBe(true)
  expect(isValidNetworkProxyUrl("https://proxy.example.com:8443")).toBe(true)
  expect(isValidNetworkProxyUrl("  http://localhost:8080/  ")).toBe(true)

  expect(isValidNetworkProxyUrl("")).toBe(false)
  expect(isValidNetworkProxyUrl("http:127.0.0.1:7890")).toBe(false)
  expect(isValidNetworkProxyUrl("socks5://127.0.0.1:1080")).toBe(false)
  expect(isValidNetworkProxyUrl("javascript:alert(1)")).toBe(false)
  expect(isValidNetworkProxyUrl("http://user:pass@127.0.0.1:7890")).toBe(false)
  expect(isValidNetworkProxyUrl("https://user@proxy.example.com:8443")).toBe(false)
})

test("validateNetworkProxyInput maps URL and credential issues to their owning field", () => {
  const empty = {
    url: "",
    username: "",
    password: "",
    llmProvider: false,
    webResearch: false,
  }

  expect(validateNetworkProxyInput(empty)).toBeNull()
  expect(validateNetworkProxyInput(empty, { requireUrl: true })).toEqual({
    field: "url",
    key: "network.proxy.test_url_required",
  })
  expect(validateNetworkProxyInput({ ...empty, llmProvider: true })).toEqual({
    field: "url",
    key: "network.proxy.url_required",
  })
  expect(validateNetworkProxyInput({ ...empty, url: "http:127.0.0.1:7890", llmProvider: true })).toEqual({
    field: "url",
    key: "network.proxy.url_invalid",
  })
  expect(validateNetworkProxyInput({ ...empty, url: "http://user:pass@127.0.0.1:7890" })).toEqual({
    field: "url",
    key: "network.proxy.url_invalid",
  })
  expect(
    validateNetworkProxyInput({
      ...empty,
      url: "http://127.0.0.1:7890",
      username: "   ",
      password: "secret",
    }),
  ).toEqual({
    field: "username",
    key: "network.proxy.username_required",
  })
  expect(
    validateNetworkProxyInput({
      ...empty,
      url: "http://127.0.0.1:7890",
      username: "alice",
      password: "secret",
      llmProvider: true,
    }),
  ).toBeNull()
})

test("testNetworkProxy forwards explicit authority and AbortSignal and rejects when authority retires", async () => {
  const requests: TransportRequest[] = []
  const responseBody = {
    ok: true,
    status: "connected" as const,
    statusCode: 200,
    targetUrl: "https://example.com",
    durationMs: 42,
    message: "Connected",
  }
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      requests.push(request)
      return { status: 200, ok: true, headers: {}, body: responseBody as T }
    },
    openStream() {
      throw new Error("unexpected stream")
    },
    async native() {
      throw new Error("unexpected native")
    },
  })
  setAppStore("connected", true)
  const directory = "D:/projects/proxy-test"
  configureApi({ serverUrl: "http://127.0.0.1:7878", directory })
  const authority = captureApiAuthority()
  const controller = new AbortController()
  const draft = { url: "http://127.0.0.1:7890", llmProvider: true, webResearch: false }

  const result = await testNetworkProxy(draft, authority, controller.signal)
  expect(result).toEqual(responseBody)
  expect(requests[0]).toMatchObject({
    path: "config/proxy/test",
    method: "POST",
    query: { directory },
    authority,
    signal: controller.signal,
    body: { kind: "json", value: { proxy: draft } },
  })

  configureApi({ serverUrl: "http://retired-proxy-test.invalid" })
  const retired = await testNetworkProxy(draft, authority, controller.signal).catch((error: unknown) => error)
  expect(retired).toBeInstanceOf(ApiAuthorityChangedError)
  expect((retired as ApiAuthorityChangedError).expectedRevision).toBe(authority.revision)
})
