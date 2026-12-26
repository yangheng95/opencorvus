import { HOST_CAPABILITIES } from "../src/services/host-transport"
import { afterEach, describe, expect, test } from "bun:test"
import { ApiError, captureApiAuthority, configure, renewApiAuthority } from "../src/services/api"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest, TransportResponse } from "../src/services/host-transport"
import {
  addMcpServer,
  buildMcpAddRequest,
  connectMcp,
  deleteAllMcp,
  disconnectMcp,
  InvalidMcpAddReceiptError,
  InvalidMcpConnectionReceiptError,
  InvalidMcpRemovalReceiptError,
  isMcpConnectionConfigurationChanged,
  isValidRemoteMcpUrl,
  McpArgumentQuoteError,
  parseMcpArguments,
  removeMcpAuth,
  startMcpAuthorization,
} from "../src/services/mcp"
import { appStore, setAppStore } from "../src/store/app"
import { setSettingsStore } from "../src/store/settings"
import {
  currentExternalMcpDiscoveryReport,
  externalMcpScanError,
  isExternalMcpScanning,
  scanExternalMcp,
} from "../src/services/external-mcp-discovery"
import { loadMcpStatus, loadProjectMcpStatus } from "../src/services/extensions"

const PROJECT_DIR = "C:/Users/example/project"

function fakeTransport(capture: (req: TransportRequest) => void, body: unknown = {}): HostTransport {
  return {
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(req: TransportRequest): Promise<TransportResponse<T>> {
      capture(req)
      return { status: 200, ok: true, headers: {}, body: body as T }
    },
    openStream() {
      throw new Error("openStream not used")
    },
    async native() {
      throw new Error("native not used")
    },
  }
}

