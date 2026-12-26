import { expect, test } from "bun:test"
import { Config } from "@/config/config"
import { PNG } from "pngjs"
import { Instance } from "@/project/instance"
import { ComputerUseService } from "@/computer-use/service"
import { ComputerActionSchema, ComputerObserveParamsSchema, ComputerUseError, validateDelivery } from "@/computer-use/protocol"
import type { ComputerBackend } from "@/computer-use/backend"
import { tmpdir } from "../fixture/fixture"

const owner = "conversation"
const options = { config: Config.Info.parse({}) }
const target = { pid: 4127, window_id: "18446744073709551610" }
const window = { ...target, app_name: "Editor", title: "Note", z_index: 1, minimized: false,
  is_on_screen: true, bounds: { x: 200, y: 60, width: 200, height: 100 } }
const image = PNG.sync.write(new PNG({ width: 200, height: 100 })).toString("base64")

async function attached() {
  const backend: ComputerBackend = {
    async startSession() { return { driverVersion: "0.84.1" } },
    async getSession() {},
    async endSession() {},
    async healthReport() { return {} },
    async listApps() { return [] },
    async listWindows() { return [window] },
    async getWindowState({ includeScreenshot }) {
      return { ...window, tree_markdown: "[1] Edit", elements: [{ element_index: 1, element_token: "editor" }],
        elementCount: 1, ...(includeScreenshot ? { screenshotBase64: image } : {}) }
    },
    async getDesktopState() {
      return { display_id: "primary", captureId: "primary-1", screenshotBase64: image }
    },
    async executeAction(input) { return input },
    async dispose() {},
  }
  const service = new ComputerUseService(backend)
  const session_id = JSON.parse((await service.session(owner, { action: "attach" }, options)).output).sessionId
  const observe = async (include_screenshot = false) => {
    const result = await service.observe(owner, ComputerObserveParamsSchema.parse({ session_id, ...target, include_screenshot }), options)
    return JSON.parse(result.output.split("\n\n")[0]!)
  }
  const action = ComputerActionSchema.parse({ kind: "click", element_index: 1 })
  return { backend, service, session_id, observe, action }
}

test("Windows modified clicks require an explicit foreground authorization request", () => {
  const input = { kind: "click", x: 10, y: 20, modifiers: ["ctrl"] }
  const background = ComputerActionSchema.parse(input)
  expect(() => validateDelivery(background, "win32")).toThrow(expect.objectContaining({
    code: "COMPUTER_BACKGROUND_UNAVAILABLE", details: expect.objectContaining({ required_delivery_mode: "foreground" }),
  }))
  const foreground = ComputerActionSchema.parse({ ...input, delivery_mode: "foreground" })
  validateDelivery(foreground, "win32")
  expect(foreground).toMatchObject({ modifiers: ["ctrl"], delivery_mode: "foreground" })
})

test("a crop binds a new snapshot and maps local points to the exact source window", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({ directory: project.path, fn: async () => {
    const { service, observe, session_id } = await attached()
    const full = await observe(true)
    const result = await service.observe(owner, ComputerObserveParamsSchema.parse({
      mode: "zoom", session_id, ...target, snapshot_id: full.snapshot_id, region: { x1: 24, y1: 16, x2: 124, y2: 56 },
    }), options)
    const zoom = JSON.parse(result.output)
    expect(zoom.snapshot_id).toMatch(/^zsnap_/)
    expect(zoom).toMatchObject({
      parent_snapshot_id: full.snapshot_id, version: full.version,
      screenshot: { attachmentUrl: result.attachments![0]!.url, geometry: {
        sourceWidth: 200, sourceHeight: 100, presentedWidth: 100, presentedHeight: 40,
        sourceRegion: { x: 24, y: 16, width: 100, height: 40 },
      } },
    })
    const actions = [ComputerActionSchema.parse({ kind: "click", x: 3, y: 4 })]
    await expect(service.act(owner, { session_id, snapshot_id: full.snapshot_id, actions, return_observe: "none" }, options))
      .rejects.toMatchObject({ code: "STALE_OBSERVATION", details: {
        suppliedSnapshotId: full.snapshot_id, currentObservation: { snapshotId: zoom.snapshot_id },
        expectedVersion: full.version, currentVersion: full.version, targetExists: true,
      } })
    const receipt = await service.act(owner, { session_id, snapshot_id: zoom.snapshot_id, actions, return_observe: "none" }, options)
    expect(JSON.parse(receipt.output)).toMatchObject({ completed_actions: [{ detail: { action: { ...target, x: 27, y: 20 } } }] })
    await service.session(owner, { session_id, action: "escalate_desktop", reason: "no_window_target" }, options)
    const desktop = await service.observe(owner, ComputerObserveParamsSchema.parse({ session_id, mode: "desktop" }), options)
    const desktopAct = await service.act(owner, { session_id, snapshot_id: JSON.parse(desktop.output).snapshot_id,
      actions: [
        ComputerActionSchema.parse({ kind: "click", scope: "desktop", x: 3, y: 4 }),
        ComputerActionSchema.parse({ kind: "click", scope: "desktop", x: 5, y: 6 }),
      ], return_observe: "screenshot" }, options)
    const parsedDesktopAct = JSON.parse(desktopAct.output)
    expect(parsedDesktopAct).toMatchObject({
      completed_actions: [
        { detail: { displayId: "primary", captureId: "primary-1" } },
        { detail: { displayId: "primary" } },
      ],
      observe: { mode: "desktop", screenshot: { geometry: { presentedWidth: 200 } } },
    })
    expect(parsedDesktopAct.completed_actions[1].detail).toEqual({
      sessionId: session_id, displayId: "primary",
      action: ComputerActionSchema.parse({ kind: "click", scope: "desktop", x: 5, y: 6 }),
    })
    await service.disposeAll()
  } })
})

