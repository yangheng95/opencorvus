import { describe, expect, test } from "bun:test"
import { isWorkspaceSearchHistoryKeyForDirectory } from "../src/services/workspace-search"
import { initialSelectionWorkspaceLocation } from "../src/services/workspace-location"
import {
  bumpDetectedPortPaneEpoch,
  clearDetectedPortsForTerminal,
  detectedPortsForDirectory,
  dismissDetectedPort,
  recordDetectedPorts,
  releaseDetectedPortPaneState,
} from "../src/services/detected-ports"
import { shouldReprobeBrowserTabOnReopen } from "../src/services/browser-preview"
import { resolveBrowserPreviewUrlActions } from "../src/services/right-dock-chat-bridge"

describe("Round 13 coherence contracts (R13-01..R13-05)", () => {
  test("R13-01: workspace search history matcher identifies all authority revisions for a deleted directory", () => {
    const target = {
      origin: "http://127.0.0.1:17886",
      pathname: "/",
      principal: "local",
      directoryKey: "c:/work/non-git-ay",
    }
    const rev1Key = JSON.stringify([
      "opencorvus.workspaceSearch.history",
      target.origin,
      target.pathname,
      target.principal,
      1,
      target.directoryKey,
    ])
    const rev4Key = JSON.stringify([
      "opencorvus.workspaceSearch.history",
      target.origin,
      target.pathname,
      target.principal,
      4,
      target.directoryKey,
    ])
    const otherDirKey = JSON.stringify([
      "opencorvus.workspaceSearch.history",
      target.origin,
      target.pathname,
      target.principal,
      1,
      "c:/work/repo-aw",
    ])
    expect(isWorkspaceSearchHistoryKeyForDirectory(rev1Key, target)).toBe(true)
    expect(isWorkspaceSearchHistoryKeyForDirectory(rev4Key, target)).toBe(true)
    expect(isWorkspaceSearchHistoryKeyForDirectory(otherDirKey, target)).toBe(false)
    expect(isWorkspaceSearchHistoryKeyForDirectory("not-json", target)).toBe(false)
  })

  test("R13-02: initialSelectionWorkspaceLocation builds immediate refresh-safe URL locations for conversations, missions, and tasks", () => {
    expect(
      initialSelectionWorkspaceLocation({
        kind: "session",
        id: "ses_ay_1",
        directory: "C:\\work\\non-git-ay",
        sessionKind: "conversation",
        experience: "chat",
      }),
    ).toEqual({
      kind: "conversation",
      sessionID: "ses_ay_1",
      directory: "C:\\work\\non-git-ay",
      experience: "chat",
    })
    expect(
      initialSelectionWorkspaceLocation({
        kind: "session",
        id: "ses_m_1",
        directory: "C:\\work\\repo-aw",
        sessionKind: "mission",
      }),
    ).toEqual({
      kind: "mission",
      sessionID: "ses_m_1",
      directory: "C:\\work\\repo-aw",
    })
    expect(initialSelectionWorkspaceLocation({ kind: "task", id: "tsk_1" })).toEqual({
      kind: "task",
      taskID: "tsk_1",
    })
  })

  test("R13-03: dismissed terminal port stays dismissed across resize/replay re-scans until a new command advances the pane epoch", () => {
    const dir = "C:\\work\\repo-aw-r13"
    const tabID = "term-r13-port"
    const server = { host: "127.0.0.1", port: 17891, protocol: "http" as const, url: "http://127.0.0.1:17891" }
    releaseDetectedPortPaneState(tabID)
    clearDetectedPortsForTerminal(tabID)

    recordDetectedPorts({ directory: dir, terminalTabID: tabID, terminalTitle: "PowerShell", servers: [server] })
    expect(detectedPortsForDirectory(dir)).toHaveLength(1)

    const portKey = detectedPortsForDirectory(dir)[0]!.key
    dismissDetectedPort(dir, portKey)
    expect(detectedPortsForDirectory(dir)).toHaveLength(0)

    // Same epoch ConPTY resize repaint or cursor:0 replay stays suppressed
    recordDetectedPorts({ directory: dir, terminalTabID: tabID, terminalTitle: "PowerShell", servers: [server] })
    expect(detectedPortsForDirectory(dir)).toHaveLength(0)

    // Advancing pane epoch on a new command allows a genuine server restart to re-detect the port
    bumpDetectedPortPaneEpoch(tabID, 0)
    recordDetectedPorts({ directory: dir, terminalTabID: tabID, terminalTitle: "PowerShell", servers: [server] })
    expect(detectedPortsForDirectory(dir)).toHaveLength(1)

    clearDetectedPortsForTerminal(tabID)
    releaseDetectedPortPaneState(tabID)
  })

  test("R13-04: reopening an existing browser tab re-probes only failed web cards and preserves healthy live iframes", () => {
    expect(
      shouldReprobeBrowserTabOnReopen({
        webEmbedHostMode: true,
        isLive: false,
        probe: { embeddable: false, blockReason: "unreachable" },
      }),
    ).toBe(true)
    expect(
      shouldReprobeBrowserTabOnReopen({
        webEmbedHostMode: true,
        isLive: false,
        probe: { embeddable: true },
      }),
    ).toBe(false)
    expect(
      shouldReprobeBrowserTabOnReopen({
        webEmbedHostMode: true,
        isLive: true,
        probe: { embeddable: false, blockReason: "unreachable" },
      }),
    ).toBe(false)
  })

  test("R13-05: browser chat payloads use the page title only for synchronized frames", () => {
    const synced = resolveBrowserPreviewUrlActions({
      url: "http://127.0.0.1:17891/page2",
      title: "Orion Page 2",
      embedFrameDiverged: false,
    })
    expect(synced.chatText).toBe("[Orion Page 2](http://127.0.0.1:17891/page2)")

    const diverged = resolveBrowserPreviewUrlActions({
      url: "http://127.0.0.1:17891/",
      title: "Orion R13 Preview",
      embedFrameDiverged: true,
    })
    expect(diverged.chatText).toBe("http://127.0.0.1:17891/")
  })
})
