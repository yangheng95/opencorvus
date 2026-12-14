import { expect, test } from "bun:test"
import Ajv from "ajv"
import path from "node:path"
import pkg from "../../package.json"
import { artifactExternalModules, artifactRuntimeNodeModules } from "../../script/build-artifact"
import { copyRuntimeNodeModules, writePackagedRuntimePackageJson } from "../../script/build-runtime-node-modules"
import { tmpdir } from "../fixture/fixture"
import { createDriverHealth, createNativeDriver, disposeNativeDriver, nativeActionRequest } from "@/computer-use/backend"
import { Capability } from "@/platform/capability"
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
const target = { pid: 238, window_id: 100 }
function request(action: unknown, platform: NodeJS.Platform = "win32") {
  return nativeActionRequest(session, ComputerActionSchema.parse(action), platform)
}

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
    conditions: ["browser"],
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
  const kind = "launch_app"
  expect(request({ kind, app: "calc.exe" })).toEqual({ name: kind, args: { name: "calc.exe" } })
  const path = "C:\\Program Files\\Example!\\Editor.exe"
  const args = ["C:\\Documents\\two words.txt", "--mode", "read"]
  expect(request({ kind, app: path, args }).args).toEqual({ path, additional_arguments: args })
  const aumid = "Example.Package_abcdef1234567!Editor"
  expect(request({ kind, app: aumid, args: [] }).args).toEqual({ aumid })
  expect(request({ kind, app: "Example" }, "darwin").args).toEqual({ name: "Example" })
  expect(request({ kind, app: "editor" }, "linux").args).toEqual({ name: "editor" })
})

test("native click preserves scope, target, button, click count and modifier names", () => {
  const point = { ...target, scope: "window", element_token: "s00000001:0", delivery_mode: "foreground" }
  expect(request({ kind: "double_click", ...point })).toEqual({
    name: "click", args: { session, ...point, button: "left", count: 2 },
  })
  expect(request({ kind: "click", ...point, button: "middle", modifiers: ["ctrl"] }).args).toEqual({
    session, ...point, button: "middle", modifier: ["ctrl"],
  })
  expect(request({ kind: "right_click", scope: "desktop", x: 4, y: 15 }).args).toEqual({
    session, scope: "desktop", x: 4, y: 15, button: "right", count: 1, delivery_mode: "background",
  })
})

test("native drag preserves coordinate direction and scope", () => {
  expect(request({ kind: "drag", ...target, from: { x: 0, y: 4 }, to: { x: 16, y: 9 } })).toEqual({
    name: "drag",
    args: { session, ...target, scope: "window", from_x: 0, from_y: 4, to_x: 16, to_y: 9, duration_ms: 500 },
  })
})

test("key actions distinguish a single press from a chord", () => {
  expect(ComputerActionSchema.parse({ kind: "press_key", key: "Enter" })).toMatchObject({ key: "Enter" })
  const chord = { kind: "hotkey", keys: ["ctrl", "a"] }
  expect(ComputerActionSchema.parse(chord)).toMatchObject(chord)
  const invalid = ComputerActionSchema.safeParse({ kind: "hotkey", keys: ["a"] })
  expect(invalid.error?.issues).toMatchObject([{ code: "too_small", path: ["keys"], minimum: 2 }])
})

// Reads driver metadata only. Never dispatch any of these requests to the desktop.
test("all action kinds satisfy the installed native driver schemas", async () => {
  const report = await Capability.collect(true)
  expect(report.items.find((entry) => entry.id === "screen_capture")).toMatchObject({
    state: "ok", detail: "@trycua/cua-driver",
  })
  const { driver } = await createNativeDriver()
  try {
    const catalog = JSON.parse(await driver.listToolsJson())
    const tools: Array<{ name: string; inputSchema: object }> = Array.isArray(catalog) ? catalog : catalog.tools
    const ajv = new Ajv({ strict: false })
    const actions = [
      { kind: "launch_app", app: "Example.Package_abcdef1234567!Editor", args: ["a b"] },
      { kind: "launch_app", app: "C:\\Example\\Editor.exe" },
      { kind: "launch_app", app: "Editor" },
      { kind: "click", ...target, element_token: "s00000001:0", button: "middle", modifiers: ["ctrl"], delivery_mode: "foreground" },
      { kind: "double_click", ...target, x: 0, y: 15, from_zoom: true },
      { kind: "right_click", scope: "desktop", x: 30, y: 40 },
      { kind: "set_value", ...target, element_token: "s00000001:0", value: "abc" },
      { kind: "type_text", ...target, text: "中文", delay_ms: 10, delivery_mode: "background" },
      { kind: "press_key", ...target, key: "a", modifiers: ["ctrl"] },
      { kind: "hotkey", ...target, keys: ["ctrl", "a"] },
      { kind: "scroll", ...target, direction: "down" },
      { kind: "drag", ...target, from: { x: 12, y: 3 }, to: { x: 4, y: 56 } },
      { kind: "bring_to_front", ...target },
      { kind: "close_app", pid: 238 },
    ]
    expect(new Set(actions.map((item) => item.kind))).toEqual(
      new Set(ComputerActionSchema.options.map((item) => item.shape.kind.value)),
    )
    for (const action of actions) {
      const { name, args } = request(action, process.platform)
      const schema = tools.find((tool) => tool.name === name)?.inputSchema
      if (!schema) throw new Error(`Missing driver tool: ${name}`)
      const valid = ajv.validate(schema, args)
      expect(valid, `${action.kind}: ${ajv.errorsText()}`).toBe(true)
    }
    expect(tools.find(tool => tool.name === "click")?.inputSchema).toMatchObject({
      properties: { modifier: { type: "array", items: { type: "string" } } },
    })
    expect(tools.find(tool => tool.name === "get_window_state")?.inputSchema).toMatchObject({
      properties: { full_output: { type: "boolean" } },
    })
    expect(tools.find(tool => tool.name === "zoom")?.inputSchema).toMatchObject({
      properties: { session: { type: "string" } },
    })
  } finally {
    await disposeNativeDriver(driver)
  }
})