test("peer dispatch changes the exact lease, and restart requests a new native session", async () => {
  const first = await attached()
  const second = await attached()
  const previous = await first.observe()
  const peer = await second.observe()
  const result = await second.service.act(owner, { session_id: second.session_id, snapshot_id: peer.snapshot_id,
    actions: [second.action], return_observe: "tree" }, options)
  const current = JSON.parse(result.output.split("\n\n")[0]!).observe
  const input = { session_id: first.session_id, snapshot_id: previous.snapshot_id, actions: [first.action], return_observe: "none" as const }
  await expect(first.service.act(owner, input, options)).rejects.toMatchObject({ code: "STALE_OBSERVATION", details: {
    expectedVersion: previous.version, currentVersion: current.version, targetExists: true, observationRequired: true,
  } })
  await first.service.disposeAll()
  const restart = new ComputerUseService(first.backend)
  await expect(restart.act(owner, input, options)).rejects.toMatchObject({ code: "COMPUTER_SESSION_NOT_FOUND" })
  await second.service.disposeAll()
  await restart.disposeAll()
})

test("takeover, unknown native outcome and failed readback retain the dispatched prefix", async () => {
  const { service, backend, observe, action, session_id } = await attached()
  const batch = async () => {
    const snapshot_id = (await observe()).snapshot_id
    const result = await service.act(owner, { session_id, snapshot_id, actions: [action, action], return_observe: "tree" }, options)
    return JSON.parse(result.output.split("\n\n")[0]!)
  }
  backend.executeAction = async () => {
    await service.takeover(owner)
    return { effect: "Confirmed" }
  }
  expect(await batch()).toMatchObject({
    completed_actions: [{ index: 0, detail: { effect: "Confirmed" } }],
    failed_action: { index: 1, code: "COMPUTER_RUN_REVOKED" },
  })
  service.returnControl(owner)
  let step = 0
  backend.executeAction = async () => {
    if (++step === 1) return { effect: "Confirmed" }
    backend.getWindowState = async () => { throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "readback unavailable") }
    throw new ComputerUseError("COMPUTER_OUTCOME_UNKNOWN", "lost reply")
  }
  expect(await batch()).toMatchObject({
    completed_actions: [{ index: 0, detail: { effect: "Confirmed" } }],
    failed_action: { index: 1, code: "COMPUTER_OUTCOME_UNKNOWN" },
    observe_error: { code: "COMPUTER_BACKEND_ERROR", message: "readback unavailable" },
  })
  await service.disposeAll()
})

test("the desktop overview reads allowed roots and window-only sessions retain their scope", async () => {
  const { backend, service } = await attached()
  backend.listWindows = async () => [window, { ...window, pid: process.pid, window_id: "31", app_name: "OpenCorvus" }]
  const overview = await service.discover(owner, { action: "desktop_tree", on_screen_only: true }, options)
  expect(overview.output).toContain("[1] Edit")
  const pinned = await service.session("pinned", { action: "attach", capture_scope: "window" }, options)
  await expect(service.session("pinned", { session_id: JSON.parse(pinned.output).sessionId, action: "escalate_desktop",
    reason: "no_window_target" }, options)).rejects.toMatchObject({ code: "COMPUTER_DESKTOP_NOT_ESCALATED" })
  await service.disposeAll()
})

test("an expired native session is replaced at attach with a fresh window-only observation lifetime", async () => {
  const { backend, service, session_id } = await attached()
  backend.getSession = async () => { throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", "ended") }
  const attachedAgain = JSON.parse((await service.session(owner, { action: "attach" }, options)).output)
  expect(attachedAgain).toMatchObject({ effectiveScope: "window", freshObservationRequired: true })
  await expect(service.session(owner, { action: "status", session_id }, options))
    .rejects.toMatchObject({ code: "COMPUTER_SESSION_NOT_FOUND", details: { sessionId: session_id } })
  await service.disposeAll()
})
