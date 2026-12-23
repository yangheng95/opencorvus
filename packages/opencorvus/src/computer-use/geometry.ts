import z from "zod"
import { ComputerUseError, type ComputerAction, type WindowBounds, type WindowId } from "./protocol"

const dimension = z.number().int().positive()
export const ObservationGeometrySchema = z.object({
  sourceWidth: dimension,
  sourceHeight: dimension,
  presentedWidth: dimension,
  presentedHeight: dimension,
  sourceRegion: z.object({
    x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), width: dimension, height: dimension,
  }),
}).refine(({ sourceWidth, sourceHeight, sourceRegion: r }) =>
  r.x + r.width <= sourceWidth && r.y + r.height <= sourceHeight)
export type ObservationGeometry = z.infer<typeof ObservationGeometrySchema>

export type ComputerObservation = {
  sessionId: string
  snapshotId: string
  version: string
  captureId?: string
} & (
  | {
      kind: "window"
      target: { pid: number; windowId: WindowId; appName: string; title: string }
      elements: Array<Record<string, unknown>>
      bounds: WindowBounds
      parentSnapshotId?: string
      geometry?: ObservationGeometry
      // Nested crops always reference the original capture.
      original?: { url: string; mime: string }
    }
  | {
      kind: "desktop"
      target: { displayId: string }
      observationDigest: string
      geometry: ObservationGeometry
    }
)

type Point = { x: number; y: number }

function boundsError() {
  return new ComputerUseError("COMPUTER_INPUT_OUT_OF_BOUNDS", "Expected a finite point or positive rectangle within the presented screenshot.")
}

export function observationGeometry(
  sourceWidth: number, sourceHeight: number,
  sourceRegion = { x: 0, y: 0, width: sourceWidth, height: sourceHeight },
  presented: { width: number; height: number } = sourceRegion,
): ObservationGeometry {
  const result = ObservationGeometrySchema.safeParse({
    sourceWidth, sourceHeight, sourceRegion, presentedWidth: presented.width, presentedHeight: presented.height,
  })
  if (!result.success) throw boundsError()
  return result.data
}

export function sourcePoint(geometry: ObservationGeometry, point: Point): Point {
  const { sourceRegion: region, presentedWidth, presentedHeight } = geometry
  const { x, y } = point
  if (!(x >= 0 && x < presentedWidth && y >= 0 && y < presentedHeight)) throw boundsError()
  return { x: region.x + x * region.width / presentedWidth, y: region.y + y * region.height / presentedHeight }
}

// Half-open pixel bounds. Round outward once, at the actual crop boundary.
export function zoomRegion(geometry: ObservationGeometry, rect: { x1: number; y1: number; x2: number; y2: number }): WindowBounds {
  const { x1, y1, x2, y2 } = rect
  const { sourceRegion: region, presentedWidth, presentedHeight } = geometry
  if (!(x2 > x1 && y2 > y1 && x2 <= presentedWidth && y2 <= presentedHeight)) throw boundsError()
  const start = sourcePoint(geometry, { x: x1, y: y1 })
  const x = Math.floor(start.x)
  const y = Math.floor(start.y)
  return { x, y, width: region.x + Math.ceil(x2 * region.width / presentedWidth) - x,
    height: region.y + Math.ceil(y2 * region.height / presentedHeight) - y }
}

export function mapActionCoordinates(action: ComputerAction, observation: ComputerObservation): ComputerAction {
  const map = (point: Point) => {
    if (!observation.geometry) throw new ComputerUseError("STALE_OBSERVATION", "Pixel input requires a screenshot. Observe with include_screenshot: true.")
    return sourcePoint(observation.geometry, point)
  }
  if (action.kind === "drag") return { ...action, from: map(action.from), to: map(action.to) }
  if (action.kind === "click" || action.kind === "double_click" || action.kind === "right_click" ||
      action.kind === "scroll" || action.kind === "move") {
    if ("element_token" in action && action.element_token && action.x === undefined && action.y === undefined) return action
    if (action.kind === "scroll" && action.scope === "window" && action.x === undefined && action.y === undefined) return action
    if (action.x === undefined || action.y === undefined || ("element_token" in action && action.element_token)) throw boundsError()
    return { ...action, ...map({ x: action.x, y: action.y }) }
  }
  return action
}
