import { expect, test } from "bun:test"
import path from "node:path"
import pkg from "../../package.json"
import { artifactExternalModules, artifactRuntimeNodeModules } from "../../script/build-artifact"
import { copyRuntimeNodeModules, writePackagedRuntimePackageJson } from "../../script/build-runtime-node-modules"
import { tmpdir } from "../fixture/fixture"
import { createDriverHealth, createNativeDriver, disposeNativeDriver, executeNativeAction, loadNativeDriverSdk, nativeLaunchArguments } from "@/computer-use/backend"
import { Capability } from "@/cli/execution/diagnostics"
import { ComputerActionSchema } from "@/computer-use/protocol"

test("concurrent Linux capture checks share a probe and observe a recovered Wayland session", async () => {
  let status = "fail"
  const driver = {
    async callTool(name: string, args: string) {
      expect({ name, args }).toEqual({ name: "health_report", args: "{}" })
      const checks = [
        { name: "wayland_backend", status, message: "Activation unavailable" },
        { name: "screen_capture_capability", status, message: "No capture portal" },
      ]
      return {
        structuredJson: JSON.stringify({ overall: status === "fail" ? "degraded" : "ok", checks }),
        text: "", rawJson: "{}", images: [], isError: false, degraded: true,
      }
    },
  }
  const health = createDriverHealth("linux")
  const pending = health.read(driver)
  const other = health.read({ ...driver })
  expect(await other).toBe(await pending)
  expect(await pending).toMatchObject({ overall: "degraded" })
  for (const operation of ["get_window_state", "zoom", "get_desktop_state"]) {
    await expect(health.requireScreenCapture(driver, operation)).rejects.toMatchObject({
      code: "COMPUTER_BACKEND_ERROR", message: "No capture portal",
      details: { operation, capability: "screen_capture_capability", status: "fail" },
    })
  }
  status = "pass"
  expect(await health.read(driver)).toMatchObject({ overall: "ok" })
  await health.requireScreenCapture(driver, "get_window_state")
})

test("Linux health refreshes after a transient capture failure on a working compositor", async () => {
  let capture = "fail"
  const driver = {
    async callTool() {
      const checks = [
        { name: "wayland_backend", status: "pass" },
        { name: "screen_capture_capability", status: capture, message: "Capture portal starting" },
      ]
      return { structuredJson: JSON.stringify({ checks }), text: "", rawJson: "{}", images: [], isError: false, degraded: false }
    },
  }
  const health = createDriverHealth("linux")
  await expect(health.requireScreenCapture(driver, "zoom")).rejects.toMatchObject({
    code: "COMPUTER_BACKEND_ERROR", message: "Capture portal starting",
  })
  capture = "pass"
  await health.requireScreenCapture(driver, "zoom")
  expect(await health.read(driver)).toMatchObject({
    checks: [{ name: "wayland_backend", status: "pass" }, { name: "screen_capture_capability", status: "pass" }],
  })
})

const session = "cs_example"
const target = { pid: 238, window_id: "18446744073709551614" }

