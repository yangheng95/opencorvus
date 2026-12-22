import { expect, test } from "bun:test"
import { presentCommandPaletteEntries } from "../src/components/command-palette-grouping"

test("coalesces interleaved suggested and command entries into single canonical sections", () => {
  const entries = [
    { id: "ledger:chat:1", group: "work" },
    { id: "ledger:chat:2", group: "work" },
    { id: "chat:new", group: "suggested", shortcut: "Ctrl+N" },
    { id: "workspace:open-folder", group: "suggested", shortcut: "Ctrl+O" },
    { id: "rsi-dock:toggle", group: "commands", shortcut: "Ctrl+Alt+E" },
    { id: "settings:general", group: "suggested", shortcut: "Ctrl+," },
  ]

  const result = presentCommandPaletteEntries(entries, {
    groupOrder: ["work", "suggested", "commands"],
    recentLimit: 9,
  })

  expect(result.map((entry) => ({
    id: entry.id,
    group: entry.group,
    groupStart: entry.groupStart,
    shortcut: entry.shortcut,
  }))).toEqual([
    { id: "ledger:chat:1", group: "work", groupStart: true, shortcut: "Ctrl+1" },
    { id: "ledger:chat:2", group: "work", groupStart: false, shortcut: "Ctrl+2" },
    { id: "chat:new", group: "suggested", groupStart: true, shortcut: "Ctrl+N" },
    { id: "workspace:open-folder", group: "suggested", groupStart: false, shortcut: "Ctrl+O" },
    { id: "settings:general", group: "suggested", groupStart: false, shortcut: "Ctrl+," },
    { id: "rsi-dock:toggle", group: "commands", groupStart: true, shortcut: "Ctrl+Alt+E" },
  ])
})

test("coalesces commands appearing before and after ledger rows during search and caps ledger shortcuts", () => {
  const entries = [
    { id: "right-dock:search", group: "commands", shortcut: "Ctrl+Shift+F" },
    { id: "ledger:chat:1", group: "work" },
    { id: "ledger:chat:2", group: "work" },
    { id: "ledger:chat:3", group: "work" },
    { id: "workspace:open-folder", group: "suggested", shortcut: "Ctrl+O" },
    { id: "logs:open", group: "commands" },
  ]

  const result = presentCommandPaletteEntries(entries, {
    groupOrder: ["work", "suggested", "commands"],
    recentLimit: 2,
  })

  expect(result.map((entry) => ({
    id: entry.id,
    group: entry.group,
    groupStart: entry.groupStart,
    shortcut: entry.shortcut,
  }))).toEqual([
    { id: "ledger:chat:1", group: "work", groupStart: true, shortcut: "Ctrl+1" },
    { id: "ledger:chat:2", group: "work", groupStart: false, shortcut: "Ctrl+2" },
    { id: "ledger:chat:3", group: "work", groupStart: false, shortcut: undefined },
    { id: "workspace:open-folder", group: "suggested", groupStart: true, shortcut: "Ctrl+O" },
    { id: "right-dock:search", group: "commands", groupStart: true, shortcut: "Ctrl+Shift+F" },
    { id: "logs:open", group: "commands", groupStart: false, shortcut: undefined },
  ])
})
