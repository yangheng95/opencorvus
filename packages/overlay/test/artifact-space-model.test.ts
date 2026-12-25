import { expect, test } from "bun:test"
import { SCREENSHOT_BROWSER_THUMBNAIL_VARIANT } from "@opencorvus-ai/transport-protocol"
import {
  artifactSpaceFormatBadge,
  artifactSpaceThumbnailUrl,
  buildArtifactSpaceQueryPath,
  mergeArtifactSpaceItems,
  type ArtifactSpaceItem,
} from "../src/services/artifact-space"
import { workspaceLocationFromSearch, WorkspaceLocationError } from "../src/services/workspace-location"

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

test("artifactSpaceThumbnailUrl and artifactSpaceFormatBadge derive canonical presentation fields", () => {
  expect(artifactSpaceThumbnailUrl("/attachment/prj_1/slide1.png")).toBe(
    `/attachment/prj_1/slide1.png?variant=${SCREENSHOT_BROWSER_THUMBNAIL_VARIANT}`,
  )
  expect(artifactSpaceThumbnailUrl("https://external.example/a.png")).toBeNull()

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
