import { afterEach, expect, test } from "bun:test"
import { artifactExportBlob, downloadBlob } from "../src/services/file-download"
import {
  ApiAuthorityChangedError,
  ApiError,
  captureApiAuthority,
  configure,
  renewApiAuthority,
} from "../src/services/api"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { createTauriTransport } from "../src/services/tauri-transport"
import { HOST_CAPABILITIES, type HostTransport, type NativeCommand, type TransportRequest } from "../src/services/host-transport"

const remote = { filename: "owned.bin", mime: "application/octet-stream", url: "/attachment/owned/download.bin" }
const data = new Uint8Array([0, 31, 128, 255])

function setup(
  handler?: (input: TransportRequest) => Promise<{ ok: boolean; status: number; headers: Record<string, string>; body: Uint8Array }>,
) {
  configure({ serverUrl: "http://download-a.invalid", username: "dummy", password: "", directory: "" })
  const requests: TransportRequest[] = []
  __setHostTransportForTest({
    ...createTauriTransport("browser"),
    request: async (input: TransportRequest) => {
      requests.push(input)
      if (handler) return handler(input)
      return { ok: true, status: 200, headers: { "content-type": remote.mime }, body: data }
    },
  } as HostTransport)
  return { authority: captureApiAuthority(), requests }
}

afterEach(() => {
  __setHostTransportForTest(undefined)
  configure({ serverUrl: "http://127.0.0.1:7878", username: "opencorvus", password: "", directory: "" })
})

test("canonical CSV returns its exact original UTF-8 bytes across unrelated API renewal", async () => {
  setup()
  const text = "region,paid_count,paid_amount\n华东,2,150.00\n华北,2,50.00\n华南,2,100.00\n"
  const pending = artifactExportBlob({ filename: "summary.csv", mime: "text/csv;charset=utf-8", text })
  renewApiAuthority()
  const blob = await pending
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(Uint8Array.from(new TextEncoder().encode(text)))
  expect(blob.size).toBe(77)
  expect(blob.type).toBe("text/csv;charset=utf-8")
})

test("an authored CSV signature is preserved as part of its exact source bytes", async () => {
  const text = '\uFEFF"你好"'
  const blob = await artifactExportBlob({ filename: "signed.csv", mime: "text/csv;charset=utf-8", text })
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(Uint8Array.from(new TextEncoder().encode(text)))
})

test("API resource uses the supplied original authority and returns exact native Blob bytes directly", async () => {
  const { authority, requests } = setup()
  const blob = await artifactExportBlob(remote, { authority })
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(data)
  expect(blob.type).toBe(remote.mime)
  expect(requests[0]!.authority).toBe(authority)
  expect(requests[0]!.path).toBe("attachment/owned/download.bin")
})

test("API retirement during transport response retains its exact authority outcome", async () => {
  const { authority } = setup(async () => {
    renewApiAuthority()
    return { ok: true, status: 200, headers: { "content-type": remote.mime }, body: data }
  })
  await expect(artifactExportBlob(remote, { authority })).rejects.toMatchObject({
    name: "ApiAuthorityChangedError",
    expectedRevision: authority.revision,
    currentRevision: authority.revision + 1,
    phase: "response",
  })
})

test("retired original transport failure reports precise API control cause", async () => {
  const cause = new TypeError("owned transport failed")
  const { authority } = setup(async () => {
    renewApiAuthority()
    throw cause
  })
  try {
    await artifactExportBlob(remote, { authority })
    throw new Error("Expected the original authority retirement")
  } catch (error) {
    expect(error).toBeInstanceOf(ApiAuthorityChangedError)
    expect((error as ApiAuthorityChangedError).outcome).toEqual({ phase: "transport_failure", cause })
  }
})

test("server HTTP error retains its explicit ApiError contract", async () => {
  const { authority } = setup(async () => ({
    ok: false,
    status: 503,
    headers: { "content-type": "text/plain" },
    body: new TextEncoder().encode("current error"),
  }))
  const error = await artifactExportBlob(remote, { authority }).catch((reason: unknown) => reason)
  expect(error).toBeInstanceOf(ApiError)
  expect(error).toMatchObject({ status: 503, path: remote.url, body: "current error" })
})

test("caller cancellation returns the original precise abort reason", async () => {
  setup()
  const controller = new AbortController()
  const cause = new DOMException("Original export was retired", "AbortError")
  controller.abort(cause)
  await expect(artifactExportBlob(remote, { signal: controller.signal })).rejects.toBe(cause)
})

test("independent data resource decodes exact bytes in memory across unrelated API rotation", async () => {
  setup()
  const file = { filename: "data.txt", mime: "text/plain", url: "data:text/plain;charset=utf-8,%E4%BD%A0%E5%A5%BD" }
  renewApiAuthority()
  const blob = await artifactExportBlob(file)
  expect(await blob.text()).toBe("你好")
})

test("downloadBlob dispatches native file.save command with sanitized filename and exact bytes on Tauri host", async () => {
  const commands: NativeCommand[] = []
  let saveResult = true
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    request() {
      throw new Error("request not used")
    },
    openStream() {
      throw new Error("openStream not used")
    },
    async native(command: NativeCommand) {
      commands.push(command)
      return saveResult
    },
  } as unknown as HostTransport)

  const bytes = new Uint8Array([1, 2, 3, 4, 255])
  const saved = await downloadBlob(new Blob([bytes], { type: "application/pdf" }), "reports/Q4:summary?.pdf")
  expect(saved).toBe(true)
  expect(commands).toEqual([
    {
      kind: "file.save",
      filename: "Q4_summary_.pdf",
      bytes,
    },
  ])

  saveResult = false
  const cancelled = await downloadBlob(new Blob([bytes]), "plan.txt")
  expect(cancelled).toBe(false)
})
