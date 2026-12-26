import { afterEach, expect, spyOn, test } from "bun:test"
import { Config } from "@/config/config"
import * as abort from "@/util/abort"
import type { ComputerBackend } from "@/computer-use/backend"
import { ComputerUseService } from "@/computer-use/service"
import { nativeComputerActions, nativeComputerParams, validateDelivery } from "@/computer-use/protocol"
import { parseComputerCall } from "@/provider/computer-tool"
import { Instance } from "@/project/instance"
import { metadata, pixels, target } from "../fixture/openai-computer"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("click, double click, move, type and keypress retain the target, button, modifiers and verbatim text", () => {
  const point = { x: 5, y: 8 }
  const [click] = nativeComputerActions({ type: "click", ...point, keys: ["CTRL"], button: "wheel" }, target)
  expect(click).toEqual({
    ...point,
    kind: "click",
    button: "middle",
    modifiers: ["ctrl"],
    pid: target.pid,
    window_id: target.windowId,
    scope: "window",
    delivery_mode: "background",
  })
  const [double] = nativeComputerActions({ type: "double_click", ...point, keys: ["Alt", "Shift"] }, target)
  expect(double).toMatchObject({ kind: "double_click", modifiers: ["alt", "shift"] })
  expect(() => validateDelivery(double!, "win32")).toThrow(
    expect.objectContaining({ code: "COMPUTER_BACKGROUND_UNAVAILABLE" }),
  )
  const desktopTarget = { ...target, scope: "desktop" as const, pid: undefined, windowId: undefined }
  expect(nativeComputerActions({ type: "move", ...point }, desktopTarget)).toEqual([
    { kind: "move", scope: "desktop", ...point },
  ])
  expect(() => nativeComputerActions({ type: "move", ...point }, target)).toThrow(
    expect.objectContaining({ code: "COMPUTER_UNSUPPORTED_ACTION" }),
  )
  expect(nativeComputerActions({ type: "type", text: " a\t字\n" }, target)).toMatchObject([{
    kind: "type_text",
    delivery_mode: "background",
    text: " a\t字\n",
  }])
  expect(nativeComputerActions({ type: "type", text: "desktop" }, desktopTarget)).toEqual([{
    kind: "type_text",
    scope: "desktop",
    delivery_mode: "foreground",
    text: "desktop",
  }])
  expect(nativeComputerActions({ type: "keypress", keys: ["Return"] }, target)).toMatchObject([{
    kind: "press_key",
    delivery_mode: "background",
    key: "enter",
  }])
  expect(nativeComputerActions({ type: "keypress", keys: ["Return"] }, desktopTarget)).toEqual([{
    kind: "press_key",
    scope: "desktop",
    delivery_mode: "foreground",
    key: "enter",
  }])
  expect(nativeComputerActions({ type: "keypress", keys: ["CMD", "A"] }, target, "win32")).toMatchObject([{
    kind: "hotkey",
    delivery_mode: "background",
    keys: ["ctrl", "a"],
  }])
  expect(nativeComputerActions({ type: "keypress", keys: ["CMD", "A"] }, desktopTarget, "win32")).toEqual([{
    kind: "hotkey",
    scope: "desktop",
    delivery_mode: "foreground",
    keys: ["ctrl", "a"],
  }])
  expect(nativeComputerActions({ type: "keypress", keys: ["CMD", "A"] }, target, "darwin")).toMatchObject([{
    kind: "hotkey",
    delivery_mode: "background",
    keys: ["cmd", "a"],
  }])
})

test("native actions map two-point drags and wheel-tick scrolls while rejecting unsupported multi-point paths and scroll modifiers", () => {
  const path = [
    { x: 5, y: 8 },
    { x: 12, y: 22 },
  ]
  expect(nativeComputerActions({ type: "drag", path, keys: ["Shift"] }, target)).toMatchObject([{
    kind: "drag",
    delivery_mode: "background",
    modifiers: ["shift"],
    from: path[0],
    to: path[1],
  }])
  expect(
    nativeComputerActions(
      { type: "drag", path, keys: ["Shift"] },
      { ...target, scope: "desktop", pid: undefined, windowId: undefined },
    ),
  ).toEqual([{
    kind: "drag",
    scope: "desktop",
    delivery_mode: "foreground",
    modifiers: ["shift"],
    from: path[0],
    to: path[1],
    duration_ms: 500,
  }])
  expect(nativeComputerActions({ type: "scroll", x: 4, y: 5, scrollX: -192, scrollY: 480 }, target)).toEqual([
    { kind: "scroll", scope: "window", pid: target.pid, window_id: target.windowId, x: 4, y: 5, delivery_mode: "background", direction: "down", amount: 12 },
    { kind: "scroll", scope: "window", pid: target.pid, window_id: target.windowId, x: 4, y: 5, delivery_mode: "background", direction: "left", amount: 5 },
  ])
  expect(nativeComputerActions({ type: "scroll", x: 4, y: 5, scrollX: 0, scrollY: -5000 }, { ...target, scope: "desktop", pid: undefined, windowId: undefined })).toEqual([
    { kind: "scroll", scope: "desktop", x: 4, y: 5, delivery_mode: "foreground", direction: "up", amount: 50 },
  ])
  for (const action of [
    { type: "drag" as const, path: [...path, { x: 30, y: 21 }] },
    { type: "scroll" as const, x: 4, y: 5, scrollX: 0, scrollY: 0 },
    { type: "scroll" as const, x: 4, y: 5, scrollX: 0, scrollY: 120, keys: ["ctrl"] },
  ]) {
    expect(() => nativeComputerActions(action, target)).toThrow(
      expect.objectContaining({
        code: "COMPUTER_UNSUPPORTED_ACTION",
        details: { action },
      }),
    )
  }
})

