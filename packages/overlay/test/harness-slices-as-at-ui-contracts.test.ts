import { describe, expect, test } from "bun:test"
import { resolvePostDeleteFocusAutomationID } from "../src/components/settings/scheduled-automations/model"
import { resolveBrowserPreviewUrlActions } from "../src/services/right-dock-chat-bridge"

describe("Slices AS-AT selection and browser URL contracts", () => {
  test("AT-02: post-delete focus resolves to next surviving row, previous row, or empty fallback", () => {
    expect(resolvePostDeleteFocusAutomationID(["a", "b", "c"], "a", ["b", "c"])).toBe("b")
    expect(resolvePostDeleteFocusAutomationID(["a", "b", "c"], "b", ["a", "c"])).toBe("c")
    expect(resolvePostDeleteFocusAutomationID(["a", "b", "c"], "c", ["a", "b"])).toBe("b")
    expect(resolvePostDeleteFocusAutomationID(["a"], "a", [])).toBeUndefined()
    expect(resolvePostDeleteFocusAutomationID(["a", "b"], "missing", ["b"])).toBe("b")
  })

  test("AT-03: bookmark URL and chat payload follow the embedded page identity", () => {
    const alignedAdd = resolveBrowserPreviewUrlActions({
      url: "http://127.0.0.1:18524/",
      title: "Atlas Home",
      embedFrameDiverged: false,
      bookmarked: false,
    })
    expect(alignedAdd).toMatchObject({
      bookmarkUrl: "http://127.0.0.1:18524/",
      chatText: "[Atlas Home](http://127.0.0.1:18524/)",
    })

    const divergedAdd = resolveBrowserPreviewUrlActions({
      url: "http://127.0.0.1:18524/",
      bookmarkUrl: "http://127.0.0.1:18524/",
      title: "Atlas Home",
      embedFrameDiverged: true,
      bookmarked: false,
    })
    expect(divergedAdd).toMatchObject({
      bookmarkUrl: "http://127.0.0.1:18524/",
      chatText: "http://127.0.0.1:18524/",
    })
  })
})
