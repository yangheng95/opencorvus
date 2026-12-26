import { expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { captureApiAuthority } from "../src/services/api"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest } from "../src/services/host-transport"
import { SCREENSHOT_BROWSER_THUMBNAIL_VARIANT } from "@opencorvus-ai/transport-protocol"
import {
  artifactSpaceFormatBadge,
  artifactSpaceThumbnailUrl,
  buildArtifactSpaceQueryPath,
  mergeArtifactSpaceItems,
  readArtifactSpaceWindow,
  type ArtifactSpaceItem,
} from "../src/services/artifact-space"
import { workspaceLocationFromSearch, WorkspaceLocationError } from "../src/services/workspace-location"
import { getLocale, setLocale, setLocaleData } from "../src/utils/i18n"

function sampleItem(id: string, overrides: Partial<ArtifactSpaceItem> = {}): ArtifactSpaceItem {
  return {
    id,
    projectID: "prj_1",
    directory: "/repo/alpha",
    projectName: "alpha",
    ownerKind: "work",
    ownerID: "ses_1",
    ownerTitle: "Q4 Review",
    sessionID: "ses_1",
    taskID: null,
    messageID: "msg_1",
    sourceKind: "interactive",
    category: "document",
    rendererOrMime: "document@1",
    title: `Artifact ${id}`,
    subtitle: null,
    byteSize: 1200,
    coverUrl: null,
    sourceDownload: null,
    locator: {
      kind: "interactive",
      sessionID: "ses_1",
      artifactID: id,
      renderer: "document@1",
      messageID: "msg_1",
    },
    pinned: false,
    pinnedAt: null,
    archived: null,
    isForkCopy: false,
    timeCreated: 1000,
    timeUpdated: 1000,
    ...overrides,
  }
}

test("buildArtifactSpaceQueryPath encodes filters, booleans, and compound cursor", () => {
  expect(buildArtifactSpaceQueryPath({})).toBe("/space/artifacts")
  const url = buildArtifactSpaceQueryPath({
    directory: "/repo/alpha",
    category: "presentation",
    pinnedOnly: true,
    includeArchived: true,
    search: "季度复盘",
    sort: "name",
    limit: 25,
    cursor: { pinned: true, time: 1700000000000, name: "deck", id: "ia:ses_1:art_1" },
  })
  const parsed = new URL(`http://localhost${url}`)
  expect(parsed.pathname).toBe("/space/artifacts")
  expect(parsed.searchParams.get("directory")).toBe("/repo/alpha")
  expect(parsed.searchParams.get("category")).toBe("presentation")
  expect(parsed.searchParams.get("pinnedOnly")).toBe("true")
  expect(parsed.searchParams.get("includeArchived")).toBe("true")
  expect(parsed.searchParams.get("search")).toBe("季度复盘")
  expect(parsed.searchParams.get("sort")).toBe("name")
  expect(parsed.searchParams.get("limit")).toBe("25")
  expect(parsed.searchParams.get("cursorPinned")).toBe("true")
  expect(parsed.searchParams.get("cursorTime")).toBe("1700000000000")
  expect(parsed.searchParams.get("cursorName")).toBe("deck")
  expect(parsed.searchParams.get("cursorID")).toBe("ia:ses_1:art_1")
})

test("mergeArtifactSpaceItems preserves order and deduplicates overlapping cursor pages", () => {
  const merged = mergeArtifactSpaceItems([sampleItem("a"), sampleItem("b")], [sampleItem("b"), sampleItem("c")])
  expect(merged.map((item) => item.id)).toEqual(["a", "b", "c"])
})

