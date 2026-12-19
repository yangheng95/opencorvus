import { expect, test } from "bun:test"
import { browserDockOpenInput, browserDockScopeTransition } from "../src/utils/browser-dock"

const standalone = "dock_local"
const welcome = { sessionID: standalone, directory: "/project", authority: { revision: 1 } }
const chat = { ...welcome, sessionID: "ses_A", authority: { revision: 1 } }
const owned = { sessionID: standalone, ownedLiveSession: true }

test("the first conversation keeps the active standalone connection under the same project and authority", () => {
  expect(browserDockScopeTransition(welcome, chat, standalone, owned)).toBe("keep")
  expect(browserDockScopeTransition(chat, { ...chat }, standalone, owned)).toBe("keep")
  expect(
    browserDockScopeTransition(
      { ...welcome, directory: "C:\\Work\\Project" },
      { ...chat, directory: "c:/work/project/" },
      standalone,
      owned,
    ),
  ).toBe("keep")
})

test("a new scope retires pending opens, borrowed sessions and other owners", () => {
  expect(browserDockScopeTransition(welcome, chat, standalone, undefined)).toBe("disconnect")
  expect(browserDockScopeTransition(welcome, chat, standalone, { ...owned, ownedLiveSession: false })).toBe("disconnect")
  expect(browserDockScopeTransition(welcome, chat, standalone, { ...owned, sessionID: "dock_other" })).toBe("disconnect")
  expect(browserDockScopeTransition(welcome, { ...chat, directory: "/other" }, standalone, owned)).toBe("disconnect")
  expect(browserDockScopeTransition(welcome, { ...chat, authority: { revision: 2 } }, standalone, owned)).toBe("disconnect")
})

test("changing or clearing a conversation retires the browser, including one kept from Welcome", () => {
  for (const connection of [owned, { ...owned, sessionID: chat.sessionID }]) {
    expect(browserDockScopeTransition(chat, { ...chat, sessionID: "ses_B" }, standalone, connection)).toBe("disconnect")
    expect(browserDockScopeTransition(chat, welcome, standalone, connection)).toBe("disconnect")
  }
})

test("native browser opens carry just the requested tab or address and session options", () => {
  const base = { sessionID: standalone, mode: "extension" } as const
  const url = "https://example.org/"
  expect(browserDockOpenInput({ ...base, viewport: undefined, browserTabId: undefined })).toStrictEqual({ ...base, headless: true })
  expect(browserDockOpenInput({ ...base, browserTabId: 42 })).toStrictEqual({ ...base, headless: true, browserTabId: 42 })
  expect(browserDockOpenInput({ ...base, url })).toStrictEqual({ ...base, headless: true, url })
})

test("explicit device dimensions are forwarded unchanged in both live modes", () => {
  const viewport = { width: 390, height: 844 }
  for (const mode of ["isolated", "extension"] as const) {
    const options = { sessionID: chat.sessionID, mode, viewport }
    expect(browserDockOpenInput(options)).toStrictEqual({ ...options, headless: true })
  }
})
