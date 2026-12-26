import { beforeAll, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import { setLocaleData } from "../src/utils/i18n"
import type { ArtifactSpaceItem } from "@opencorvus-ai/transport-protocol"
import {
  buildArtifactSpaceProjectOptions,
  matchesArtifactSpaceRemoval,
  sameSpaceDirectory,
} from "../src/services/artifact-space"
import { WorkspaceLocationError, workspaceLocationFromSearch } from "../src/services/workspace-location"

function makeSpaceItem(overrides: Partial<ArtifactSpaceItem> = {}): ArtifactSpaceItem {
  return {
    id: "entry-1",
    projectID: "proj-alpha",
    projectName: "Alpha",
    directory: "D:\\Work\\Alpha",
    category: "document",
    sourceKind: "interactive",
    ownerKind: "chat",
    ownerID: "sess-1",
    ownerTitle: "Alpha (fork #2)",
    sessionID: "sess-1",
    taskID: null,
    messageID: "msg-1",
    title: "Summary Report",
    subtitle: "Quarterly overview",
    subtitleMetrics: [],
    rendererOrMime: "markdown@1",
    byteSize: 1024,
    coverUrl: null,
    locator: {
      kind: "interactive",
      sessionID: "sess-1",
      messageID: "msg-1",
      artifactID: "art-1",
      renderer: "markdown@1",
    },
    sourceDownload: null,
    pinned: false,
    pinnedAt: null,
    archived: null,
    isForkCopy: false,
    timeCreated: 1_735_000_000_000,
    timeUpdated: 1_735_000_000_000,
    ...overrides,
  }
}

describe("Workspace location and Artifact Space coherence", () => {
  beforeAll(() => setLocaleData("en-US", enUS))

  test("J-03: parses canonical mission-board surface URL and rejects conflicting selection params", () => {
    expect(workspaceLocationFromSearch("?surface=mission-board")).toEqual({ kind: "mission-board" })
    expect(() => workspaceLocationFromSearch("?surface=mission-board&sessionID=sess-1")).toThrow(WorkspaceLocationError)
    expect(workspaceLocationFromSearch("?surface=space&category=screenshot&entryID=ent-1")).toEqual({
      kind: "space",
      category: "screenshot",
      entryID: "ent-1",
    })
  })

  test("A-02: deduplicates Windows directory variants case-insensitively and pins current project first", () => {
    expect(sameSpaceDirectory("D:\\Work\\Alpha\\", "d:/work/alpha")).toBe(true)
    expect(sameSpaceDirectory("D:\\Work\\Alpha", "D:\\Work\\Beta")).toBe(false)

    const options = buildArtifactSpaceProjectOptions({
      facetProjects: [
        { projectID: "p-beta", name: "Beta", directory: "D:\\Work\\Beta", count: 5 },
        { projectID: "p-alpha", name: "Alpha", directory: "D:\\Work\\Alpha", count: 2 },
      ],
      projectDirectories: ["d:/work/alpha/", "D:\\Work\\Beta", "D:\\Work\\Gamma"],
      activeDirectory: "d:/work/alpha",
    })

    expect(options.map((opt) => opt.value)).toEqual(["", "D:\\Work\\Alpha", "D:\\Work\\Beta", "D:\\Work\\Gamma"])
  })

  test("J-11/BS-13: matches exact Artifact Space removal hints by entry, session, task, or explicit project deletion", () => {
    const chatItem = makeSpaceItem({ id: "ent-chat", sessionID: "sess-chat", ownerKind: "chat", ownerID: "sess-chat" })
    const taskItem = makeSpaceItem({
      id: "ent-task",
      sessionID: null,
      taskID: "task-9",
      ownerKind: "task",
      ownerID: "task-9",
    })

    expect(matchesArtifactSpaceRemoval(chatItem, { entryID: "ent-chat" })).toBe(true)
    expect(matchesArtifactSpaceRemoval(chatItem, { sessionID: "sess-chat" })).toBe(true)
    expect(matchesArtifactSpaceRemoval(chatItem, { sessionID: "sess-other" })).toBe(false)
    expect(matchesArtifactSpaceRemoval(taskItem, { taskID: "task-9" })).toBe(true)
    expect(matchesArtifactSpaceRemoval(taskItem, { projectID: "proj-alpha" })).toBe(false)
    expect(matchesArtifactSpaceRemoval(taskItem, { projectID: "proj-alpha", sourceType: "project.deleted" })).toBe(true)
  })
})