test.skipIf(process.platform !== "win32")("the compiled host loads its own native driver outside the install directory", async () => {
  await using directory = await tmpdir()
  const root = path.resolve(import.meta.dir, "../..")
  const target = { os: process.platform, arch: process.arch }
  const outdir = path.join(directory.path, "app")
  const outfile = path.join(outdir, "driver-probe.exe")
  const modules = artifactRuntimeNodeModules(target).filter((item) =>
    item.name === "@trycua/cua-driver" || item.name === "koffi",
  )
  await copyRuntimeNodeModules(target, outdir, root, modules)
  await writePackagedRuntimePackageJson({ name: "driver-probe", version: pkg.version, target, outdir })
  const build = await Bun.build({
    entrypoints: [path.join(import.meta.dir, "../fixture/native-driver-metadata.ts")],
    compile: { outfile, autoloadPackageJson: true, autoloadTsconfig: true, autoloadDotenv: false, autoloadBunfig: false },
    tsconfig: path.join(root, "tsconfig.json"),
    external: artifactExternalModules(),
  })
  expect(build.success, build.logs.map((item) => item.message).join("\n")).toBe(true)
  const child = Bun.spawn([outfile], { cwd: directory.path, stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  expect(code, stderr).toBe(0)
  expect(JSON.parse(stdout)).toEqual({ version: pkg.dependencies["@trycua/cua-driver"], available: true })
}, 60_000)

test("launch maps the target and preserves each argument as a distinct value", () => {
  const args = ["C:\\Documents\\two words.txt", "--mode", "read"]
  const launch = (app: string) => nativeLaunchArguments({ kind: "launch_app", app, args }, "win32")
  expect(launch("calc.exe")).toEqual({ name: "calc.exe", additional_arguments: args })
  const path = "C:\\Program Files\\Example!\\Editor.exe"
  expect(launch(path)).toEqual({ path, additional_arguments: args })
  expect(launch("Example.Package_abcdef1234567!Editor")).toMatchObject({ aumid: "Example.Package_abcdef1234567!Editor" })
})

test("typed driver receives exact targets, click variants, drag direction, keys and cursor coordinates", async () => {
  const sdk = await loadNativeDriverSdk()
  const calls: Array<{ name: string; input: unknown }> = []
  const driver = Object.fromEntries(["click","drag","scroll","typeText","moveCursor","hotkey","pressKey",
    "clipboardRead","clipboardWrite","getScreenSize","getCursorPosition","setWindowFrame"].map(name => [name, async (input: unknown) => {
      calls.push({ name, input })
      return name === "click" ? { effect: sdk.ActionEffect.Confirmed, route: sdk.ActionRoute.Accessibility }
        : { isError: false, text: name, structuredJson: '{"ok":true}' }
    }]))
  const send = (action: unknown) => executeNativeAction(driver as never, sdk, {
    sessionId: session, action: ComputerActionSchema.parse(action),
  })
  expect(await send({ kind: "double_click", ...target, element_token: "el_1" })).toMatchObject({ effect: "Confirmed" })
  await send({ kind: "right_click", ...target, x: 4, y: 15, delivery_mode: "foreground" })
  await send({ kind: "drag", ...target, from: { x: 0, y: 4 }, to: { x: 16, y: 9 } })
  await send({ kind: "scroll", ...target, x: 19, y: 32, direction: "down" })
  await send({ kind: "type_text", ...target, text: "中文" })
  await send({ kind: "press_key", ...target, key: "a", modifiers: ["ctrl"] })
  await send({ kind: "hotkey", ...target, keys: ["ctrl", "a"] })
  await send({ kind: "move", scope: "desktop", x: 2, y: 5 })
  await send({ kind: "set_window_frame", ...target, frame: { x: 0, y: 2, width: 300, height: 400 } })
  for (const kind of ["clipboard_read","get_screen_size","get_cursor_position"]) await send({ kind, scope: "desktop" })
  await send({ kind: "clipboard_write", scope: "desktop", text: "sample" })
  const window = { tag: "Window", inner: { pid: target.pid, windowId: 18446744073709551614n } }
  expect(calls).toMatchObject([
    { name: "click", input: { session, target: window, position: { tag: "Element", inner: { elementToken: "el_1" } },
      button: sdk.ClickButton.Left, count: 2, deliveryMode: sdk.InputDeliveryMode.Background } },
    { name: "click", input: { target: window, position: { tag: "Coordinates", inner: { x: 4, y: 15 } },
      button: sdk.ClickButton.Right, count: 1, deliveryMode: sdk.InputDeliveryMode.Foreground } },
    { name: "drag", input: { target: window, fromX: 0, fromY: 4, toX: 16, toY: 9, durationMs: 500n } },
    { name: "scroll", input: { target: window, x: 19, y: 32, direction: sdk.ScrollDirection.Down, amount: 3n } },
    { name: "typeText", input: { target: window, text: "中文" } },
    { name: "pressKey", input: { target: window, key: "a", modifiers: ["ctrl"] } },
    { name: "hotkey", input: { target: window, keys: ["ctrl", "a"] } },
    { name: "moveCursor", input: { target: { tag: "Desktop", inner: { displayId: "primary" } }, x: 2, y: 5 } },
    { name: "setWindowFrame", input: { ...window.inner, width: 300, height: 400 } },
    { name: "clipboardRead", input: { session, includeText: true } },
    { name: "getScreenSize", input: { session } },
    { name: "getCursorPosition", input: { session } },
    { name: "clipboardWrite", input: { session, text: "sample" } },
  ])
})

test("installed driver exposes the typed session lifecycle and exact command-only operations", async () => {
  const { driver, sdk } = await createNativeDriver()
  try {
    expect((await driver.metadata()).driverVersion).toBe(pkg.dependencies["@trycua/cua-driver"])
    expect(await driver.startSession({ session })).toMatchObject({ active: true, state: { session } })
    expect(await driver.getSession({ session })).toMatchObject({ session, state: sdk.SessionLifecycleState.Active })
    expect(await driver.endSession({ session })).toMatchObject({ session, active: false })
    const catalog = JSON.parse(await driver.listToolsJson())
    const names = (catalog.tools ?? catalog).map((tool: { name: string }) => tool.name)
    expect(names).toEqual(expect.arrayContaining(["launch_app", "kill_app", "bring_to_front", "set_value", "health_report"]))
  } finally {
    await disposeNativeDriver(driver)
  }
})

test("diagnostics separate native loading, enumeration and the current screen capture check", async () => {
  const { items } = await Capability.collect(true)
  expect(items.find(entry => entry.id === "computer_driver")).toMatchObject({ state: "ok", detail: "@trycua/cua-driver" })
  const noDisplay = process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
  expect(items.find(entry => entry.id === "computer_windows")).toMatchObject(
    noDisplay
      ? { state: "warn", detail: "DriverError.Tool" }
      : { state: "ok", detail: expect.stringMatching(/^\d+$/) },
  )
  expect(items.find(entry => entry.id === "screen_capture")).toMatchObject({ state: expect.stringMatching(/^(ok|warn)$/) })
})

test("the driver preserves explicit refusal, foreground modifiers, foreground keyboard delivery, and unknown outcomes", async () => {
  const sdk = await loadNativeDriverSdk()
  const input = { sessionId: session, action: ComputerActionSchema.parse({ kind: "click", ...target, x: 1, y: 2 }) }
  const refusal = { click: async () => ({ effect: sdk.ActionEffect.Refused, error: { code: "background_unavailable" } }) }
  await expect(executeNativeAction(refusal as never, sdk, input)).rejects.toMatchObject({
    code: "COMPUTER_BACKGROUND_UNAVAILABLE", details: { driverErrorCode: "background_unavailable" },
  })
  const toolCalls: Array<{ name: string; rawArgs: string }> = []
  const callToolDriver = {
    async callTool(name: string, rawArgs: string) {
      toolCalls.push({ name, rawArgs })
      return {
        isError: false,
        text: "ok",
        structuredJson: '{"ok":true}',
        action: { effect: sdk.ActionEffect.Confirmed, route: sdk.ActionRoute.Accessibility },
      }
    },
  }
  const modClick = ComputerActionSchema.parse({
    kind: "double_click", ...target, x: 11, y: 22, modifiers: ["shift"], delivery_mode: "foreground",
  })
  expect(await executeNativeAction(callToolDriver as never, sdk, { ...input, action: modClick })).toMatchObject({
    ok: true, action: { effect: "Confirmed", route: "Accessibility" },
  })
  await executeNativeAction(callToolDriver as never, sdk, {
    ...input, action: ComputerActionSchema.parse({ kind: "type_text", ...target, text: "hi", delivery_mode: "foreground" }),
  })
  await executeNativeAction(callToolDriver as never, sdk, {
    ...input, action: ComputerActionSchema.parse({ kind: "press_key", ...target, key: "enter", modifiers: ["ctrl"], delivery_mode: "foreground" }),
  })
  await executeNativeAction(callToolDriver as never, sdk, {
    ...input, action: ComputerActionSchema.parse({ kind: "hotkey", ...target, keys: ["ctrl", "a"], delivery_mode: "foreground" }),
  })
  await executeNativeAction(callToolDriver as never, sdk, {
    ...input, action: ComputerActionSchema.parse({ kind: "scroll", ...target, direction: "down", amount: 6, delivery_mode: "foreground" }),
  })
  await executeNativeAction(callToolDriver as never, sdk, {
    ...input,
    action: ComputerActionSchema.parse({
      kind: "drag",
      ...target,
      from: { x: 1, y: 2 },
      to: { x: 30, y: 40 },
      duration_ms: 250,
      modifiers: ["shift"],
      delivery_mode: "foreground",
    }),
  })
  expect(toolCalls.map((call) => call.name)).toEqual(["click", "type_text", "press_key", "hotkey", "scroll", "drag"])
  for (const call of toolCalls) {
    expect(call.rawArgs).toContain(`"window_id":${target.window_id}`)
    expect(call.rawArgs).toContain('"delivery_mode":"foreground"')
  }
  expect(JSON.parse(toolCalls[0]!.rawArgs)).toMatchObject({
    session, x: 11, y: 22, button: "left", count: 2, modifier: ["shift"], delivery_mode: "foreground",
  })
  expect(JSON.parse(toolCalls[1]!.rawArgs)).toMatchObject({ session, text: "hi", literal: true, delivery_mode: "foreground" })
  expect(JSON.parse(toolCalls[2]!.rawArgs)).toMatchObject({ session, key: "enter", modifiers: ["ctrl"], delivery_mode: "foreground" })
  expect(JSON.parse(toolCalls[3]!.rawArgs)).toMatchObject({ session, keys: ["ctrl", "a"], delivery_mode: "foreground" })
  expect(JSON.parse(toolCalls[4]!.rawArgs)).toEqual({
    session,
    target: { kind: "window", pid: target.pid, window_id: JSON.parse(target.window_id) },
    direction: "down",
    amount: 6,
    delivery_mode: "foreground",
  })
  expect(JSON.parse(toolCalls[5]!.rawArgs)).toEqual({
    session,
    target: { kind: "window", pid: target.pid, window_id: JSON.parse(target.window_id) },
    from_x: 1,
    from_y: 2,
    to_x: 30,
    to_y: 40,
    duration_ms: 250,
    modifier: ["shift"],
    delivery_mode: "foreground",
  })
  await expect(
    executeNativeAction(callToolDriver as never, sdk, {
      ...input, action: ComputerActionSchema.parse({ kind: "scroll", ...target, x: 10, direction: "down", amount: 3 }),
    }),
  ).rejects.toMatchObject({ code: "COMPUTER_INPUT_OUT_OF_BOUNDS" })
  expect(ComputerActionSchema.safeParse({ kind: "scroll", ...target, direction: "down", amount: 50 }).success).toBe(true)
  expect(ComputerActionSchema.safeParse({ kind: "scroll", ...target, direction: "down", amount: 51 }).success).toBe(false)
  const broken = { click: async () => { throw new Error("lost response") } }
  await expect(executeNativeAction(broken as never, sdk, input)).rejects.toMatchObject({
    code: "COMPUTER_OUTCOME_UNKNOWN", details: { operation: "click" },
  })
})
