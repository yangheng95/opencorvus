import { beforeAll, describe, expect, test } from "bun:test"
import { ApiError } from "../src/services/api"
import { normalizeBrowserPreviewNativeUrl } from "../src/services/browser-preview-native"
import { isFileEditorNavigationBusy } from "../src/services/file-workbench/tab-admission"
import { closeFileEditor, openFileEditor, openFileTabs, registerFileEditorBeforeNavigate } from "../src/services/file-workbench"
import { isTransientWorkspaceLocationError } from "../src/services/init.restore"
import { shouldDeferUnloadedPermissionRead } from "../src/services/permission-mode"
import { WorkspaceLocationError } from "../src/services/workspace-location"
import { isKnownUninitializedGitWorkspace } from "../src/utils/changes-panel-state"
import { changeGroupLabel, mergeChangeGroups } from "../src/utils/file-change-summary"
import { summarizeChangeGroups, type ChangeGroup } from "../src/services/diff"
import { setLocale } from "../src/utils/i18n"
import { boardStore, setBoardStore } from "../src/store/board"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { isWorkspaceSelectionReady, requestWorkspaceSelection } from "../src/services/workspace/selection"
import { captureApiAuthority } from "../src/services/api"
import { messageStore, retireChatRequestProjection, setChatRequest } from "../src/store/messages"

