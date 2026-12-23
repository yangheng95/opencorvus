import { expect, test } from "bun:test"
import { mapActionCoordinates, observationGeometry, sourcePoint, zoomRegion, type ComputerObservation } from "@/computer-use/geometry"
import { ComputerActionSchema, ComputerObserveParamsSchema } from "@/computer-use/protocol"

test("scaled crops invert each axis once and compose nested half-open source rectangles", () => {
  const region = { x: 120, y: 80, width: 960, height: 540 }
  const geometry = observationGeometry(1920, 1080, region, { width: 480, height: 270 })
  expect(sourcePoint(geometry, { x: 240, y: 135 })).toEqual({ x: 600, y: 350 })
  expect(zoomRegion(geometry, { x1: 0.4, y1: 1, x2: 479.7, y2: 270 })).toEqual({
    x: 120, y: 82, width: 960, height: 538,
  })
})

test("zoom requires strictly increasing finite corners within the presented canvas", () => {
  const geometry = observationGeometry(20, 10)
  for (const region of [{ x1: 4, x2: 4, y1: 1, y2: 5 }, { x1: 1, x2: 7, y1: 5, y2: 4 }]) {
    const parsed = ComputerObserveParamsSchema.safeParse({ session_id: "cs_zoom", mode: "zoom", region })
    expect(parsed.error?.issues).toMatchObject([{ code: "custom", path: ["region"] }])
  }
  for (const x2 of [21, Infinity, NaN]) {
    expect(() => zoomRegion(geometry, { x1: 0, y1: 1, x2, y2: 10 })).toThrow(expect.objectContaining({ code: "COMPUTER_INPUT_OUT_OF_BOUNDS" }))
  }
})

test("window scroll without pixel coordinates passes through tree-only observations while partial or desktop omission maps to COMPUTER_INPUT_OUT_OF_BOUNDS", () => {
  const windowObs: ComputerObservation = {
    sessionId: "cs_scroll",
    snapshotId: "wsnap_1",
    version: "v1",
    kind: "window",
    target: { pid: 100, windowId: "42", appName: "app", title: "Window" },
    elements: [],
    bounds: { x: 0, y: 0, width: 800, height: 600 },
  }
  const windowScroll = ComputerActionSchema.parse({
    kind: "scroll",
    scope: "window",
    pid: 100,
    window_id: "42",
    direction: "down",
    amount: 5,
  })
  expect(mapActionCoordinates(windowScroll, windowObs)).toEqual(windowScroll)

  const partialWindowScroll = ComputerActionSchema.parse({
    kind: "scroll",
    scope: "window",
    pid: 100,
    window_id: "42",
    x: 10,
    direction: "down",
    amount: 3,
  })
  expect(() => mapActionCoordinates(partialWindowScroll, windowObs)).toThrow(
    expect.objectContaining({ code: "COMPUTER_INPUT_OUT_OF_BOUNDS" }),
  )

  const desktopObs: ComputerObservation = {
    sessionId: "cs_scroll",
    snapshotId: "csnap_1",
    version: "v1",
    kind: "desktop",
    target: { displayId: "primary" },
    observationDigest: "a".repeat(64),
    geometry: observationGeometry(1920, 1080),
  }
  const desktopScroll = ComputerActionSchema.parse({
    kind: "scroll",
    scope: "desktop",
    direction: "down",
    amount: 3,
  })
  expect(() => mapActionCoordinates(desktopScroll, desktopObs)).toThrow(
    expect.objectContaining({ code: "COMPUTER_INPUT_OUT_OF_BOUNDS" }),
  )
})