test("nativeComputerParams accepts a 15-action batch containing diagonal scrolls that expands beyond 15 driver actions", async () => {
  const actions = Array.from({ length: 15 }, (_, index) =>
    index < 10
      ? { type: "scroll" as const, x: 10, y: 20, scrollX: 80, scrollY: 120 }
      : { type: "wait" as const },
  )
  const call = await parseComputerCall(
    { ...metadata("diag").computerBinding, target },
    { actions, status: "completed", pendingSafetyChecks: [] },
  )
  const params = nativeComputerParams(call)
  expect(params.actions).toHaveLength(25)
  expect(params.actions[0]).toMatchObject({ kind: "scroll", direction: "down", amount: 3 })
  expect(params.actions[1]).toMatchObject({ kind: "scroll", direction: "right", amount: 2 })
})

test("desktop screenshot starts the session observation, ordered input and abortable wait preserve a takeover prefix", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const operations: string[] = []
      const options = { config: Config.Info.parse({}) }
      const backend: ComputerBackend = {
        async startSession() {
          return { driverVersion: "0.84.1" }
        },
        async getSession() {},
        async endSession() {},
        async healthReport() {
          return {}
        },
        async listWindows() {
          return [
            {
              window_id: "101",
              pid: 4242,
              app_name: "Notepad",
              title: "Scratch",
              bounds: { x: 0, y: 0, width: 800, height: 600 },
              z_index: 1,
              is_on_screen: true,
              minimized: false,
            },
          ]
        },
        async listApps() {
          return []
        },
        async getWindowState() {
          throw new Error("Desktop target")
        },
        async getDesktopState() {
          operations.push("capture")
          return { display_id: "primary", captureId: "primary-1", screenshotBase64: pixels.toString("base64") }
        },
        async executeAction({ action }) {
          operations.push(action.kind)
          return { effect: "Confirmed" }
        },
        async dispose() {},
      }
      const service = new ComputerUseService(backend)
      const owner = "native"
      await service.session(owner, { action: "attach" }, options)
      await service.session(owner, { action: "escalate_desktop", reason: "no_window_target" }, options)
      const act = async (actions: unknown[]) => {
        const call = await parseComputerCall(
          { ...metadata("test").computerBinding, target: service.nativeTarget(owner) },
          { actions, status: "completed", pendingSafetyChecks: [] },
        )
        return service.act(owner, nativeComputerParams(call), options)
      }
      const capture = await act([{ type: "screenshot" }])
      expect(capture.metadata).toMatchObject({
        ok: true,
        computer: {
          completedCount: 1,
          screenshot: {
            captureId: "primary-1",
            geometry: { presentedWidth: 48, presentedHeight: 32 },
          },
        },
      })
      const result = await act([
        { type: "move", x: 9, y: 5 },
        { type: "double_click", x: 9, y: 5 },
      ])
      expect(result.metadata).toMatchObject({ ok: true, computer: { completedCount: 2 } })
      expect(operations).toEqual(["capture", "move", "double_click", "capture"])
      const entered = Promise.withResolvers<void>()
      const sleep = abort.sleepAbortable
      const wait = spyOn(abort, "sleepAbortable").mockImplementation((ms, signal, options) => {
        const pending = sleep(ms, signal, options)
        if (ms === 1_000 && signal) entered.resolve()
        return pending
      })
      try {
        const waiting = act([{ type: "type", text: "note" }, { type: "wait" }, { type: "screenshot" }])
        await Promise.race([entered.promise, waiting])
        await service.takeover(owner)
        expect(JSON.parse((await waiting).output)).toMatchObject({
          ok: false,
          completed_actions: [{ index: 0, kind: "type_text" }],
          failed_action: { index: 1, kind: "wait", code: "COMPUTER_RUN_REVOKED" },
        })
      } finally {
        wait.mockRestore()
        await service.disposeAll()
      }
    },
  })
})
