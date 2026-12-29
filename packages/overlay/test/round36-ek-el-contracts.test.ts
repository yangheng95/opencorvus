import { afterEach, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { ApiError } from "../src/services/api-request"
import { shouldForgetComposerSubmission } from "../src/services/composer-draft"
import {
  fileGitStatusLabelKey,
  fileGitStatusLetter,
  indexProjectGitStatus,
  loadProjectGitStatus,
  lookupExplorerGitStatus,
} from "../src/services/file-git-status"
import {
  HOST_CAPABILITIES,
  type HostTransport,
  type TransportRequest,
  type TransportResponse,
} from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { loadVcsLog, loadVcsStashes, loadVcsStatus } from "../src/services/meta"
import { connectionPresentation } from "../src/utils/connection-presentation"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { localizedSymbolKindLabel } from "../src/utils/symbol-kind"

afterEach(() => {
  __setHostTransportForTest(undefined)
})

describe("Round 36 Overlay pure service & utility contracts (EK-03, EK-07, EL-01, EL-03, EL-04-UI)", () => {
  test("EL-01: shouldForgetComposerSubmission retires client 4xx ApiError and preserves 5xx/network retries", () => {
    expect(shouldForgetComposerSubmission(new ApiError(400, "Bad Request", "invalid prompt"))).toBe(true)
    expect(shouldForgetComposerSubmission(new ApiError(404, "Not Found", "missing session"))).toBe(true)
    expect(shouldForgetComposerSubmission(new ApiError(409, "Conflict", "aborted messageID"))).toBe(true)
    expect(shouldForgetComposerSubmission(new ApiError(422, "Unprocessable Entity", "validation"))).toBe(true)

    expect(shouldForgetComposerSubmission(new ApiError(500, "Internal Server Error", "transient"))).toBe(false)
    expect(shouldForgetComposerSubmission(new ApiError(503, "Service Unavailable", "restarting"))).toBe(false)
    expect(shouldForgetComposerSubmission(new TypeError("Failed to fetch"))).toBe(false)
  })

  test("EL-03: VCS review reads use 60s timeout, coalesce concurrent same-directory reads, and refresh after settlement", async () => {
    const requests: TransportRequest[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let statusCalls = 0

    __setHostTransportForTest({
      kind: "browser",
      capabilities: HOST_CAPABILITIES.browser,
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        requests.push(request)
        if (request.path === "vcs/status") {
          statusCalls += 1
          if (statusCalls === 1) await firstGate
          return {
            status: 200,
            ok: true,
            headers: {},
            body: [{ path: `file-${statusCalls}.ts`, status: "modified", revision: `rev-${statusCalls}`, entryIdentity: `id-${statusCalls}` }] as T,
          }
        }
        return { status: 200, ok: true, headers: {}, body: [] as T }
      },
      openStream() {
        throw new Error("unused")
      },
      async native() {
        throw new Error("unused")
      },
    } as HostTransport)

    const p1 = loadVcsStatus("/repo-el03")
    const p2 = loadVcsStatus("/repo-el03")
    const logPromise = loadVcsLog("/repo-el03")
    const stashPromise = loadVcsStashes("/repo-el03")

    releaseFirst()
    const [r1, r2, logResult, stashResult] = await Promise.all([p1, p2, logPromise, stashPromise])

    expect(r1).toEqual(r2)
    expect(r1[0]?.path).toBe("file-1.ts")
    expect(logResult).toEqual([])
    expect(stashResult).toEqual([])

    const statusReqs = requests.filter((req) => req.path === "vcs/status")
    expect(statusReqs).toHaveLength(1)
    expect(statusReqs[0]?.timeoutMilliseconds).toBe(60_000)
    expect(requests.find((req) => req.path === "vcs/log")?.timeoutMilliseconds).toBe(60_000)
    expect(requests.find((req) => req.path === "vcs/stash")?.timeoutMilliseconds).toBe(60_000)

    const r3 = await loadVcsStatus("/repo-el03")
    expect(r3[0]?.path).toBe("file-2.ts")
    expect(requests.filter((req) => req.path === "vcs/status")).toHaveLength(2)
  })

  test("EL-04-UI: conflicted files take highest explorer priority, propagate to ancestors, and map to U / conflict label", async () => {
    expect(fileGitStatusLetter("conflicted")).toBe("U")
    expect(fileGitStatusLabelKey("conflicted")).toBe("rsi.operation.conflict")

    const index = indexProjectGitStatus(
      [
        { path: "src/merge/clean.ts", status: "modified", added: 2, removed: 1 },
        { path: "src/merge/conflict.ts", status: "conflicted", added: 5, removed: 3 },
        { path: "src/merge/added.ts", status: "added", added: 10, removed: 0 },
      ],
      "/repo-conflict",
    )

    expect(index.totalChanged).toBe(3)
    expect(lookupExplorerGitStatus(index, "src/merge/conflict.ts", false, "/repo-conflict")).toMatchObject({
      status: "conflicted",
      kind: "file",
    })
    expect(lookupExplorerGitStatus(index, "src/merge", true, "/repo-conflict")).toMatchObject({
      status: "conflicted",
      kind: "directory",
    })
    expect(lookupExplorerGitStatus(index, "src", true, "/repo-conflict")).toMatchObject({
      status: "conflicted",
      kind: "directory",
    })

    __setHostTransportForTest({
      kind: "browser",
      capabilities: HOST_CAPABILITIES.browser,
      async request<T>(): Promise<TransportResponse<T>> {
        return {
          status: 200,
          ok: true,
          headers: {},
          body: [{ path: "conflict.txt", status: "conflicted", added: 3, removed: 1 }] as T,
        }
      },
      openStream() {
        throw new Error("unused")
      },
      async native() {
        throw new Error("unused")
      },
    } as HostTransport)

    const loaded = await loadProjectGitStatus("/repo-conflict")
    expect(loaded).toEqual([{ path: "conflict.txt", status: "conflicted", added: 3, removed: 1 }])
  })

  test("EK-03 & EK-07: connection presentation stays connecting during health-pending and symbol kinds resolve via shared map", async () => {
    const pendingHealth = connectionPresentation("connecting", "connected")
    expect(pendingHealth.status).toBe("connecting")
    expect(pendingHealth.problem?.kind).toBe("health")

    const offline = connectionPresentation("offline", "disconnected")
    expect(offline.status).toBe("offline")
    expect(offline.problem?.kind).toBe("backend")

    setLocaleData("en-US", enUS as Record<string, unknown>)
    setLocaleData("zh-CN", zhCN as Record<string, unknown>)
    await setLocale("zh-CN")
    expect(localizedSymbolKindLabel("function")).toBe("函数")
    expect(localizedSymbolKindLabel("custom-symbol-detail", "CustomWidget")).toBe("CustomWidget")
    await setLocale("en-US")
    expect(localizedSymbolKindLabel("function")).toBe("Function")
  })
})
