import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { runInNewContext } from "node:vm"
import { LAYOUT_GEOMETRY_NAVIGATION } from "@/browser-preview/layout-geometry-diagnostic"

const route = "https://preview.example.test/report"
const navigate = runInNewContext(LAYOUT_GEOMETRY_NAVIGATION + "\nnavigateLayoutGeometry", {
  URL, setTimeout, clearTimeout,
}) as (events: EventEmitter, url: string, timeout: number) => Promise<unknown>

function transport(action: (events: EventEmitter) => Promise<unknown>) {
  const events = new EventEmitter()
  return Object.assign(events, { goto: () => action(events) })
}

test("layout navigation classifies implicit assets and checks the final response", async () => {
  const result = { status: () => 200 }
  const events = transport(async bus => {
    bus.emit("response", { url: () => "https://preview.example.test/favicon.ico", status: () => 404 })
    bus.emit("requestfailed", { url: () => "https://preview.example.test/favicon.ico" })
    await Promise.resolve()
    return result
  })
  expect(await navigate(events, route, 1000)).toBe(result)
  const failed = transport(async () => ({ status: () => 503 }))
  await expect(navigate(failed, route, 1000)).rejects.toThrow(`Layout geometry route returned HTTP 503: ${route}`)
})

test("layout transport distinguishes HTTP failures, script errors and tagged inactivity", async () => {
  const pending = (event: string, payload: unknown) => transport(async bus => {
    bus.emit(event, payload)
    return new Promise(() => {})
  })
  await expect(navigate(pending("response", { url: () => route, status: () => 502 }), route, 1000))
    .rejects.toThrow(`browser failure before layout geometry capture: response ${route} HTTP 502`)
  await expect(navigate(pending("pageerror", new Error("load interrupted")), route, 1000))
    .rejects.toThrow("pageerror load interrupted")
  await expect(navigate(pending("console", { text: "loading" }), route, 10)).rejects.toMatchObject({
    opencorvusBrowserInactivity: true,
    message: "layout geometry navigate browser inactive for 10ms after console loading",
  })
})
