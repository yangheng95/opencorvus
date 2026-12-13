import { expect, test } from "bun:test"
import Ajv from "ajv"
import { nativeActionRequest } from "@/computer-use/backend"
import { ComputerActionSchema } from "@/computer-use/protocol"

const session = "cs_example"
const target = { pid: 238, window_id: 100 }
function request(action: unknown, platform: NodeJS.Platform = "win32") {
  return nativeActionRequest(session, ComputerActionSchema.parse(action), platform)
}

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
  const point = { ...target, scope: "window", element_index: 0, delivery_mode: "background" }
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
test.skipIf(process.platform !== "win32")("all action kinds satisfy the installed Windows driver schemas", async () => {
  const { CuaDriver, DriverOptions } = await import("@trycua/cua-driver")
  const driver = CuaDriver.create(DriverOptions.new({ claudeCodeCompatibility: false }))
  try {
    const catalog = JSON.parse(await driver.listToolsJson())
    const tools: Array<{ name: string; inputSchema: object }> = Array.isArray(catalog) ? catalog : catalog.tools
    const ajv = new Ajv({ strict: false })
    const actions = [
      { kind: "launch_app", app: "Example.Package_abcdef1234567!Editor", args: ["a b"] },
      { kind: "launch_app", app: "C:\\Example\\Editor.exe" },
      { kind: "launch_app", app: "Editor" },
      { kind: "click", ...target, element_token: "e0", button: "middle", modifiers: ["ctrl"] },
      { kind: "double_click", ...target, x: 0, y: 15, from_zoom: true },
      { kind: "right_click", scope: "desktop", x: 30, y: 40 },
      { kind: "set_value", ...target, element_index: 0, value: "abc" },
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
      const { name, args } = request(action)
      const schema = tools.find((tool) => tool.name === name)?.inputSchema
      if (!schema) throw new Error(`Missing driver tool: ${name}`)
      const valid = ajv.validate(schema, args)
      expect(valid, `${action.kind}: ${ajv.errorsText()}`).toBe(true)
    }
  } finally {
    await driver.shutdown()
    driver.uniffiDestroy()
  }
})
