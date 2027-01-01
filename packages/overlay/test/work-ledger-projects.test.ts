import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { expect, test } from "bun:test"
import {
  retireWorkLedgerProjection,
  promotedLauncherDirectory,
  setWorkLedgerRuntimeRows,
  workLedgerProject,
  workLedgerProjectDirectories,
  workLedgerProjects,
  type WorkLedgerChatRow,
  type WorkLedgerProjectRow,
} from "../src/services/work-ledger"

test("a converted project launcher follows the original project among same-titled rows", () => {
  const source: WorkLedgerProjectRow = {
    kind: "project", id: "book-fair", created: 17, updated: 20, pinned: false,
    title: "Supplies", directory: "C:/projects/2027/01/01/a71f3f69-5545-4f2c-9da4-2588d8ccdbbf",
  }
  const moved = { ...source, directory: "C:/north/Supplies", updated: 23 }
  const other = { ...source, id: "another", directory: "C:/south/Supplies" }
  expect(promotedLauncherDirectory(source.directory.toLowerCase(), [source, other], [other, moved]))
    .toBe(moved.directory)
})

test("the accepted project projection preserves names and exact directories for same-named projects", () => {
  const north = {
    kind: "project",
    id: "project-north",
    title: "Field notes",
    directory: "C:\\Review\\North\\site-notes",
    created: 1,
    updated: 2,
    pinned: false,
  } satisfies WorkLedgerProjectRow
  const south = {
    ...north,
    id: "project-south",
    directory: "C:\\Review\\South\\site-notes",
  } satisfies WorkLedgerProjectRow
  const chat = {
    kind: "chat",
    experience: "chat",
    id: "session-north",
    sessionID: "session-north",
    title: "North review",
    directory: north.directory,
    created: 1,
    started: 1,
    updated: 2,
    pinned: false,
    status: "idle",
  } satisfies WorkLedgerChatRow

  try {
    setWorkLedgerRuntimeRows([south, chat, north])
    expect(workLedgerProjects()).toEqual([south, north])
    expect(workLedgerProjectDirectories()).toEqual([north.directory, south.directory])
    expect(workLedgerProject("c:/review/south/site-notes")).toEqual(south)
    const previous = captureApiAuthority()
    renewApiAuthority()
    expect(workLedgerProjects()).toEqual([])
    setWorkLedgerRuntimeRows([north])
    setWorkLedgerRuntimeRows([south], previous)
    expect(workLedgerProjectDirectories()).toEqual([north.directory])
  } finally {
    retireWorkLedgerProjection()
  }
})
