import { imageBounds, type ImageSize } from "./measurement"
import type { DiffRegionEntry, PixelBox } from "./protocol"

const DIFF_CLUSTER_CELL_PX = 32
const MAX_REPORTED_DIFF_REGIONS = 12

function createCells({ width, height }: ImageSize) {
  const cols = Math.ceil(width / DIFF_CLUSTER_CELL_PX)
  const rows = Math.ceil(height / DIFF_CLUSTER_CELL_PX)
  const cellCounts = new Int32Array(cols * rows)
  const cellMinX = new Int32Array(cols * rows).fill(width)
  const cellMinY = new Int32Array(cols * rows).fill(height)
  const cellMaxX = new Int32Array(cols * rows).fill(-1)
  const cellMaxY = new Int32Array(cols * rows).fill(-1)
  const cellFirst = new Int32Array(cols * rows)
  // Keep only the extreme hits of each row for diagonal neighbor queries.
  // Offsets start at zero at the facing edge. Empty rows lie out of reach.
  const rowsPerGrid = cols * rows * DIFF_CLUSTER_CELL_PX
  const fromLeft = new Uint8Array(rowsPerGrid).fill(DIFF_CLUSTER_CELL_PX)
  const fromRight = new Uint8Array(rowsPerGrid).fill(DIFF_CLUSTER_CELL_PX)

  function addRow(cell: number, y: number, first: number, last: number, count: number) {
    if (!cellCounts[cell]) {
      cellFirst[cell] = y * width + first
      cellMinY[cell] = y
    }
    cellCounts[cell]! += count
    if (first < cellMinX[cell]!) cellMinX[cell] = first
    if (last > cellMaxX[cell]!) cellMaxX[cell] = last
    cellMaxY[cell] = y
    const i = cell * DIFF_CLUSTER_CELL_PX + y % DIFF_CLUSTER_CELL_PX
    fromLeft[i] = first % DIFF_CLUSTER_CELL_PX
    fromRight[i] = DIFF_CLUSTER_CELL_PX - 1 - last % DIFF_CLUSTER_CELL_PX
  }

  function connected(a: number, b: number, dr: number, dc: number) {
    if (cellMinX[a]! - cellMaxX[b]! > DIFF_CLUSTER_CELL_PX || cellMinX[b]! - cellMaxX[a]! > DIFF_CLUSTER_CELL_PX ||
        cellMinY[a]! - cellMaxY[b]! > DIFF_CLUSTER_CELL_PX || cellMinY[b]! - cellMaxY[a]! > DIFF_CLUSTER_CELL_PX) return false
    // In one row or column of cells the other axis is already within range.
    if (!dr || !dc) return true

    // For an upper-cell row r, only lower-cell rows 0..r can be within
    // vertical reach. Compare their nearest hit with this row's facing edge.
    const upper = Math.min(a, b) * DIFF_CLUSTER_CELL_PX
    const lower = Math.max(a, b) * DIFF_CLUSTER_CELL_PX
    const upperEdge = dr === dc ? fromRight : fromLeft
    const lowerEdge = dr === dc ? fromLeft : fromRight
    let nearest = DIFF_CLUSTER_CELL_PX
    for (let r = 0; r < DIFF_CLUSTER_CELL_PX; r++) {
      nearest = Math.min(nearest, lowerEdge[lower + r]!)
      if (upperEdge[upper + r]! + 1 + nearest <= DIFF_CLUSTER_CELL_PX) return true
    }
    return false
  }
  return { addRow, connected, cols, rows, cellCounts, cellFirst, cellMinX, cellMinY, cellMaxX, cellMaxY }
}

type Cells = ReturnType<typeof createCells>

