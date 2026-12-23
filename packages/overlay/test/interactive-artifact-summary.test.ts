import { afterEach, expect, test } from "bun:test"
import { configure } from "../src/services/api-state"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest } from "../src/services/host-transport"
import {
  cachedSessionInteractiveArtifactSummary,
  clearInteractiveArtifactSummaryCache,
  loadSessionInteractiveArtifact,
  loadSessionInteractiveArtifactSummary,
  retireMcpAppEventStreams,
} from "../src/services/interactive-artifact"
import { createTauriTransport } from "../src/services/tauri-transport"

afterEach(() => {
  clearInteractiveArtifactSummaryCache()
  retireMcpAppEventStreams()
  __setHostTransportForTest(undefined)
  configure({ serverUrl: "http://127.0.0.1:4096", username: "opencorvus", password: "" })
})

test("loadSessionInteractiveArtifact populates summary cache for instant Deliverables lookup", async () => {
  const requests: TransportRequest[] = []
  __setHostTransportForTest({
    ...createTauriTransport("browser"),
    kind: "browser",
    async request(request) {
      requests.push(request)
      return {
        ok: true,
        status: 200,
        headers: { "content-type": "application/json" },
        body: {
          id: "art_latency",
          sessionID: "ses_1",
          payload: {
            renderer: "table@1",
            title: "R27 Service Latency Table",
            columns: [{ key: "service", label: "Service" }],
            rows: [{ service: "gateway" }],
          },
          downloads: [],
        },
      }
    },
  } as HostTransport)

  const artifact = await loadSessionInteractiveArtifact({
    sessionID: "ses_1",
    directory: "D:/r27-repo",
    artifactID: "art_latency",
  })
  expect(artifact.payload.title).toBe("R27 Service Latency Table")
  expect(requests).toHaveLength(1)

  expect(
    cachedSessionInteractiveArtifactSummary({
      sessionID: "ses_1",
      directory: "D:/r27-repo",
      artifactID: "art_latency",
    }),
  ).toEqual({
    title: "R27 Service Latency Table",
    renderer: "table@1",
  })

  const summary = await loadSessionInteractiveArtifactSummary({
    sessionID: "ses_1",
    directory: "D:/r27-repo",
    artifactID: "art_latency",
  })
  expect(summary).toEqual({
    title: "R27 Service Latency Table",
    renderer: "table@1",
  })
  expect(requests).toHaveLength(1)
})

test("loadSessionInteractiveArtifactSummary fetches uncached metadata and isolates across server authority changes", async () => {
  let version = 1
  const requests: TransportRequest[] = []
  __setHostTransportForTest({
    ...createTauriTransport("browser"),
    kind: "browser",
    async request(request) {
      requests.push(request)
      return {
        ok: true,
        status: 200,
        headers: { "content-type": "application/json" },
        body: {
          id: "art_topology",
          sessionID: "ses_2",
          payload: {
            renderer: "network@1",
            title: `Topology v${version}`,
            layout: "breadthfirst",
            nodes: [{ id: "n1", label: "gateway" }],
            edges: [],
          },
          downloads: [],
        },
      }
    },
  } as HostTransport)

  const first = await loadSessionInteractiveArtifactSummary({
    sessionID: "ses_2",
    directory: "D:/r27-repo",
    artifactID: "art_topology",
  })
  expect(first).toEqual({ title: "Topology v1", renderer: "network@1" })
  expect(requests).toHaveLength(1)

  version = 2
  configure({ serverUrl: "http://127.0.0.1:4097", username: "opencorvus", password: "" })
  const second = await loadSessionInteractiveArtifactSummary({
    sessionID: "ses_2",
    directory: "D:/r27-repo",
    artifactID: "art_topology",
  })
  expect(second).toEqual({ title: "Topology v2", renderer: "network@1" })
  expect(requests).toHaveLength(2)
})
