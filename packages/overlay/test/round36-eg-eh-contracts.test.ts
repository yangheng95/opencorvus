import { describe, expect, test } from "bun:test"
import { mergeAutomationStatusReceipt } from "../src/components/settings/scheduled-automations/controller"
import { reconcileGallerySelectionAfterReload } from "../src/components/ArtifactSpace.gallery"
import { rowCommandHint, type PaletteLedgerRow } from "../src/components/CommandPalette.commands"
import { resolveVcsDiffOpenPath } from "../src/services/diff"
import { reconcileSubmittedCommandEcho } from "../src/services/terminal-command-capture"
import { prepareHtmlPreviewDocument } from "../src/utils/html-preview-theme"
import { projectDirectoryHints } from "../src/utils/project-directory"

describe("Round 36 Wave 190 (Slices EG–EH) pure logic contracts", () => {
  test("EG-02: mergeAutomationStatusReceipt preserves confirmed run summary across status receipt transitions", () => {
    const previous = {
      id: "atm_1",
      revisionId: "rev_1",
      status: "active",
      lastRun: 1_700_000_005_000,
      failureCount: 2,
      lastError: "Transient timeout",
    } as unknown as Parameters<typeof mergeAutomationStatusReceipt>[0]

    const pausedReceipt = {
      ...previous,
      revisionId: "rev_2",
      status: "paused",
      lastRun: null,
      failureCount: 0,
      lastError: null,
    } as unknown as Parameters<typeof mergeAutomationStatusReceipt>[1]

    const merged = mergeAutomationStatusReceipt(previous, pausedReceipt)
    expect(merged.status).toBe("paused")
    expect(merged.revisionId).toBe("rev_2")
    expect(merged.lastRun).toBe(1_700_000_005_000)
    expect(merged.failureCount).toBe(2)
    expect(merged.lastError).toBe("Transient timeout")
  })

  test("EG-05: Command Palette rowCommandHint leads with shortest distinguishing parent for same-name projects", () => {
    const dirA = "C:\\very\\long\\shared\\workspace\\root\\alpha\\Granite"
    const dirB = "C:\\very\\long\\shared\\workspace\\root\\beta\\Granite"
    const hints = projectDirectoryHints([
      { directory: dirA, name: "Granite" },
      { directory: dirB, name: "Granite" },
    ])
    const rowA: PaletteLedgerRow = {
      kind: "project",
      id: "prj_a",
      title: "Granite",
      directory: dirA,
      created: 1,
      updated: 2,
      pinned: false,
    }
    const rowB: PaletteLedgerRow = { ...rowA, id: "prj_b", directory: dirB }

    const hintA = rowCommandHint(rowA, hints)
    const hintB = rowCommandHint(rowB, hints)
    expect(hintA).toContain(" · alpha · ")
    expect(hintB).toContain(" · beta · ")
    expect(hintA.indexOf("alpha")).toBeLessThan(hintA.indexOf("C:\\very"))
    expect(hintB.indexOf("beta")).toBeLessThan(hintB.indexOf("C:\\very"))
  })

  test("EH-01: reconcileSubmittedCommandEcho strips wrapped and PSReadLine-repainted snippet command lines", () => {
    const cmd = 'Write-Output "EH delivery probe executed: LONG-VALUE-12345"'
    // Partial chunk waits until newline arrives.
    expect(reconcileSubmittedCommandEcho(cmd, 'Write-Output "EH delivery')).toEqual({ status: "waiting" })
    // Repainted PSReadLine line followed by real output strips only the echoed command line.
    const polluted =
      'Write-Output Restartedte-Output Restarted-Output "EH delivery probe executed: LONG-VALUE-12345"\nEH delivery probe executed: LONG-VALUE-12345\n'
    expect(reconcileSubmittedCommandEcho(cmd, polluted)).toEqual({
      status: "matched",
      remainder: "EH delivery probe executed: LONG-VALUE-12345\n",
    })
    // Exact command line echo strips cleanly.
    expect(reconcileSubmittedCommandEcho(cmd, `${cmd}\nOK\n`)).toEqual({
      status: "matched",
      remainder: "OK\n",
    })
  })

  test("EH-02: prepareHtmlPreviewDocument embeds in-document fragment scrolling handler for # links", () => {
    const doc = prepareHtmlPreviewDocument('<html><body><a href="#next">Next</a><h2 id="next">Section</h2></body></html>', "dark")
    expect(doc).toContain("function scrollToLocalFragment(rawFragment)")
    expect(doc).toContain('if (rawHref.startsWith("#"))')
    expect(doc).toContain("scrollToLocalFragment(rawHref.slice(1))")
  })

  test("EH-04: resolveVcsDiffOpenPath disables current-file reads for deleted entries unless recreated on disk", () => {
    expect(resolveVcsDiffOpenPath({ file: "deleted.txt", status: "deleted" }, "unstaged")).toBeUndefined()
    expect(resolveVcsDiffOpenPath({ file: "before.txt", status: "deleted" }, "staged", new Set())).toBeUndefined()
    expect(
      resolveVcsDiffOpenPath({ file: "recreated.txt", status: "deleted" }, "staged", new Set(["recreated.txt"])),
    ).toBe("recreated.txt")
    expect(resolveVcsDiffOpenPath({ file: "alpha.ts", status: "modified" }, "unstaged")).toBe("alpha.ts")
  })

  test("EH-06: reconcileGallerySelectionAfterReload selects neighbor or closes empty inspector for gallery items", () => {
    expect(
      reconcileGallerySelectionAfterReload({
        selectedID: "art_1",
        selectionOrigin: "gallery",
        previousIndex: 0,
        nextItems: [],
      }),
    ).toEqual({ action: "close_empty" })
    expect(
      reconcileGallerySelectionAfterReload({
        selectedID: "art_2",
        selectionOrigin: "gallery",
        previousIndex: 1,
        nextItems: [{ id: "art_1" }, { id: "art_3" }],
      }),
    ).toEqual({ action: "select", itemIndex: 1 })
    expect(
      reconcileGallerySelectionAfterReload({
        selectedID: "art_link",
        selectionOrigin: "direct",
        previousIndex: 0,
        nextItems: [],
      }),
    ).toEqual({ action: "keep" })
  })
})
