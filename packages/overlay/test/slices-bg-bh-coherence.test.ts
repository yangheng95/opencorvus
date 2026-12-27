import { describe, expect, test } from "bun:test"
import { missionSearchParts, type MissionRecord } from "../src/services/mission"
import { shouldRefreshProjectMemoryForRollouts } from "../src/services/project-memory"
import {
  HTML_PREVIEW_ESCAPE_MESSAGE,
  HTML_PREVIEW_RESTORE_MESSAGE,
  HTML_PREVIEW_STATE_MESSAGE,
  htmlPreviewSourceDigest,
  prepareHtmlPreviewDocument,
  previewEscapeRequested,
  previewStateSnapshot,
} from "../src/utils/html-preview-theme"
import { artifactHtmlPreviewState, setArtifactHtmlPreviewState } from "../src/store/conversation-ui"
import type { ApiAuthority } from "../src/services/api"

describe("Slices BG-BH overlay pure-logic coherence contracts", () => {
  test("BH-02: missionSearchParts retains dispatched Mission requestText after pendingPrompt is cleared", () => {
    const dispatchedMission: MissionRecord = {
      missionID: "draft-1234",
      sessionID: "ses_1234",
      title: "Service review",
      directory: "/tmp/project",
      created: 1,
      updated: 2,
      interruptible: false,
      productPillar: "work",
      boardLane: "backlog",
      pendingInteractions: 0,
      requestText: "Check April staffing and report capacity risks.",
      tasks: [],
      taskStats: { total: 0, running: 0, inactive: 0 },
    }
    const parts = missionSearchParts(dispatchedMission, "project")
    expect(parts).toContain("Check April staffing and report capacity risks.")
    expect(parts).toContain("Service review")
  })

  test("BH-03: shouldRefreshProjectMemoryForRollouts detects header/list rolloutCount disagreements", () => {
    // Filtered search found 1 summary while header still reports 0 summaries.
    expect(shouldRefreshProjectMemoryForRollouts({ rolloutCount: 0 }, "Atlas", 1, 100)).toBe(true)
    // Unfiltered list returned 1 summary while header reports 0.
    expect(shouldRefreshProjectMemoryForRollouts({ rolloutCount: 0 }, "", 1, 100)).toBe(true)
    // Unfiltered list dropped to 0 after deletion while header still reports 1.
    expect(shouldRefreshProjectMemoryForRollouts({ rolloutCount: 1 }, "", 0, 100)).toBe(true)
    // Filtered search returning fewer items than total is expected and requires no refresh.
    expect(shouldRefreshProjectMemoryForRollouts({ rolloutCount: 3 }, "Atlas", 1, 100)).toBe(false)
    // Unfiltered list matching header count requires no refresh.
    expect(shouldRefreshProjectMemoryForRollouts({ rolloutCount: 2 }, "", 2, 100)).toBe(false)
    // Missing document requires no background refresh.
    expect(shouldRefreshProjectMemoryForRollouts(undefined, "", 1, 100)).toBe(false)
  })

  test("BH-05 & BH-06: prepareHtmlPreviewDocument injects Escape & state bridge for fixed and adaptive documents", () => {
    const fixedHtml = "<!doctype html><html><head><title>Sales</title></head><body><input placeholder='Add a comment'></body></html>"
    const preparedFixed = prepareHtmlPreviewDocument(fixedHtml, "light")
    expect(preparedFixed).toContain(HTML_PREVIEW_ESCAPE_MESSAGE)
    expect(preparedFixed).toContain(HTML_PREVIEW_STATE_MESSAGE)
    expect(preparedFixed).toContain(HTML_PREVIEW_RESTORE_MESSAGE)
    expect(preparedFixed).toContain("Content-Security-Policy")

    const adaptiveHtml = '<!doctype html><html><head><meta name="color-scheme" content="light dark"></head><body><details><summary>Details</summary></details></body></html>'
    const preparedAdaptive = prepareHtmlPreviewDocument(adaptiveHtml, "dark")
    expect(preparedAdaptive).toContain("color-scheme:dark !important;")
    expect(preparedAdaptive).toContain(HTML_PREVIEW_ESCAPE_MESSAGE)
    expect(preparedAdaptive).toContain(HTML_PREVIEW_STATE_MESSAGE)
  })

  test("BH-05 & BH-06: preview message validators verify exact frameWindow ownership and sanitize payloads", () => {
    const frameWindow = { id: "frame-1" }
    const otherWindow = { id: "frame-2" }

    expect(previewEscapeRequested({ source: frameWindow, data: { type: HTML_PREVIEW_ESCAPE_MESSAGE } }, frameWindow)).toBe(true)
    expect(previewEscapeRequested({ source: otherWindow, data: { type: HTML_PREVIEW_ESCAPE_MESSAGE } }, frameWindow)).toBe(false)

    const snapshot = previewStateSnapshot(
      {
        source: frameWindow,
        data: {
          type: HTML_PREVIEW_STATE_MESSAGE,
          state: {
            controls: [
              { key: "input:0:note:", tag: "input", value: "Check East 54% before release" },
              { key: "details:1::", tag: "details", open: true },
              { key: "select:2::", tag: "select", selectedIndices: [1] },
            ],
            scrollX: 0,
            scrollY: 120,
          },
        },
      },
      frameWindow,
    )
    expect(snapshot).toEqual({
      controls: [
        { key: "input:0:note:", tag: "input", value: "Check East 54% before release" },
        { key: "details:1::", tag: "details", open: true },
        { key: "select:2::", tag: "select", selectedIndices: [1] },
      ],
      scrollX: 0,
      scrollY: 120,
    })
    expect(
      previewStateSnapshot(
        { source: otherWindow, data: { type: HTML_PREVIEW_STATE_MESSAGE, state: { controls: [] } } },
        frameWindow,
      ),
    ).toBeUndefined()
  })

  test("BH-05: artifactHtmlPreviewState preserves state across remounts for identical source digest and resets on source change", () => {
    const authority = { revision: 42 } as ApiAuthority
    const otherAuthority = { revision: 43 } as ApiAuthority
    const htmlV1 = "<html><body><input id='note' /></body></html>"
    const htmlV2 = "<html><body><input id='note' /><p>Updated</p></body></html>"
    const digestV1 = htmlPreviewSourceDigest(htmlV1)
    const digestV2 = htmlPreviewSourceDigest(htmlV2)
    expect(digestV1).not.toBe(digestV2)

    const savedState = {
      controls: [{ key: "input:0:note:", tag: "input" as const, value: "Check East 54% before release" }],
      scrollX: 0,
      scrollY: 24,
    }
    setArtifactHtmlPreviewState("art-html-1", digestV1, savedState, authority)
    expect(artifactHtmlPreviewState("art-html-1", digestV1, authority)).toEqual(savedState)
    expect(artifactHtmlPreviewState("art-html-1", digestV2, authority)).toBeUndefined()
    expect(artifactHtmlPreviewState("art-html-1", digestV1, otherAuthority)).toBeUndefined()
  })
})
