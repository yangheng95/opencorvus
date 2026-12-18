import { afterEach, describe, expect, test } from "bun:test"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  EMPTY_PROJECT_GIT_STATUS,
  fileGitStatusLabelKey,
  fileGitStatusLetter,
  indexProjectGitStatus,
  loadProjectGitStatus,
  lookupExplorerGitStatus,
} from "../src/services/file-git-status"

afterEach(() => {
  __setHostTransportForTest(undefined)
})

describe("file-git-status service", () => {
  test("indexes POSIX file statuses and propagates priority to ancestor directories", () => {
    const index = indexProjectGitStatus(
      [
        { path: "src/components/Button.tsx", status: "modified", added: 4, removed: 2 },
        { path: "src/components/NewCard.tsx", status: "added", added: 30, removed: 0 },
        { path: "src/legacy/old.ts", status: "deleted", added: 0, removed: 12 },
        { path: "README.md", status: "added", added: 5, removed: 0 },
      ],
      "/repo",
    )

    expect(index.totalChanged).toBe(4)
    expect(lookupExplorerGitStatus(index, "src/components/Button.tsx", false, "/repo")).toEqual({
      status: "modified",
      kind: "file",
    })
    expect(lookupExplorerGitStatus(index, "src/components/NewCard.tsx", false, "/repo")).toEqual({
      status: "added",
      kind: "file",
    })
    expect(lookupExplorerGitStatus(index, "README.md", false, "/repo")).toEqual({
      status: "added",
      kind: "file",
    })
    expect(lookupExplorerGitStatus(index, "src/components/Clean.tsx", false, "/repo")).toBeUndefined()

    // Mixed modified + added inside src/components resolves to modified (highest priority)
    expect(lookupExplorerGitStatus(index, "src/components", true, "/repo")).toEqual({
      status: "modified",
      kind: "directory",
    })
    // Ancestor src/ inherits modified
    expect(lookupExplorerGitStatus(index, "src", true, "/repo")).toEqual({
      status: "modified",
      kind: "directory",
    })
    // Directory containing only a deleted tracked file still shows deleted indicator
    expect(lookupExplorerGitStatus(index, "src/legacy", true, "/repo")).toEqual({
      status: "deleted",
      kind: "directory",
    })
  })

  test("normalizes Windows backslash paths and performs case-insensitive lookups on Windows projects", () => {
    const directory = "C:\\Work\\OpenCorvus"
    const index = indexProjectGitStatus(
      [
        { path: "packages\\overlay\\src\\App.tsx", status: "modified", added: 2, removed: 1 },
        { path: "docs\\notes.md", status: "added", added: 10, removed: 0 },
      ],
      directory,
    )

    expect(lookupExplorerGitStatus(index, "packages/overlay/src/app.tsx", false, directory)).toEqual({
      status: "modified",
      kind: "file",
    })
    expect(lookupExplorerGitStatus(index, "PACKAGES/OVERLAY", true, directory)).toEqual({
      status: "modified",
      kind: "directory",
    })
    expect(lookupExplorerGitStatus(index, "docs", true, directory)).toEqual({
      status: "added",
      kind: "directory",
    })
  })

  test("returns empty index for empty entries and maps letters and i18n keys", () => {
    expect(indexProjectGitStatus([], "/repo")).toBe(EMPTY_PROJECT_GIT_STATUS)
    expect(lookupExplorerGitStatus(EMPTY_PROJECT_GIT_STATUS, "src/index.ts", false, "/repo")).toBeUndefined()

    expect(fileGitStatusLetter("added")).toBe("A")
    expect(fileGitStatusLetter("modified")).toBe("M")
    expect(fileGitStatusLetter("deleted")).toBe("D")

    expect(fileGitStatusLabelKey("added")).toBe("files.status.added")
    expect(fileGitStatusLabelKey("modified")).toBe("files.status.modified")
    expect(fileGitStatusLabelKey("deleted")).toBe("files.status.deleted")
  })

  test("fetches project-scoped GET /file/status and filters valid entries", async () => {
    const requests: TransportRequest[] = []
    __setHostTransportForTest({
      kind: "browser",
      capabilities: HOST_CAPABILITIES.browser,
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        requests.push(request)
        return {
          status: 200,
          ok: true,
          headers: {},
          body: [
            { path: "src/main.ts", status: "modified", added: 3, removed: 1 },
            { path: "notes.txt", status: "added", added: 1, removed: 0 },
          ] as T,
        }
      },
      openStream() {
        throw new Error("unused")
      },
      async native() {
        throw new Error("unused")
      },
    } as HostTransport)

    const result = await loadProjectGitStatus("/repo")
    expect(result).toEqual([
      { path: "src/main.ts", status: "modified", added: 3, removed: 1 },
      { path: "notes.txt", status: "added", added: 1, removed: 0 },
    ])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.path).toBe("file/status")
    expect(requests[0]?.query).toEqual({ directory: "/repo" })
  })
})
