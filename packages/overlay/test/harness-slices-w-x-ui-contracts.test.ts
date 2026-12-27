import { describe, expect, test } from "bun:test"
import { BlobReader, BlobWriter, ZipWriter } from "@zip.js/zip.js"
import { computeSelectionToolbarBottomOffset } from "../src/utils/document-selection"
import { computeScrollRevealTop, resolveTablePostCommitTarget } from "../src/utils/table-navigation"
import { formatDocumentContextForChat } from "../src/services/right-dock-chat-bridge"
import { readZipDirectory } from "../src/services/zip-archive"
import { setLocale, t } from "../src/utils/i18n"

describe("Slices W-X overlay pure-logic contracts (X-02, X-03, X-05, X-06, X-07)", () => {
  test("X-02: computeScrollRevealTop reveals off-viewport rows below bottom or behind sticky header", () => {
    // Row sorted below scroll viewport (y=629..661 in a 300px viewport at scrollTop=0)
    expect(
      computeScrollRevealTop({
        scrollTop: 0,
        clientHeight: 300,
        stickyHeaderHeight: 36,
        itemTop: 420,
        itemBottom: 452,
      }),
    ).toBe(156)

    // Row hidden behind sticky header when scrolling up
    expect(
      computeScrollRevealTop({
        scrollTop: 200,
        clientHeight: 300,
        stickyHeaderHeight: 36,
        itemTop: 210,
        itemBottom: 242,
      }),
    ).toBe(170)

    // Already comfortably visible row stays stationary
    expect(
      computeScrollRevealTop({
        scrollTop: 100,
        clientHeight: 300,
        stickyHeaderHeight: 36,
        itemTop: 180,
        itemBottom: 212,
      }),
    ).toBe(100)
  })

  test("X-05: resolveTablePostCommitTarget advances on Tab, reverses on Shift+Tab, and retains record on Enter/Escape", () => {
    const cells = [
      { sourceRecord: "1", column: "1" },
      { sourceRecord: "1", column: "2" },
      { sourceRecord: "1", column: "3" },
      { sourceRecord: "2", column: "1" },
    ]
    const middle = { sourceRecord: "1", column: "2" }
    expect(resolveTablePostCommitTarget(cells, middle, "tab")).toEqual({ sourceRecord: "1", column: "3" })
    expect(resolveTablePostCommitTarget(cells, middle, "shift_tab")).toEqual({ sourceRecord: "1", column: "1" })
    expect(resolveTablePostCommitTarget(cells, middle, "enter")).toEqual(middle)
    expect(resolveTablePostCommitTarget(cells, middle, "escape")).toEqual(middle)
    // Clamped at table boundaries
    expect(resolveTablePostCommitTarget(cells, cells[0]!, "shift_tab")).toEqual(cells[0])
    expect(resolveTablePostCommitTarget(cells, cells[3]!, "tab")).toEqual(cells[3])
  })

  test("X-03: computeSelectionToolbarBottomOffset lifts toolbar above bottom-edge selection while preserving base inset", () => {
    // Selection near PDF page footer (y=611..625 in container y=200..654) overlaps default bottom pill
    const lifted = computeSelectionToolbarBottomOffset({
      container: { top: 200, bottom: 654 },
      selection: { top: 611, bottom: 625 },
      toolbarHeight: 36,
      baseBottomOffset: 0,
      gap: 12,
      clearance: 8,
    })
    // Bar bottom = 654 - 12 - lifted = 603 <= 611 - 8 (clears selection completely)
    expect(lifted).toBe(39)
    expect(654 - 12 - lifted).toBeLessThanOrEqual(611 - 8)

    // Selection in upper half leaves toolbar at base offset (preserving Excel sheet-tab inset)
    expect(
      computeSelectionToolbarBottomOffset({
        container: { top: 200, bottom: 654 },
        selection: { top: 260, bottom: 280 },
        toolbarHeight: 36,
        baseBottomOffset: 32,
        gap: 12,
        clearance: 8,
      }),
    ).toBe(32)
  })

  test("X-06: readZipDirectory aligns declared directory count with entries while tracking inferred folder paths", async () => {
    const writer = new ZipWriter(new BlobWriter(), { level: 0 })
    await writer.add("records/notes.txt", new BlobReader(new Blob(["hello"])), { useWebWorkers: false })
    await writer.add("records/data/results.json", new BlobReader(new Blob(["{}"])), { useWebWorkers: false })
    await writer.add("records/data/diagram.png", new BlobReader(new Blob([new Uint8Array([1, 2, 3])])), {
      useWebWorkers: false,
    })
    await writer.add("empty/", new BlobReader(new Blob([])), { directory: true, useWebWorkers: false })
    const dir = await readZipDirectory(await writer.close(), new AbortController().signal)
    expect(dir.files).toBe(3)
    expect(dir.directories).toBe(1)
    expect(dir.files + dir.directories).toBe(dir.entries.length)
    expect(dir.logicalDirectories).toBe(3)
  })

  test("X-07: formatDocumentContextForChat uses singular Page/Slide/Line for single units and plural for ranges", async () => {
    await setLocale("en-US")
    expect(
      formatDocumentContextForChat(
        { kind: "pdf", name: "report.pdf", pages: [{ page: 2, text: "Horizon" }] },
        "",
        t,
        "en-US",
      ),
    ).toBe("report.pdf · Page 2\n```text\nHorizon\n```")

    expect(
      formatDocumentContextForChat(
        {
          kind: "pdf",
          name: "report.pdf",
          pages: [
            { page: 2, text: "First" },
            { page: 3, text: "Second" },
          ],
        },
        "",
        t,
        "en-US",
      ),
    ).toBe("report.pdf · Pages 2, 3\n```text\nPage 2\nFirst\n\nPage 3\nSecond\n```")

    expect(
      formatDocumentContextForChat({ kind: "docx", name: "brief.docx", pages: [4], text: "Body" }, "", t, "en-US"),
    ).toBe("brief.docx · Page 4\n```text\nBody\n```")

    expect(
      formatDocumentContextForChat({ kind: "pptx", name: "deck.pptx", pages: [1], text: "Intro" }, "", t, "en-US"),
    ).toBe("deck.pptx · Slide 1\n```text\nIntro\n```")

    expect(
      formatDocumentContextForChat(
        { kind: "markdown", name: "guide.md", lines: [12, 12], text: "Single line" },
        "",
        t,
        "en-US",
      ),
    ).toBe("guide.md · Line 12\n```text\nSingle line\n```")

    expect(
      formatDocumentContextForChat(
        { kind: "markdown", name: "guide.md", lines: [12, 15], text: "Multi line" },
        "",
        t,
        "en-US",
      ),
    ).toBe("guide.md · Lines 12–15\n```text\nMulti line\n```")
  })
})
