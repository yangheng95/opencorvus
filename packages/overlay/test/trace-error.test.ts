import { setLocale } from "../src/utils/i18n"
await setLocale("en-US")
import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api-state"
import { fetchSessionTrace, fetchTaskTrace, invalidateTraceCache } from "../src/services/trace"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest, TransportResponse } from "../src/services/host-transport"

const DIRECTORY = "D:/repo/trace"

function fakeTransport(responder: (req: TransportRequest) => TransportResponse<unknown>): HostTransport {
  return {
    kind: "tauri",
    async request<T>(req: TransportRequest): Promise<TransportResponse<T>> {
      return responder(req) as TransportResponse<T>
    },
    openStream() {
      throw new Error("openStream not used in trace tests")
    },
    async native() {
      throw new Error("native not used in trace tests")
    },
    onUiCommand() {
      return { unsubscribe() {} }
    },
  } as unknown as HostTransport
}

afterEach(() => __setHostTransportForTest(undefined))

test("fetchTaskTrace returns explicit error result on transport failure", async () => {
  __setHostTransportForTest(
    fakeTransport(() => {
      throw new Error("trace route down")
    }),
  )

  const result = await fetchTaskTrace({ taskID: "task_1", directory: DIRECTORY }, { force: true })
  expect(result.ok).toBe(false)
  expect(result.events).toEqual([])
  expect(result.ok === false ? result.error : "").toContain("trace route down")
})

test("fetchTaskTrace returns explicit error result on malformed response", async () => {
  let captured: TransportRequest | undefined
  __setHostTransportForTest(
    fakeTransport((req) => {
      captured = req
      return { status: 200, ok: true, headers: {}, body: { events: "not-array" } }
    }),
  )

  const result = await fetchTaskTrace({ taskID: "task_1", directory: DIRECTORY }, { force: true })
  expect(result.ok).toBe(false)
  expect(result.ok === false ? result.error : "").toContain("events must be an array")
  expect(captured?.path).toBe("task/task_1/trace")
  expect(captured?.query?.directory).toBe(DIRECTORY)
})

test("trace reads share canonical paths within one connection and rotate with its authority", async () => {
  invalidateTraceCache()
  let read = 0
  __setHostTransportForTest(fakeTransport(() => ({
    status: 200, ok: true, headers: {}, body: { events: [], traceDir: "trace-" + ++read, enabled: true },
  })))
  const task = (directory = DIRECTORY, taskID = "shared") => fetchTaskTrace({ taskID, directory })
  expect((await task()).traceDir).toBe("trace-1")
  expect((await task("d:/repo/trace/")).traceDir).toBe("trace-1")
  expect((await fetchSessionTrace({ sessionID: "shared", directory: DIRECTORY })).traceDir).toBe("trace-2")
  expect((await task("D:/other")).traceDir).toBe("trace-3")
  renewApiAuthority()
  expect((await task()).traceDir).toBe("trace-4")
  for (let i = 0; i < 8; i++) await task(DIRECTORY, "task-" + i)
  expect((await task()).traceDir).toBe("trace-13")
})

test("trace reads forward explicit authority and AbortSignal and propagate AbortError", async () => {
  invalidateTraceCache()
  const controller = new AbortController()
  const authority = captureApiAuthority()
  let captured: TransportRequest | undefined
  __setHostTransportForTest(
    fakeTransport((req) => {
      captured = req
      return {
        status: 200,
        ok: true,
        headers: {},
        body: { events: [], traceDir: "trace-explicit", enabled: true },
      }
    }),
  )

  const ok = await fetchSessionTrace(
    { sessionID: "ses_explicit", directory: DIRECTORY },
    { force: true, authority, signal: controller.signal },
  )
  expect(ok.ok).toBe(true)
  expect(ok.traceDir).toBe("trace-explicit")
  expect(captured?.path).toBe("session/ses_explicit/trace")
  expect(captured?.signal).toBe(controller.signal)

  controller.abort(new DOMException("trace cancelled", "AbortError"))
  await expect(
    fetchTaskTrace(
      { taskID: "task_aborted", directory: DIRECTORY },
      { force: true, authority, signal: controller.signal },
    ),
  ).rejects.toMatchObject({ name: "AbortError" })
})