describe("MCP overlay service", () => {
  afterEach(() => {
    __setHostTransportForTest(undefined)
    configure({ directory: "" })
    setSettingsStore("directory", "")
    setAppStore({ connected: false, mcp: { project: null, effective: null } })
  })

  test("publishes each MCP status map with its actual read scope", async () => {
    const requests: TransportRequest[] = []
    __setHostTransportForTest({
      ...fakeTransport((request) => requests.push(request)),
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        requests.push(request)
        const body = request.path === "mcp/project"
          ? { files: { status: "connected" } }
          : { files: { status: "disabled" }, browser: { status: "disconnected" } }
        return { status: 200, ok: true, headers: {}, body: body as T }
      },
    })
    const authority = captureApiAuthority()
    const project = await loadProjectMcpStatus({ directory: PROJECT_DIR, authority })
    expect(appStore.mcp.project?.servers).toEqual(project)

    const effective = await loadMcpStatus({ directory: PROJECT_DIR, authority })
    expect(appStore.mcp).toEqual({
      project: { scope: { kind: "project", directory: PROJECT_DIR, authority }, servers: project },
      effective: { scope: { kind: "effective", directory: PROJECT_DIR, authority }, servers: effective },
    })
    expect(requests.map((request) => [request.path, request.query?.directory, request.authority])).toEqual([
      ["mcp/project", PROJECT_DIR, authority],
      ["mcp", PROJECT_DIR, authority],
    ])
  })

  test("concurrent import refreshes keep runtime and project facts when the project response arrives last", async () => {
    const project = Promise.withResolvers<void>()
    const owner = { directory: PROJECT_DIR, authority: captureApiAuthority() }
    __setHostTransportForTest({
      ...fakeTransport(() => {}),
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        if (request.path === "mcp/project") await project.promise
        const body = request.path === "mcp/project" ? { docs: { status: "disabled" } } : { docs: { status: "connected" } }
        return { status: 200, ok: true, headers: {}, body: body as T }
      },
    })
    const pending = loadProjectMcpStatus(owner)
    await loadMcpStatus(owner)
    project.resolve()
    await pending
    expect([appStore.mcp.project?.servers.docs.status, appStore.mcp.effective?.servers.docs.status])
      .toEqual(["disabled", "connected"])
  })

  test("publishes project statuses with their actual diagnostics", async () => {
    const body = {
      active: { status: "connected" },
      paused: { status: "disabled", reason: "manual_disconnect" },
      configuredOff: { status: "disabled" },
      idle: { status: "disconnected" },
      starting: { status: "connecting" },
      signIn: { status: "needs_auth" },
      broken: { status: "failed", error: "the protocol process exited" },
      setup: { status: "needs_client_registration", error: "registration is required" },
    } as const
    __setHostTransportForTest(fakeTransport(() => {}, body))
    const authority = captureApiAuthority()

    expect(await loadProjectMcpStatus({ directory: PROJECT_DIR, authority })).toEqual(body)
    expect(appStore.mcp.project).toEqual({ scope: { kind: "project", directory: PROJECT_DIR, authority }, servers: body })
  })

  test.each([
    ["bad result", { status: "failed" }],
    ["browser", { status: "disabled", scope: "execution" }],
  ] as const)("reports the exact project entry with an invalid status receipt (%s)", async (name, invalidStatus) => {
    __setHostTransportForTest(fakeTransport(() => {}, { [name]: invalidStatus }))
    const authority = captureApiAuthority()

    await expect(loadProjectMcpStatus({ directory: PROJECT_DIR, authority })).rejects.toThrow(
      `mcp/project returned an invalid status for ${JSON.stringify(name)}`,
    )
  })

  test.each([
    ["connected", { status: "connected" }],
    ["failed", { status: "failed", error: "The connection could not be established." }],
    ["needs_auth", { status: "needs_auth" }],
  ] as const)("acknowledges a saved remote MCP server with status %s", async (_status, entry) => {
    const requests: TransportRequest[] = []
    __setHostTransportForTest(fakeTransport((req) => requests.push(req), { " docs ": entry }))
    const authority = captureApiAuthority()

    const request = buildMcpAddRequest({
      name: " docs ",
      type: "remote",
      transport: "streamable-http",
      url: "https://mcp.example.com/api",
    })
    await addMcpServer(request, { directory: PROJECT_DIR, authority })

    expect(requests).toEqual([
      {
        authority,
        method: "POST",
        path: "mcp",
        query: { directory: PROJECT_DIR },
        headers: { "Content-Type": "application/json" },
        body: {
          kind: "json",
          value: {
            name: " docs ",
            config: {
              type: "remote",
              transport: "streamable-http",
              url: "https://mcp.example.com/api",
            },
          },
        },
        responseKind: "json",
        signal: undefined,
        timeoutMilliseconds: undefined,
      },
    ])
  })

  test.each([
    ["an unrelated target", { other: { status: "connected" } }, "missing_target"],
    ["the target's incomplete failed status", { docs: { status: "failed" } }, "invalid_status"],
  ] as const)("a complete add reply with %s reports the exact receipt error", async (_label, body, reason) => {
    __setHostTransportForTest(fakeTransport(() => {}, body))
    const authority = captureApiAuthority()
    const request = buildMcpAddRequest({ name: "docs", type: "local", command: "node" })
    const error = await addMcpServer(request, { directory: PROJECT_DIR, authority }).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(InvalidMcpAddReceiptError)
    expect(error).toMatchObject({ serverName: "docs", reason })
  })

  test("reports a retired connection before dispatching a project MCP add", async () => {
    __setHostTransportForTest(fakeTransport(() => {}))
    const authority = captureApiAuthority()
    renewApiAuthority()

    const request = buildMcpAddRequest({ name: "files", type: "local", command: "node" })
    await expect(addMcpServer(request, { directory: PROJECT_DIR, authority })).rejects.toMatchObject({
      name: "ApiAuthorityChangedError",
      outcome: { phase: "before_dispatch" },
      expectedRevision: authority.revision,
      currentRevision: captureApiAuthority().revision,
    })
  })

  test.each(["'", '"'] as const)("reports the unclosed %s quote in a command argument", (quote) => {
    let failure: unknown
    try {
      buildMcpAddRequest({ name: "files", type: "local", command: "node", args: quote + "unclosed" })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(McpArgumentQuoteError)
    expect(failure).toMatchObject({ quote, message: "MCP arguments contain an unterminated quote" })
  })

  test("builds the user-owned query credential request", () => {
    const request = buildMcpAddRequest({
      name: "zapier",
      type: "remote",
      transport: "streamable-http",
      url: "https://mcp.zapier.com/api/v1/connect",
      credentialType: "query",
      credentialName: "token",
      credentialSecret: "software-secret",
    })

    expect(request).toEqual({
      name: "zapier",
      config: {
        type: "remote",
        transport: "streamable-http",
        url: "https://mcp.zapier.com/api/v1/connect",
        oauth: false,
        credential: { type: "query", name: "token" },
      },
      credentialSecret: "software-secret",
    })
  })

  test("builds bearer and custom-header credential descriptors", () => {
    expect(
      buildMcpAddRequest({
        name: "bearer",
        type: "remote",
        transport: "streamable-http",
        url: "https://mcp.example.com/api",
        credentialType: "bearer",
        credentialSecret: "bearer-secret",
      }),
    ).toEqual({
      name: "bearer",
      config: {
        type: "remote",
        transport: "streamable-http",
        url: "https://mcp.example.com/api",
        oauth: false,
        credential: { type: "bearer" },
      },
      credentialSecret: "bearer-secret",
    })
    expect(
      buildMcpAddRequest({
        name: "header",
        type: "remote",
        transport: "sse",
        url: "https://mcp.example.com/events",
        credentialType: "header",
        credentialName: "X-API-Key",
        credentialSecret: "header-secret",
      }),
    ).toEqual({
      name: "header",
      config: {
        type: "remote",
        transport: "sse",
        url: "https://mcp.example.com/events",
        oauth: false,
        credential: { type: "header", name: "X-API-Key" },
      },
      credentialSecret: "header-secret",
    })
  })

  test("builds local MCP config with quoted command arguments", () => {
    expect(
      buildMcpAddRequest({
        name: "filesystem",
        type: "local",
        command: "npx",
        args: '-y @modelcontextprotocol/server-filesystem "C:\\repo with spaces"',
      }),
    ).toEqual({
      name: "filesystem",
      config: {
        type: "local",
        command: ["npx", "-y", "@modelcontextprotocol/server-filesystem", "C:\\repo with spaces"],
      },
    })
    expect(parseMcpArguments('one "two words" three')).toEqual(["one", "two words", "three"])
  })

  test("preserves explicit empty arguments and adjoining quoted fragments", () => {
    expect(parseMcpArguments(`"" middle '' ""`)).toEqual(["", "middle", "", ""])
    expect(parseMcpArguments(`pre""fix ""suffix "  " C:\\work\\path`))
      .toEqual(["prefix", "suffix", "  ", "C:\\work\\path"])
    expect(buildMcpAddRequest({
      name: "filesystem",
      type: "local",
      command: "node",
      args: '"server path.js" ""',
    })).toEqual({
      name: "filesystem",
      config: { type: "local", command: ["node", "server path.js", ""] },
    })
  })

  test("uses canonical project-scoped connection, auth, and removal routes", async () => {
    const requests: TransportRequest[] = []
    __setHostTransportForTest({
      ...fakeTransport(() => {}),
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        requests.push(request)
        const body = request.path === "mcp" ? { mcp: {} } : true
        return { status: 200, ok: true, headers: {}, body: body as T }
      },
    })

    const authority = captureApiAuthority()

    expect(await connectMcp("", { directory: PROJECT_DIR, authority })).toBe("connected")
    await disconnectMcp("..", { directory: PROJECT_DIR, authority })
    await removeMcpAuth("segment/name", { directory: PROJECT_DIR, authority })
    await deleteAllMcp({ directory: PROJECT_DIR, authority, names: ["docs", " filesystem ", ""] })

    expect(requests.map((request) => [request.method, request.path, request.query?.directory, request.body])).toEqual([
      ["POST", "mcp/connect", PROJECT_DIR, { kind: "json", value: { name: "" } }],
      ["POST", "mcp/disconnect", PROJECT_DIR, { kind: "json", value: { name: ".." } }],
      ["DELETE", "mcp/auth", PROJECT_DIR, { kind: "json", value: { name: "segment/name" } }],
      ["DELETE", "mcp", PROJECT_DIR, { kind: "json", value: { names: ["docs", " filesystem ", ""] } }],
    ])
    expect(requests.map((request) => request.authority)).toEqual([authority, authority, authority, authority])
  })

  test.each([
    { username: "project-review" },
    { mcp: { filesystem: { enabled: false }, other: { type: "local", command: ["node", "probe.js"] } } },
  ])("acknowledges a project configuration with the selected names removed: %j", async (config) => {
    const requests: TransportRequest[] = []
    __setHostTransportForTest(fakeTransport((request) => requests.push(request), config))
    const authority = captureApiAuthority()

    const names = [" filesystem ", ""]
    await deleteAllMcp({ directory: PROJECT_DIR, authority, names })
    expect(requests.map(({ method, path, query, body, authority }) => ({
      method, path, directory: query?.directory, body, authority,
    }))).toEqual([{
      method: "DELETE", path: "mcp", directory: PROJECT_DIR, authority,
      body: { kind: "json", value: { names } },
    }])
  })

  test.each([
    { response: true, reason: "invalid_config", remainingNames: [] },
    { response: { mcp: [] }, reason: "invalid_mcp", remainingNames: [] },
    { response: { mcp: null }, reason: "invalid_mcp", remainingNames: [] },
    {
      response: { mcp: { " filesystem ": { enabled: false }, "": { enabled: false }, other: { enabled: false } } },
      reason: "targets_still_configured",
      remainingNames: [" filesystem ", ""],
    },
  ])("reports the precise removal receipt error $reason", async ({ response, reason, remainingNames }) => {
    __setHostTransportForTest(fakeTransport(() => {}, response))
    const authority = captureApiAuthority()
    const result = await deleteAllMcp({
      directory: PROJECT_DIR,
      authority,
      names: ["docs", " filesystem ", ""],
    }).catch((cause: unknown) => cause)

    expect(result).toBeInstanceOf(InvalidMcpRemovalReceiptError)
    expect(result).toMatchObject({ reason, remainingNames })
  })

  test("a complete connection error retains its HTTP status and request identity", async () => {
    const body = { name: "UnknownError", data: { message: "The server did not connect." } }
    const requestID = "connect-diagnostic-receipt"
    __setHostTransportForTest({
      ...fakeTransport(() => {}),
      async request<T>(): Promise<TransportResponse<T>> {
        return { status: 500, ok: false, headers: { "x-opencorvus-request-id": requestID }, body: body as T }
      },
    })
    const authority = captureApiAuthority()
    const error = await connectMcp("docs", { directory: PROJECT_DIR, authority }).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 500, requestID, body, method: "POST" })
  })

  test("returns the exact connection's authorization requirement", async () => {
    const name = " docs "
    const body = { name: "MCPAuthorizationRequiredError", data: { mcpName: name, message: "Authorization required" } }
    __setHostTransportForTest({
      ...fakeTransport(() => {}),
      async request<T>(): Promise<TransportResponse<T>> {
        return { status: 409, ok: false, headers: {}, body: body as T }
      },
    })

    expect(await connectMcp(name, { directory: PROJECT_DIR, authority: captureApiAuthority() })).toBe("needs_auth")
  })

  test("identifies the exact connection configuration conflict", async () => {
    const name = " docs "
    const body = { name: "MCPConnectionConfigurationChangedError", data: { mcpName: name, message: "Configuration changed" } }
    __setHostTransportForTest({
      ...fakeTransport(() => {}),
      async request<T>(): Promise<TransportResponse<T>> {
        return { status: 409, ok: false, headers: {}, body: body as T }
      },
    })
    const error = await connectMcp(name, { directory: PROJECT_DIR, authority: captureApiAuthority() }).catch((cause: unknown) => cause)
    expect(error).toMatchObject({ status: 409, body })
    expect(isMcpConnectionConfigurationChanged(error, name)).toBe(true)
  })

  test("returns the prepared browser address from the exact scoped authorization request", async () => {
    const requests: TransportRequest[] = []
    const url = "https://identity.example.test/authorize?state=fixture"
    __setHostTransportForTest(fakeTransport((request) => requests.push(request), { authorizationUrl: url }))
    const authority = captureApiAuthority()

    expect(await startMcpAuthorization(" docs ", { directory: PROJECT_DIR, authority })).toEqual({ kind: "authorize", url })
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "mcp/auth",
      query: { directory: PROJECT_DIR },
      authority,
      body: { kind: "json", value: { name: " docs " } },
    })
  })

  test("an empty authorization address represents an already connected server", async () => {
    __setHostTransportForTest(fakeTransport(() => {}, { authorizationUrl: "" }))

    expect(await startMcpAuthorization("docs", { directory: PROJECT_DIR, authority: captureApiAuthority() }))
      .toEqual({ kind: "connected" })
  })

  test("an unusable authorization address reports a fixed diagnostic", async () => {
    __setHostTransportForTest(fakeTransport(() => {}, { authorizationUrl: "file:///fixture" }))

    await expect(startMcpAuthorization("docs", { directory: PROJECT_DIR, authority: captureApiAuthority() }))
      .rejects.toThrow("The MCP authorization response contained an unusable external address.")
  })

  test.each([["connect", connectMcp], ["disconnect", disconnectMcp]] as const)(
    "a %s response without an affirmative acknowledgment reports the exact receipt error",
    async (action, change) => {
      const requests: TransportRequest[] = []
      __setHostTransportForTest(fakeTransport((request) => requests.push(request), false))
      const authority = captureApiAuthority()
      const error = await change("files", { directory: PROJECT_DIR, authority }).catch((cause: unknown) => cause)
      expect(error).toBeInstanceOf(InvalidMcpConnectionReceiptError)
      expect(error).toMatchObject({ action, serverName: "files" })
      expect(requests[0]).toMatchObject({
        method: "POST", path: `mcp/${action}`, query: { directory: PROJECT_DIR }, authority,
        body: { kind: "json", value: { name: "files" } },
      })
    },
  )

  test("isValidRemoteMcpUrl accepts http/https endpoints and rejects other schemes or bare hosts", () => {
    expect(isValidRemoteMcpUrl("https://mcp.example.com/api")).toBe(true)
    expect(isValidRemoteMcpUrl("  http://127.0.0.1:8080/mcp  ")).toBe(true)
    expect(isValidRemoteMcpUrl("ftp://mcp.example.com/api")).toBe(false)
    expect(isValidRemoteMcpUrl("javascript:alert(1)")).toBe(false)
    expect(isValidRemoteMcpUrl("http://")).toBe(false)
    expect(isValidRemoteMcpUrl("mcp.example.com/api")).toBe(false)
    expect(isValidRemoteMcpUrl("   ")).toBe(false)
  })

  test("scanExternalMcp aborts superseded in-flight scans and publishes only the latest scan report", async () => {
    const requests: TransportRequest[] = []
    const first = Promise.withResolvers<TransportResponse<unknown>>()
    const secondReport = { scannedAt: 200, scope: "project" as const, items: [], issues: [] }
    let call = 0
    __setHostTransportForTest({
      ...fakeTransport(() => {}),
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        requests.push(request)
        call += 1
        if (call === 1) return (await first.promise) as TransportResponse<T>
        return { status: 200, ok: true, headers: {}, body: secondReport as T }
      },
    })
    setAppStore("connected", true)
    setSettingsStore("directory", PROJECT_DIR)
    configure({ directory: PROJECT_DIR })
    const authority = captureApiAuthority()

    const firstScan = scanExternalMcp({ directory: PROJECT_DIR, authority })
    const secondScan = scanExternalMcp({ refresh: true, directory: PROJECT_DIR, authority })

    expect(requests).toHaveLength(2)
    expect(requests[0]?.signal?.aborted).toBe(true)
    expect(requests[1]?.signal?.aborted).toBe(false)
    expect(requests[1]?.authority).toBe(authority)

    first.reject(new DOMException("Aborted", "AbortError"))
    expect(await firstScan).toBeNull()
    expect(await secondScan).toEqual(secondReport)
    expect(currentExternalMcpDiscoveryReport(PROJECT_DIR)).toEqual(secondReport)
    expect(externalMcpScanError()).toBeNull()
    expect(isExternalMcpScanning()).toBe(false)
  })
})