test("artifactSpaceThumbnailUrl and artifactSpaceFormatBadge derive canonical presentation fields", async () => {
  expect(["/attachment/prj_1/slide1.png", "https://external.example/a.png"].map(url => artifactSpaceThumbnailUrl(url)))
    .toEqual(["/attachment/prj_1/slide1.png?variant=" + SCREENSHOT_BROWSER_THUMBNAIL_VARIANT, null])

  const officeDeck = sampleItem("deck", {
    sourceKind: "work_office",
    category: "presentation",
    sourceDownload: {
      kind: "attachment",
      url: "/attachment/prj_1/deck.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      filename: "Q4-Board-Deck.pptx",
    },
  })
  expect(artifactSpaceFormatBadge(officeDeck)).toBe("PPTX")

  const previousLocale = getLocale()
  setLocaleData("en-US", enUS)
  setLocaleData("zh-CN", zhCN)
  try {
    const docArtifact = sampleItem("doc", {
      category: "document",
      rendererOrMime: "document@1",
      locator: { kind: "interactive", sessionID: "ses_1", artifactID: "doc", renderer: "document@1", messageID: "msg_1" },
    })
    const chartArtifact = sampleItem("chart", {
      category: "chart_dashboard",
      rendererOrMime: "chart@1",
      locator: { kind: "interactive", sessionID: "ses_1", artifactID: "chart", renderer: "chart@1", messageID: "msg_1" },
    })
    await setLocale("en-US")
    expect(artifactSpaceFormatBadge(docArtifact)).toBe("Document")
    expect(artifactSpaceFormatBadge(chartArtifact)).toBe("Chart")

    await setLocale("zh-CN")
    expect(artifactSpaceFormatBadge(docArtifact)).toBe("文档")
    expect(artifactSpaceFormatBadge(chartArtifact)).toBe("图表")
  } finally {
    await setLocale(previousLocale)
  }
})

test("workspaceLocationFromSearch parses valid Space URLs and rejects invalid combinations", () => {
  expect(workspaceLocationFromSearch("?surface=space")).toEqual({ kind: "space" })
  expect(
    workspaceLocationFromSearch("?surface=space&directory=%2Frepo%2Falpha&category=presentation&entryID=ia%3As1%3Aa1"),
  ).toEqual({
    kind: "space",
    directory: "/repo/alpha",
    category: "presentation",
    entryID: "ia:s1:a1",
  })
  expect(() => workspaceLocationFromSearch("?surface=space&taskID=tsk_1")).toThrow(WorkspaceLocationError)
  expect(() => workspaceLocationFromSearch("?surface=space&category=unknown")).toThrow(WorkspaceLocationError)
})

test.each([
  [120, [[undefined, "100"], ["98", "20"]], "118"],
  [240, [[undefined, "100"], ["98", "100"], ["198", "40"]], "239"],
] as const)("gallery refresh reconciles %i records after pin reorder and retains the next cursor", async (goal, expected, lastID) => {
  const requests: Array<TransportRequest["query"]> = []
  const data = Array.from({ length: 260 }, (_, index) => sampleItem(String(index)))
  const pinned = data.splice(208, 1)[0]!
  data.unshift({ ...pinned, pinned: true })
  __setHostTransportForTest({
    kind: "tauri", capabilities: HOST_CAPABILITIES.tauri,
    async request<T>({ query }: TransportRequest) {
      requests.push(query)
      const offset = data.findIndex(row => row.id === query?.cursorID) + 1
      const items = data.slice(offset, offset + Number(query?.limit))
      return { status: 200, ok: true, headers: {}, body: {
        items, nextCursor: { pinned: false, id: items.at(-1)!.id, time: 1000 }, facets: { total: data.length },
      } as T }
    },
    openStream() { throw new Error("Unexpected stream") },
    async native() { throw new Error("Unexpected native command") },
  } satisfies HostTransport)
  try {
    const page = await readArtifactSpaceWindow({ limit: 40 }, goal, {
      authority: captureApiAuthority(), signal: new AbortController().signal,
    })
    expect(requests.map(query => [query?.cursorID, query?.limit])).toEqual(expected.map(pair => [...pair]))
    expect(page.items.map(row => row.id)).toEqual(data.slice(0, goal).map(row => row.id))
    expect(page.nextCursor).toMatchObject({ id: lastID })
  } finally {
    __setHostTransportForTest(undefined)
  }
})