describe("Round 9 resilience, edge-path, and non-Git overlay contracts", () => {
  beforeAll(async () => {
    await setLocale("en-US")
  })
  test("R9-01: file editor navigation busy contract blocks only saving or dirty-unstable editors", () => {
    // Clean read-only initial load or background reload must never block navigation.
    expect(isFileEditorNavigationBusy({ saving: false, dirty: false, resourceReady: false, reloading: false })).toBe(false)
    expect(isFileEditorNavigationBusy({ saving: false, dirty: false, resourceReady: true, reloading: true })).toBe(false)
    expect(isFileEditorNavigationBusy({ saving: false, dirty: false, resourceReady: true, reloading: false })).toBe(false)

    // Active save or dirty editor awaiting stabilization must still block navigation.
    expect(isFileEditorNavigationBusy({ saving: true, dirty: false, resourceReady: true, reloading: false })).toBe(true)
    expect(isFileEditorNavigationBusy({ saving: false, dirty: true, resourceReady: false, reloading: false })).toBe(true)
    expect(isFileEditorNavigationBusy({ saving: false, dirty: true, resourceReady: true, reloading: true })).toBe(true)
    expect(isFileEditorNavigationBusy({ saving: false, dirty: true, resourceReady: true, reloading: false })).toBe(false)
  })

  test("R9-02: workspace location error classification separates permanent link errors from transient backend drops", () => {
    expect(isTransientWorkspaceLocationError(new WorkspaceLocationError("Invalid session query"))).toBe(false)
    expect(isTransientWorkspaceLocationError(new ApiError(404, "Not Found", "/session/ses_missing"))).toBe(false)
    expect(isTransientWorkspaceLocationError(new ApiError(400, "Bad Request", "/session/bad"))).toBe(false)

    expect(isTransientWorkspaceLocationError(new TypeError("Failed to fetch"))).toBe(true)
    expect(isTransientWorkspaceLocationError(new ApiError(503, "Service Unavailable", "/session/ses_1"))).toBe(true)
    expect(isTransientWorkspaceLocationError(new ApiError(408, "Request Timeout", "/session/ses_1"))).toBe(true)
    expect(isTransientWorkspaceLocationError(new ApiError(0, "Network Error", "/session/ses_1"))).toBe(true)
  })

  test("R9-06: mergeChangeGroups deduplicates identical saved_session_interval records covered by tool_interval and omits raw session IDs", () => {
    const sessionID = "ses_hLkbZlNbLoQcUEKFGNRd"
    const toolGroup: ChangeGroup = {
      id: `tool_interval:${sessionID}:work`,
      observationKind: "tool_interval",
      sessionID,
      agentID: "work",
      additions: 4,
      deletions: 0,
      changes: [
        {
          file: "calc.js",
          openPath: "C:/repos/plain-non-git/calc.js",
          status: "modified",
          isText: true,
          before: "export function add(a, b) { return a + b }\n",
          after: "export function add(a, b) { return a + b }\nexport function subtract(a, b) { return a - b }\n",
          additions: 4,
          deletions: 0,
          evidence: { kind: "complete", receipts: [{ sessionID, messageID: "msg_1", partID: "prt_1", directory: "C:/repos/plain-non-git" }] },
        },
      ],
    }
    const savedDuplicate: ChangeGroup = {
      id: `session:${sessionID}:saved`,
      observationKind: "saved_session_interval",
      sessionID,
      additions: 4,
      deletions: 0,
      changes: [
        {
          file: "calc.js",
          openPath: "calc.js",
          status: "modified",
          isText: true,
          before: "export function add(a, b) { return a + b }\n",
          after: "export function add(a, b) { return a + b }\nexport function subtract(a, b) { return a - b }\n",
          additions: 4,
          deletions: 0,
          evidence: { kind: "complete", receipts: [{ sessionID, fileIndex: 0 }] },
        },
      ],
    }

    const merged = mergeChangeGroups([toolGroup, savedDuplicate])
    expect(merged).toHaveLength(1)
    expect(merged[0]?.observationKind).toBe("tool_interval")
    expect(summarizeChangeGroups(merged)).toEqual({
      files: 1,
      additions: 4,
      deletions: 0,
      hasUnresolvedChanges: false,
    })

    // Uncovered files in saved_session_interval remain preserved, with a clean label (no raw ses_* ID).
    const savedWithExtra: ChangeGroup = {
      ...savedDuplicate,
      additions: 6,
      deletions: 0,
      changes: [
        ...savedDuplicate.changes,
        {
          file: "notes.md",
          openPath: "notes.md",
          status: "added",
          isText: true,
          before: "",
          after: "line1\nline2\n",
          additions: 2,
          deletions: 0,
          evidence: { kind: "complete", receipts: [{ sessionID, fileIndex: 1 }] },
        },
      ],
    }
    const mergedPartial = mergeChangeGroups([toolGroup, savedWithExtra])
    expect(mergedPartial).toHaveLength(2)
    expect(mergedPartial[1]?.changes.map((c) => c.file)).toEqual(["notes.md"])
    expect(summarizeChangeGroups(mergedPartial)).toEqual({
      files: 2,
      additions: 6,
      deletions: 0,
      hasUnresolvedChanges: false,
    })
    const savedLabel = changeGroupLabel(mergedPartial[1]!)
    expect(savedLabel).toBe("Saved comparison")
  })

  test("R9-07: known uninitialized Git workspace helper short-circuits matching non-Git directories", () => {
    expect(
      isKnownUninitializedGitWorkspace("C:\\repos\\plain-non-git", "C:/repos/plain-non-git/", { initialized: false }),
    ).toBe(true)
    expect(
      isKnownUninitializedGitWorkspace("C:/repos/plain-non-git", "C:/repos/plain-non-git", { initialized: true }),
    ).toBe(false)
    expect(
      isKnownUninitializedGitWorkspace("C:/repos/plain-non-git", "C:/repos/other-repo", { initialized: false }),
    ).toBe(false)
    expect(isKnownUninitializedGitWorkspace("", "C:/repos/plain-non-git", { initialized: false })).toBe(false)
  })

  test("R9-09: permission mode defers unloaded passive reads while project config is still hydrating", () => {
    expect(shouldDeferUnloadedPermissionRead({ reload: false, hasConfig: false, hasIssue: false })).toBe(true)
    expect(shouldDeferUnloadedPermissionRead({ reload: false, hasConfig: true, hasIssue: false })).toBe(false)
    expect(shouldDeferUnloadedPermissionRead({ reload: false, hasConfig: false, hasIssue: true })).toBe(false)
    expect(shouldDeferUnloadedPermissionRead({ reload: true, hasConfig: false, hasIssue: false })).toBe(false)
  })

  test("R9-10: browser preview URL validation reports syntax errors accurately without blaming credentials or internal hosts", () => {
    expect(() => normalizeBrowserPreviewNativeUrl("http://invalid host name!!")).toThrow(
      "browser preview URL must be a valid HTTP(S) address",
    )
    expect(() => normalizeBrowserPreviewNativeUrl("http://")).toThrow(
      "browser preview URL must be a valid HTTP(S) address",
    )
    expect(() => normalizeBrowserPreviewNativeUrl("javascript:alert(1)")).toThrow(
      "browser preview URL must use HTTP or HTTPS without credentials or internal hosts",
    )
    expect(() => normalizeBrowserPreviewNativeUrl("https://user:pass@example.com/")).toThrow(
      "browser preview URL must use HTTP or HTTPS without credentials or internal hosts",
    )
    expect(() => normalizeBrowserPreviewNativeUrl("http://tauri.localhost/")).toThrow(
      "browser preview URL must use HTTP or HTTPS without credentials or internal hosts",
    )
    expect(normalizeBrowserPreviewNativeUrl("http://127.0.0.1:19969/")).toBe("http://127.0.0.1:19969/")
  })

  test("R9-11: clicking back to the current session while a competing navigation owns selectEpoch supersedes the competing switch", async () => {
    const prevSource = boardStore.selectedSource
    const prevBoard = boardStore.board
    const prevDir = settingsStore.directory
    try {
      const dirB = "C:/repos/project-b"
      const dirA = "C:/repos/project-a"
      const sourceB = { kind: "session" as const, id: "ses_b", directory: dirB, sessionKind: "conversation" as const, experience: "work" as const }
      const sourceA = { kind: "session" as const, id: "ses_a", directory: dirA, sessionKind: "conversation" as const, experience: "work" as const }
      setSettingsStore("directory", dirB)
      setBoardStore({
        selectedSource: sourceB,
        board: { kind: "session", sessionID: "ses_b", directory: dirB, changes: [] } as unknown as typeof boardStore.board,
        taskSwitching: false,
      })
      // Steady state: clicking sourceB again is unchanged.
      expect(isWorkspaceSelectionReady(sourceB)).toBe(true)

      // Competing click admits sourceA on epoch N+1 before sourceA's async claim updates selectedSource.
      const admissionA = await requestWorkspaceSelection(sourceA)
      expect(admissionA.kind).toBe("admitted")
      if (admissionA.kind !== "admitted") throw new Error("expected admitted")

      // User immediately clicks back to sourceB before sourceA settles: must NOT return "unchanged";
      // must admit a newer epoch so sourceA's in-flight claim is superseded!
      expect(isWorkspaceSelectionReady(sourceB)).toBe(false)
      const admissionB = await requestWorkspaceSelection(sourceB)
      expect(admissionB.kind).toBe("admitted")
      if (admissionB.kind !== "admitted") throw new Error("expected admitted")
      expect(admissionB.epoch).toBeGreaterThan(admissionA.epoch)
    } finally {
      setSettingsStore("directory", prevDir)
      setBoardStore({ selectedSource: prevSource, board: prevBoard, taskSwitching: false })
    }
  })

  test("R9-01/R9-11: passive background file restore yields to in-flight user navigation without superseding it", async () => {
    await closeFileEditor()
    const opened = await openFileEditor("a.ts", { directory: "C:/repos/alpha" })
    expect(opened).toBe(true)
    const tabID = openFileTabs()[0]!.id
    const leaveDecision = Promise.withResolvers<number | null>()
    const unregister = registerFileEditorBeforeNavigate(
      {
        confirmLeave: () => leaveDecision.promise,
        getRevision: () => 0,
        isBusy: () => false,
        isDirty: () => true,
      },
      tabID,
    )
    try {
      // Active user navigation begins waiting on leave confirmation.
      const userClose = closeFileEditor()
      // Concurrent passive background dock restore must yield (return false) and NOT supersede userClose.
      const passiveOpen = await openFileEditor("README.md", { directory: "C:/repos/alpha" }, undefined, { passive: true })
      expect(passiveOpen).toBe(false)
      leaveDecision.resolve(0)
      expect(await userClose).toBe(true)
      expect(openFileTabs()).toHaveLength(0)
    } finally {
      unregister()
      await closeFileEditor()
    }
  })

  test("R9-03: retireChatRequestProjection preserves initial new-session requests marked preserveOnNavigate while cancelling normal preparations", () => {
    const authority = captureApiAuthority()
    const preserved = new AbortController()
    setChatRequest({
      authority,
      requestID: "req_new_session",
      controller: preserved,
      preserveOnNavigate: true,
      target: { kind: "session", sessionID: "ses_new", directory: "C:/repos/project-b" },
    })
    retireChatRequestProjection()
    expect(preserved.signal.aborted).toBe(false)
    expect(messageStore.chatRequest).toBeNull()

    const normal = new AbortController()
    setChatRequest({
      authority,
      requestID: "req_normal",
      controller: normal,
      target: { kind: "session", sessionID: "ses_existing", directory: "C:/repos/project-b" },
    })
    retireChatRequestProjection()
    expect(normal.signal.aborted).toBe(true)
    expect(messageStore.chatRequest).toBeNull()
  })
})
