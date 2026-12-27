import { expect, test } from "bun:test"
import {
  browserDockOpenInput,
  browserDockScopeTransition,
  resolveDockTargetMode,
  resolveLiveDockStage,
} from "../src/utils/browser-dock"

const welcome = { sessionID: "", directory: "/project", authority: { revision: 1 } }
const chat = { ...welcome, sessionID: "ses_A", authority: { revision: 1 } }
const owned = { sessionID: chat.sessionID, ownedLiveSession: true }

test("creating a canonical conversation from Welcome keeps the live browser bound to it under the same project and authority", () => {
  expect(browserDockScopeTransition(welcome, chat, chat.sessionID, undefined)).toBe("keep")
  expect(browserDockScopeTransition(welcome, chat, undefined, owned)).toBe("keep")
  expect(browserDockScopeTransition(chat, { ...chat }, undefined, owned)).toBe("keep")
  expect(
    browserDockScopeTransition(
      { ...welcome, directory: "C:\\Work\\Project" },
      { ...chat, directory: "c:/work/project/" },
      chat.sessionID,
      owned,
    ),
  ).toBe("keep")
})

test("a new scope retires unrelated opens, borrowed sessions and other owners", () => {
  expect(browserDockScopeTransition(welcome, chat, undefined, undefined)).toBe("disconnect")
  expect(browserDockScopeTransition(welcome, chat, undefined, { ...owned, ownedLiveSession: false })).toBe("disconnect")
  expect(browserDockScopeTransition(welcome, chat, "ses_other", { ...owned, sessionID: "ses_other" })).toBe("disconnect")
  expect(browserDockScopeTransition(welcome, { ...chat, directory: "/other" }, chat.sessionID, owned)).toBe("disconnect")
  expect(browserDockScopeTransition(welcome, { ...chat, authority: { revision: 2 } }, chat.sessionID, owned)).toBe("disconnect")
})

test("changing or clearing a conversation retires the browser, including one kept from Welcome", () => {
  for (const connection of [owned, { ...owned, sessionID: chat.sessionID }]) {
    expect(browserDockScopeTransition(chat, { ...chat, sessionID: "ses_B" }, undefined, connection)).toBe("disconnect")
    expect(browserDockScopeTransition(chat, welcome, undefined, connection)).toBe("disconnect")
  }
})

test("native browser opens carry just the requested tab or address and session options", () => {
  const base = { sessionID: chat.sessionID, mode: "extension" } as const
  const url = "https://example.org/"
  expect(browserDockOpenInput({ ...base, viewport: undefined, browserTabId: undefined })).toStrictEqual({ ...base })
  expect(browserDockOpenInput({ ...base, browserTabId: 42 })).toStrictEqual({ ...base, browserTabId: 42 })
  expect(browserDockOpenInput({ ...base, url })).toStrictEqual({ ...base, url })
})

test("explicit device dimensions are forwarded unchanged in all live modes", () => {
  const viewport = { width: 390, height: 844 }
  for (const mode of ["isolated", "extension", "remote_debugging"] as const) {
    const options = { sessionID: chat.sessionID, mode, viewport }
    expect(browserDockOpenInput(options)).toStrictEqual({ ...options })
  }
})

test("resolveDockTargetMode routes real browser dynamically to the ready transport without dead-locking", () => {
  expect(
    resolveDockTargetMode({
      bucket: "isolated",
      configuredMode: "remote_debugging",
      nativeRemoteReady: true,
      extensionConnected: true,
    }),
  ).toBe("isolated")

  // Real bucket defaults to native remote_debugging when detected, even if config is still isolated.
  expect(
    resolveDockTargetMode({
      bucket: "real",
      configuredMode: "isolated",
      nativeRemoteReady: true,
      extensionConnected: false,
    }),
  ).toBe("remote_debugging")

  // Real bucket automatically routes to extension when extension is connected and native is unavailable.
  expect(
    resolveDockTargetMode({
      bucket: "real",
      configuredMode: "isolated",
      nativeRemoteReady: false,
      extensionConnected: true,
    }),
  ).toBe("extension")

  // Explicit preferred transport wins when ready; falls back to the ready transport if unready.
  expect(
    resolveDockTargetMode({
      bucket: "real",
      configuredMode: "remote_debugging",
      preferredReal: "extension",
      nativeRemoteReady: true,
      extensionConnected: true,
    }),
  ).toBe("extension")
  expect(
    resolveDockTargetMode({
      bucket: "real",
      configuredMode: "isolated",
      preferredReal: "extension",
      nativeRemoteReady: true,
      extensionConnected: false,
    }),
  ).toBe("remote_debugging")
})

test("resolveLiveDockStage enforces strict display priority: live > connecting > error > setup/empty", () => {
  expect(resolveLiveDockStage({ hasState: true, opening: true, hasError: true, bucket: "real" })).toBe("live")
  expect(resolveLiveDockStage({ hasState: false, opening: true, hasError: true, bucket: "real" })).toBe("live-connecting")
  expect(resolveLiveDockStage({ hasState: false, opening: false, hasError: true, bucket: "real" })).toBe("live-error")
  expect(resolveLiveDockStage({ hasState: false, opening: false, hasError: true, bucket: "isolated" })).toBe("live-error")
  expect(resolveLiveDockStage({ hasState: false, opening: false, hasError: false, bucket: "real" })).toBe("extension")
  expect(resolveLiveDockStage({ hasState: false, opening: false, hasError: false, bucket: "isolated" })).toBe("empty")
})