function clusterDiffRegions({ width, height }: ImageSize, cells: Cells) {
  const { cols, rows, cellCounts, cellFirst, cellMinX, cellMinY, cellMaxX, cellMaxY } = cells
  const visited = new Uint8Array(cols * rows)
  const regions: { pixels: PixelBox; changedPixels: number; first: number }[] = []
  const queue: number[] = []

  for (let start = 0; start < cellCounts.length; start++) {
    if (cellCounts[start] === 0 || visited[start]) continue
    visited[start] = 1
    queue.length = 0
    queue.push(start)

    let minX = width
    let minY = height
    let maxX = -1
    let maxY = -1
    let changedPixels = 0
    let first = width * height

    while (queue.length > 0) {
      const curr = queue.pop()!
      changedPixels += cellCounts[curr]!
      first = Math.min(first, cellFirst[curr]!)
      if (cellMinX[curr]! < minX) minX = cellMinX[curr]!
      if (cellMinY[curr]! < minY) minY = cellMinY[curr]!
      if (cellMaxX[curr]! > maxX) maxX = cellMaxX[curr]!
      if (cellMaxY[curr]! > maxY) maxY = cellMaxY[curr]!

      const cr = Math.floor(curr / cols)
      const cc = curr % cols
      for (let dr = -1; dr <= 1; dr++) {
        const nr = cr + dr
        if (nr < 0 || nr >= rows) continue
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue
          const nc = cc + dc
          if (nc < 0 || nc >= cols) continue
          const next = nr * cols + nc
          if (!visited[next] && cellCounts[next]! > 0 && cells.connected(curr, next, dr, dc)) {
            visited[next] = 1
            queue.push(next)
          }
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      const pixels: PixelBox = {
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      }
      regions.push({ pixels, changedPixels, first })
    }
  }

  return regions.sort((a, b) => b.changedPixels - a.changedPixels || a.first - b.first)
}

type Samples = { original: Uint8Array; rendered: Uint8Array }

function rgba(pixels: Uint8Array, index: number) {
  return "#" + Buffer.from(pixels.buffer, pixels.byteOffset + index * 4, 4).toString("hex").toUpperCase()
}

function summarize(image: ImageSize, candidate: ImageSize, cells: Cells, samples?: Samples) {
  const regions = clusterDiffRegions(image, cells)
  const listed: DiffRegionEntry[] = regions.slice(0, MAX_REPORTED_DIFF_REGIONS).map(({ pixels, changedPixels, first }) => ({
    ...imageBounds(pixels, image, candidate),
    changedPixels,
    ...(samples && {
      sample: {
        x: first % image.width, y: Math.floor(first / image.width),
        referenceRGBA: rgba(samples.original, first), candidateRGBA: rgba(samples.rendered, first),
      },
    }),
  }))
  const count = regions.length - listed.length
  if (!count) return { listed, remaining: null }

  // The enclosing box can also contain gaps and already listed regions.
  // Only the omitted clusters contribute to its changed sample count.
  let x = image.width, y = image.height, right = 0, bottom = 0, changedPixels = 0
  for (let i = listed.length; i < regions.length; i++) {
    const region = regions[i]!
    const box = region.pixels
    x = Math.min(x, box.x)
    y = Math.min(y, box.y)
    right = Math.max(right, box.x + box.width)
    bottom = Math.max(bottom, box.y + box.height)
    changedPixels += region.changedPixels
  }
  const pixels = { x, y, width: right - x, height: bottom - y }
  const bounds = imageBounds(pixels, image, candidate)
  return { listed, remaining: { count, changedPixels, bounds } }
}

// Scan the worker's own two aligned, transferred samples before returning the
// heatmap. Only equal-size originals can supply exact, unresampled colors.
export function summarizeDiffRegions(image: ImageSize & Samples, candidate: ImageSize, diff: Uint8Array) {
  const { width, height } = image
  const sameSize = width === candidate.width && height === candidate.height
  const { original, rendered } = image
  const a = new Uint32Array(original.buffer, original.byteOffset, width * height)
  const b = new Uint32Array(rendered.buffer, rendered.byteOffset, width * height)
  const heatmap = new Uint32Array(diff.buffer, diff.byteOffset, width * height)
  const marked = createCells(image)
  let unmarked: Cells | undefined
  let changedPixels = 0, alphaChangedPixels = 0, unmarkedPixels = 0
  for (let y = 0; y < height; y++) {
    const offset = y * width
    const row = Math.floor(y / DIFF_CLUSTER_CELL_PX) * marked.cols
    // Accumulate each cell's row locally, including sparse and interleaved marks.
    for (let start = 0, cell = row; start < width; start += DIFF_CLUSTER_CELL_PX, cell++) {
      const end = Math.min(start + DIFF_CLUSTER_CELL_PX, width)
      let hits = 0, first = 0, last = 0
      let subtle = 0, firstSubtle = 0, lastSubtle = 0
      for (let x = start; x < end; x++) {
        const i = offset + x
        if (a[i] === b[i]) continue
        if (sameSize) {
          const p = i * 4 + 3
          if (original[p] === 0 && rendered[p] === 0) continue
          if (original[p] !== rendered[p]) alphaChangedPixels++
        }
        // Pixelmatch opaque red [255, 0, 0, 255] is the same word on either byte order.
        if (heatmap[i] === 0xff0000ff) {
          if (hits++ === 0) first = x
          last = x
        } else if (sameSize) {
          if (subtle++ === 0) firstSubtle = x
          lastSubtle = x
        }
      }
      changedPixels += hits + subtle
      if (hits) marked.addRow(cell, y, first, last, hits)
      if (subtle) {
        unmarked ??= createCells(image)
        unmarked.addRow(cell, y, firstSubtle, lastSubtle, subtle)
        unmarkedPixels += subtle
      }
    }
  }

  const visible = summarize(image, candidate, marked, sameSize ? image : undefined)
  const other = unmarked && summarize(image, candidate, unmarked, image)
  return {
    diffRegionCount: visible.listed.length + (visible.remaining?.count ?? 0),
    diffRegions: visible.listed,
    remainingDiffRegions: visible.remaining,
    exactChanges: sameSize ? {
      changedPixels, alphaChangedPixels, unmarkedPixels,
      unmarkedRegions: other?.listed ?? [],
      remainingUnmarkedRegions: other?.remaining ?? null,
    } : null,
  }
}
