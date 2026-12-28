import { describe, expect, test } from "bun:test"
import {
  diffVersionRequestKey,
  resolveVersionReaderState,
} from "../src/components/diff-version-source"
import {
  DIFF_ARTIFACT_STACKED_MAX_WIDTH_PX,
  resolveDiffArtifactLayoutMode,
} from "../src/components/interactive-artifact/diff-layout"
import {
  classifyTableColumn,
  computeTableColumnRoles,
  longestWhitespaceToken,
} from "../src/components/interactive-artifact/table-column-layout"

describe("Slices CL overlay pure UI contract helpers", () => {
  test("CL-01: version reader requires verified full sides for Git diffs and rejects stale or unavailable loads", () => {
    const key = diffVersionRequestKey({
      directory: "/repo/nimbus-ops",
      mode: "staged",
      file: "src/scheduler.ts",
      patch: "@@ -6,7 +6,7 @@",
    })

    const loadingState = resolveVersionReaderState({
      requiresFullLoad: true,
      requestKey: key,
      loadState: { status: "loading", requestKey: key },
      fallbackBefore: "14-line hunk",
      fallbackAfter: "14-line hunk",
      side: "after",
    })
    expect(loadingState.loading).toBe(true)
    expect(loadingState.canDownload).toBe(false)
    expect(loadingState.canSearch).toBe(false)
    expect(loadingState.text).toBe("")

    const readyState = resolveVersionReaderState({
      requiresFullLoad: true,
      requestKey: key,
      loadState: {
        status: "ready",
        requestKey: key,
        sides: { before: "full original 92 lines", after: "full modified 92 lines" },
      },
      fallbackBefore: "14-line hunk",
      fallbackAfter: "14-line hunk",
      side: "after",
    })
    expect(readyState.ready).toBe(true)
    expect(readyState.canDownload).toBe(true)
    expect(readyState.canSearch).toBe(true)
    expect(readyState.text).toBe("full modified 92 lines")

    const staleKey = diffVersionRequestKey({
      directory: "/repo/nimbus-ops",
      mode: "staged",
      file: "src/scheduler.ts",
      patch: "@@ -1,92 +1,92 @@ changed",
    })
    const staleState = resolveVersionReaderState({
      requiresFullLoad: true,
      requestKey: staleKey,
      loadState: {
        status: "ready",
        requestKey: key,
        sides: { before: "old original", after: "old modified" },
      },
      fallbackBefore: "14-line hunk",
      fallbackAfter: "14-line hunk",
      side: "before",
    })
    expect(staleState.loading).toBe(true)
    expect(staleState.canDownload).toBe(false)

    const unavailableState = resolveVersionReaderState({
      requiresFullLoad: true,
      requestKey: key,
      loadState: { status: "unavailable", requestKey: key },
      fallbackBefore: "14-line hunk",
      fallbackAfter: "14-line hunk",
      side: "before",
    })
    expect(unavailableState.unavailable).toBe(true)
    expect(unavailableState.canDownload).toBe(false)
    expect(unavailableState.text).toBe("")

    const nonGitState = resolveVersionReaderState({
      requiresFullLoad: false,
      requestKey: "",
      loadState: { status: "idle" },
      fallbackBefore: "complete before",
      fallbackAfter: "complete after",
      side: "before",
    })
    expect(nonGitState.ready).toBe(true)
    expect(nonGitState.canDownload).toBe(true)
    expect(nonGitState.text).toBe("complete before")
  })

  test("CL-04: DiffArtifact layout threshold switches cleanly between stacked and side-by-side", () => {
    expect(DIFF_ARTIFACT_STACKED_MAX_WIDTH_PX).toBe(520)
    expect(resolveDiffArtifactLayoutMode(388)).toBe("stacked")
    expect(resolveDiffArtifactLayoutMode(520)).toBe("stacked")
    expect(resolveDiffArtifactLayoutMode(521)).toBe("side-by-side")
    expect(resolveDiffArtifactLayoutMode(1120)).toBe("side-by-side")
  })

  test("CL-05: table column budgeting separates continuous long tokens from multi-word prose without hardcoded column names", () => {
    expect(longestWhitespaceToken("https://edge.nimbus.internal/east-2/cache/west/b")).toBe(48)
    expect(longestWhitespaceToken("Cache hit ratio is slightly below seasonal target")).toBe(8)

    const roles = computeTableColumnRoles(
      ["colA", "colB", "colC", "colD"],
      [
        {
          colA: "West",
          colB: 29,
          colC: "https://edge.nimbus.internal/east-2/cache/west/b",
          colD: "Cache hit ratio is slightly below the seasonal target, so the team plans to add two more memory nodes.",
        },
        {
          colA: "East",
          colB: 42,
          colC: "https://edge.nimbus.internal/west-1/ingress/edge/a",
          colD: "Routing tables were rebuilt last week and latency dropped across all canary zones.",
        },
      ],
    )
    expect(roles).toEqual({
      colA: "compact",
      colB: "compact",
      colC: "token",
      colD: "prose",
    })

    expect(classifyTableColumn(["short", "value"]).role).toBe("compact")
  })
})
