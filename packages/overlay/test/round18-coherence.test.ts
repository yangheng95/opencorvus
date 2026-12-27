import { describe, expect, test } from "bun:test"
import { isCodeEditorHoverEligible } from "../src/utils/code-editor-hover"
import { isPresentationKeyboardActive, togglePresentationFullscreen } from "../src/utils/presentation-fullscreen"
import { computeTableAppendRevealState } from "../src/utils/table-navigation"
import { resolveWorkspaceInitialFocus } from "../src/utils/top-layer"
import {
  workspaceLocationFromSearch,
  workspaceLocationHref,
  WorkspaceLocationError,
} from "../src/services/workspace-location"

describe("Round 18 coherence contracts", () => {
  test("R18-01: computeTableAppendRevealState clears filter/sort and lands on the appended row's page", () => {
    expect(computeTableAppendRevealState({ nextRowCount: 7, pageSize: 50 })).toEqual({
      query: "",
      tableSorting: [],
      tablePageIndex: 0,
    })
    expect(computeTableAppendRevealState({ nextRowCount: 50, pageSize: 50 })).toEqual({
      query: "",
      tableSorting: [],
      tablePageIndex: 0,
    })
    expect(computeTableAppendRevealState({ nextRowCount: 51, pageSize: 50 })).toEqual({
      query: "",
      tableSorting: [],
      tablePageIndex: 1,
    })
    expect(computeTableAppendRevealState({ nextRowCount: 0, pageSize: 0 })).toEqual({
      query: "",
      tableSorting: [],
      tablePageIndex: 0,
    })
  })

  test("R18-03: isCodeEditorHoverEligible allows only connected, visible, unobstructed editors", () => {
    const visible = {
      connected: true,
      hiddenOrInertAncestor: false,
      hasLayoutBox: true,
      blockingModalOpen: false,
      documentHidden: false,
    }
    expect(isCodeEditorHoverEligible(visible)).toBe(true)
    expect(isCodeEditorHoverEligible({ ...visible, connected: false })).toBe(false)
    expect(isCodeEditorHoverEligible({ ...visible, hiddenOrInertAncestor: true })).toBe(false)
    expect(isCodeEditorHoverEligible({ ...visible, hasLayoutBox: false })).toBe(false)
    expect(isCodeEditorHoverEligible({ ...visible, blockingModalOpen: true })).toBe(false)
    expect(isCodeEditorHoverEligible({ ...visible, documentHidden: true })).toBe(false)
  })

  test("R18-04: Artifact Space URL round-trips all filters, sort, and layout while keeping defaults compact", () => {
    const full = {
      kind: "space" as const,
      directory: "/repo/bq",
      category: "presentation" as const,
      ownerKind: "chat" as const,
      pinnedOnly: true,
      includeArchived: true,
      includeForkCopies: true,
      sort: "name" as const,
      layout: "list" as const,
      entryID: "ia:s1:a1",
      search: "Architecture",
    }
    const href = workspaceLocationHref(full, "http://127.0.0.1:17897/ui/")
    const url = new URL(href)
    expect(url.searchParams.get("surface")).toBe("space")
    expect(url.searchParams.get("owner")).toBe("chat")
    expect(url.searchParams.get("pinned")).toBe("1")
    expect(url.searchParams.get("archived")).toBe("1")
    expect(url.searchParams.get("forks")).toBe("1")
    expect(url.searchParams.get("sort")).toBe("name")
    expect(url.searchParams.get("layout")).toBe("list")
    expect(workspaceLocationFromSearch(url.search)).toEqual(full)

    const defaultHref = workspaceLocationHref(
      {
        kind: "space",
        sort: "newest",
        layout: "grid",
        pinnedOnly: false,
        includeArchived: false,
        includeForkCopies: false,
      },
      "http://127.0.0.1:17897/ui/",
    )
    expect(new URL(defaultHref).search).toBe("?surface=space")
    expect(workspaceLocationFromSearch("?surface=space&sort=newest&layout=grid&pinned=0")).toEqual({
      kind: "space",
    })
  })

  test("R18-04: invalid Artifact Space filter/layout/sort parameters or cross-surface leakage throw WorkspaceLocationError", () => {
    expect(() => workspaceLocationFromSearch("?surface=space&owner=bogus")).toThrow(WorkspaceLocationError)
    expect(() => workspaceLocationFromSearch("?surface=space&sort=random")).toThrow(WorkspaceLocationError)
    expect(() => workspaceLocationFromSearch("?surface=space&layout=masonry")).toThrow(WorkspaceLocationError)
    expect(() => workspaceLocationFromSearch("?surface=space&pinned=yes")).toThrow(WorkspaceLocationError)
    expect(() => workspaceLocationFromSearch("?surface=mission-board&pinned=1")).toThrow(WorkspaceLocationError)
    expect(() => workspaceLocationFromSearch("?layout=list")).toThrow(WorkspaceLocationError)
  })

  test("R18-05: resolveWorkspaceInitialFocus prioritizes a declared visible keyboard surface over header controls", () => {
    const closeButton = {
      closest: () => null,
      matches: () => false,
      getClientRects: () => [{ width: 32, height: 32 }],
      contains: (node: unknown) => node === closeButton,
    } as unknown as HTMLElement
    const deckHost = {
      closest: () => null,
      matches: () => false,
      getClientRects: () => [{ width: 960, height: 540 }],
      contains: (node: unknown) => node === deckHost,
    } as unknown as HTMLElement
    const container = {
      contains: (node: unknown) => node === closeButton || node === deckHost,
      querySelectorAll: (selector: string) =>
        selector === "[data-workspace-initial-focus]" ? [deckHost] : [closeButton, deckHost],
    } as unknown as HTMLElement

    // Clicking Expand leaves focus on the reused Close button inside the container;
    // resolving initial focus must move focus to the declared keyboard surface.
    expect(resolveWorkspaceInitialFocus(container, closeButton)).toBe(deckHost)
    // Already focused inside the declared keyboard surface: keep current focus.
    expect(resolveWorkspaceInitialFocus(container, deckHost)).toBeUndefined()

    // Reveal.configure() resets revealFocused across responsive width transitions
    // (such as expanding from a narrow inspector pane), while DOM focus stays on
    // the connected deck host.
    expect(
      isPresentationKeyboardActive({ revealFocused: false, hostConnected: true, activeInsideHost: true }),
    ).toBe(true)
    expect(
      isPresentationKeyboardActive({ revealFocused: true, hostConnected: true, activeInsideHost: false }),
    ).toBe(true)
    expect(
      isPresentationKeyboardActive({ revealFocused: false, hostConnected: true, activeInsideHost: false }),
    ).toBe(false)
    expect(
      isPresentationKeyboardActive({ revealFocused: false, hostConnected: false, activeInsideHost: true }),
    ).toBe(false)
  })

  test("R18-06: togglePresentationFullscreen enters, exits, and catches permission rejections cleanly", async () => {
    let entered = false
    const grantedHost = {
      requestFullscreen: async () => {
        entered = true
      },
    }
    const enterResult = await togglePresentationFullscreen(grantedHost, { fullscreenElement: null })
    expect(enterResult).toEqual({ ok: true, state: "entered" })
    expect(entered).toBe(true)

    let exited = false
    const exitResult = await togglePresentationFullscreen(grantedHost, {
      fullscreenElement: {} as Element,
      exitFullscreen: async () => {
        exited = true
      },
    })
    expect(exitResult).toEqual({ ok: true, state: "exited" })
    expect(exited).toBe(true)

    const deniedError = new TypeError("not granted")
    const deniedResult = await togglePresentationFullscreen(
      {
        requestFullscreen: () => Promise.reject(deniedError),
      },
      { fullscreenElement: null },
    )
    expect(deniedResult).toEqual({ ok: false, cause: deniedError })

    const unavailableResult = await togglePresentationFullscreen({}, { fullscreenElement: null })
    expect(unavailableResult.ok).toBe(false)
  })
})
