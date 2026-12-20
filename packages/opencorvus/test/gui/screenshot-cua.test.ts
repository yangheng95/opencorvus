import { describe, expect, test } from "bun:test"
import { selectScreenshotWindow, type GuiScreenshotWindow } from "../../src/gui/screenshot"

describe("GUI screenshot window selection (@trycua/cua-driver)", () => {
  const sampleWindows: GuiScreenshotWindow[] = [
    {
      windowId: 101,
      pid: 1000,
      title: "OpenCorvus",
      appName: "opencorvus-overlay.exe",
      width: 1440,
      height: 900,
      zIndex: 8,
      focused: false,
      minimized: false,
      onScreen: true,
    },
    {
      windowId: 102,
      pid: 1001,
      title: "OpenCorvus Settings",
      appName: "opencorvus-overlay.exe",
      width: 900,
      height: 700,
      zIndex: 12,
      focused: true,
      minimized: false,
      onScreen: true,
    },
    {
      windowId: 103,
      pid: 2000,
      title: "Minimized OpenCorvus",
      appName: "opencorvus-overlay.exe",
      width: 1280,
      height: 720,
      zIndex: 20,
      focused: false,
      minimized: true,
      onScreen: true,
    },
    {
      windowId: 104,
      pid: 3000,
      title: "Notes",
      appName: "notepad.exe",
      width: 800,
      height: 600,
      zIndex: 15,
      focused: true,
      minimized: false,
      onScreen: true,
    },
  ]

  test("prefers exact OpenCorvus title by default and skips minimized windows", () => {
    const selected = selectScreenshotWindow(sampleWindows, 1000)
    expect(selected?.windowId).toBe(101)
  })

  test("selects the foremost equally matched window and reports unresolved order", () => {
    const back = { ...sampleWindows[0]!, zIndex: 3 }
    const front = { ...back, windowId: 105, zIndex: 15 }
    expect(selectScreenshotWindow([back, front], 1000)?.windowId).toBe(105)
    expect(() => selectScreenshotWindow([front, { ...back, zIndex: null }], 1000)).toThrow("stacking order is unknown")
  })

  test("uses title hints only within the managed process", () => {
    expect(() => selectScreenshotWindow(sampleWindows, 1000, "Notes")).toThrow("managed OpenCorvus")
    expect(selectScreenshotWindow(sampleWindows, 1001, "Settings")?.windowId).toBe(102)
  })
})
