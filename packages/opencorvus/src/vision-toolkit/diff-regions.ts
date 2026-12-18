import { imageBounds, type ImageSize } from "./measurement"
import type { DiffRegionEntry, PixelBox } from "./protocol"

const DIFF_CLUSTER_CELL_PX = 32
const MAX_REPORTED_DIFF_REGIONS = 12

// One bit per column, starting at the left. An empty row is out of reach.
function fromLeft(mask: number) {
  return mask ? 31 - Math.clz32(mask & -mask) : DIFF_CLUSTER_CELL_PX
}

function createCells({ width, height }: ImageSize) {
  const cols = Math.ceil(width / DIFF_CLUSTER_CELL_PX)
  const rows = Math.ceil(height / DIFF_CLUSTER_CELL_PX)
  const cellCounts = new Int32Array(cols * rows)
  const cellMinX = new Int32Array(cols * rows).fill(width)
  const cellMinY = new Int32Array(cols * rows).fill(height)
  const cellMaxX = new Int32Array(cols * rows).fill(-1)
  const cellMaxY = new Int32Array(cols * rows).fill(-1)
  const cellFirst = new Int32Array(cols * rows)
  const masks = new Uint32Array(cols * rows * DIFF_CLUSTER_CELL_PX)

  function addRow(cell: number, y: number, start: number, mask: number, count: number) {
    const first = start + fromLeft(mask)
    const last = start + 31 - Math.clz32(mask)
    if (!cellCounts[cell]) {
      cellFirst[cell] = y * width + first
      cellMinY[cell] = y
    }
    cellCounts[cell]! += count
    if (first < cellMinX[cell]!) cellMinX[cell] = first
    if (last > cellMaxX[cell]!) cellMaxX[cell] = last
    cellMaxY[cell] = y
    const i = cell * DIFF_CLUSTER_CELL_PX + y % DIFF_CLUSTER_CELL_PX
    masks[i] = mask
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
    const upperEdge = dr === dc ? Math.clz32 : fromLeft
    const lowerEdge = dr === dc ? fromLeft : Math.clz32
    let nearest = DIFF_CLUSTER_CELL_PX
    for (let r = 0; r < DIFF_CLUSTER_CELL_PX; r++) {
      nearest = Math.min(nearest, lowerEdge(masks[lower + r]!))
      if (upperEdge(masks[upper + r]!) + 1 + nearest <= DIFF_CLUSTER_CELL_PX) return true
    }
    return false
  }
  return { addRow, connected, cols, rows, masks, cellCounts, cellFirst, cellMinX, cellMinY, cellMaxX, cellMaxY }
}

type Cells = ReturnType<typeof createCells>
type Cluster = { pixels: PixelBox; changedPixels: number; first: number; id: number }

function clusterDiffRegions({ width, height }: ImageSize, cells: Cells) {
  const { cols, rows, cellCounts, cellFirst, cellMinX, cellMinY, cellMaxX, cellMaxY } = cells
  const owner = new Uint32Array(cols * rows)
  const regions: Cluster[] = []
  const queue: number[] = []

  for (let start = 0; start < cellCounts.length; start++) {
    if (cellCounts[start] === 0 || owner[start]) continue
    const id = regions.length + 1
    owner[start] = id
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
          if (!owner[next] && cellCounts[next]! > 0 && cells.connected(curr, next, dr, dc)) {
            owner[next] = id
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
      regions.push({ pixels, changedPixels, first, id })
    }
  }

  regions.sort((a, b) => b.changedPixels - a.changedPixels || a.first - b.first)
  return { regions, owner }
}

type Samples<T = Uint8Array> = { original: T; rendered: T }

function rgba(pixels: Uint32Array, index: number) {
  return "#" + Buffer.from(pixels.buffer, pixels.byteOffset + index * 4, 4).toString("hex").toUpperCase()
}

// Coalesce identical horizontal runs across rows. A bounding box can contain
// gaps and even another component. Only visit hits belonging to this cluster.
function exactRectangles(
  region: Cluster, cells: Cells, owner: Uint32Array, width: number, samples: Samples<Uint32Array>, limit: number,
) {
  const { pixels, id } = region
  const { original, rendered } = samples
  const boxes: (PixelBox & { first: number })[] = []
  const equal = (i: number, j: number) => original[i] === original[j] && rendered[i] === rendered[j]
  function add(x: number, y: number, length: number) {
    const first = y * width + x
    for (const box of boxes) {
      if (box.x === x && box.width === length && box.y + box.height === y && equal(box.first, first)) {
        box.height++
        return true
      }
    }
    if (boxes.length === limit) return false
    boxes.push({ x, y, width: length, height: 1, first })
    return true
  }
  // Check each contiguous span in memory order. Dense fills should not pay
  // for searching the mask again at every individual pixel.
  function addSpan(y: number, start: number, end: number) {
    const offset = y * width
    while (start < end) {
      const a = original[offset + start]!
      const b = rendered[offset + start]!
      let x = start + 1
      while (x < end && original[offset + x] === a && rendered[offset + x] === b) x++
      if (!add(start, y, x - start)) return false
      start = x
    }
    return true
  }
  const left = Math.floor(pixels.x / DIFF_CLUSTER_CELL_PX)
  const right = Math.ceil((pixels.x + pixels.width) / DIFF_CLUSTER_CELL_PX)
  for (let y = pixels.y; y < pixels.y + pixels.height; y++) {
    const row = Math.floor(y / DIFF_CLUSTER_CELL_PX) * cells.cols
    let start = -1, end = -1
    for (let col = left; col < right; col++) {
      const cell = row + col
      if (owner[cell] !== id) continue
      let mask = cells.masks[cell * DIFF_CLUSTER_CELL_PX + y % DIFF_CLUSTER_CELL_PX]!
      while (mask) {
        // The next zero after the first hit ends this run. A shift by 32
        // wraps to zero in JavaScript, so stop explicitly at the cell edge.
        const bit = fromLeft(mask)
        const next = bit + fromLeft(~(mask >>> bit))
        const x = col * DIFF_CLUSTER_CELL_PX + bit
        if (x !== end) {
          if (start >= 0 && !addSpan(y, start, end)) return
          start = x
        }
        end = col * DIFF_CLUSTER_CELL_PX + next
        if (next === DIFF_CLUSTER_CELL_PX) break
        mask &= -1 << next
      }
    }
    if (start >= 0 && !addSpan(y, start, end)) return
  }
  return boxes.map(({ first, ...box }) => ({
    ...box, referenceRGBA: rgba(original, first), candidateRGBA: rgba(rendered, first),
  }))
}

function summarize(image: ImageSize, candidate: ImageSize, cells: Cells, samples?: Samples<Uint32Array>) {
  const { regions, owner } = clusterDiffRegions(image, cells)
  // Use spare report slots only. Never present a partial cover as exact.
  let remaining = MAX_REPORTED_DIFF_REGIONS - regions.length
  const listed = regions.slice(0, MAX_REPORTED_DIFF_REGIONS).map(region => {
    const { pixels, changedPixels, first } = region
    const entry: DiffRegionEntry = { ...imageBounds(pixels, image, candidate), changedPixels }
    if (!samples) return entry
    entry.sample = {
      x: first % image.width, y: Math.floor(first / image.width),
      referenceRGBA: rgba(samples.original, first), candidateRGBA: rgba(samples.rendered, first),
    }
    if (remaining > 0 && changedPixels > 1) {
      const rectangles = exactRectangles(region, cells, owner, image.width, samples, remaining)
      if (rectangles) {
        entry.rectangles = rectangles
        remaining -= rectangles.length
      }
    }
    return entry
  })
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

type NativeImage = ImageSize & { pixels: Uint8Array }

// Sample both ways. A reference center can fall between thin candidate marks,
// and a candidate center can likewise miss a thin mark in the reference.
// A shared flag counts the affected reference position once for all its pairs.
function nativeRows(image: ImageSize & Samples, reference: Uint32Array, candidate: NativeImage) {
  const { width, height, original } = image
  const { width: w, height: h, pixels } = candidate
  const native = new Uint32Array(pixels.buffer, pixels.byteOffset, w * h)
  const toCandidate = Uint32Array.from({ length: width }, (_, x) => Math.floor((x + 0.5) * w / width))
  const toReference = Uint32Array.from({ length: w }, (_, x) => Math.floor((x + 0.5) * width / w))
  const flags = new Uint8Array(width)
  const differs = (i: number, j: number) =>
    reference[i] !== native[j] && (original[i * 4 + 3] !== 0 || pixels[j * 4 + 3] !== 0)

  return (y: number) => {
    const row = y * width
    const nearest = Math.floor((y + 0.5) * h / height) * w
    for (let x = 0; x < width; x++) {
      flags[x] = differs(row + x, nearest + toCandidate[x]!) ? 1 : 0
    }
    // Candidate centers in [y, y+1) project to this row. Every candidate
    // pixel is visited once, even when the two aspect ratios are far apart.
    const end = Math.ceil((y + 1) * h / height - 0.5)
    for (let cy = Math.ceil(y * h / height - 0.5); cy < end; cy++) {
      const offset = cy * w
      for (let cx = 0; cx < w; cx++) {
        const x = toReference[cx]!
        if (differs(row + x, offset + cx)) flags[x] = 1
      }
    }
    return flags
  }
}

// Red marks always describe the aligned heatmap. The second set of cells
// holds unmarked exact changes at equal sizes, or native sample locations
// independent of the heatmap when the images have different resolutions.
export function summarizeDiffRegions(image: ImageSize & Samples, candidate: NativeImage, diff: Uint8Array) {
  const { width, height } = image
  const sameSize = width === candidate.width && height === candidate.height
  const { original, rendered } = image
  const a = new Uint32Array(original.buffer, original.byteOffset, width * height)
  const b = new Uint32Array(rendered.buffer, rendered.byteOffset, width * height)
  const heatmap = new Uint32Array(diff.buffer, diff.byteOffset, width * height)
  const marked = createCells(image)
  const sampleRow = sameSize ? undefined : nativeRows(image, a, candidate)
  let additional: Cells | undefined
  let markedPixels = 0, alphaChangedPixels = 0, additionalPixels = 0
  for (let y = 0; y < height; y++) {
    const native = sampleRow?.(y)
    const offset = y * width
    const row = Math.floor(y / DIFF_CLUSTER_CELL_PX) * marked.cols
    // Accumulate each cell's row locally, including sparse and interleaved marks.
    for (let start = 0, cell = row; start < width; start += DIFF_CLUSTER_CELL_PX, cell++) {
      const end = Math.min(start + DIFF_CLUSTER_CELL_PX, width)
      let hits = 0, hitMask = 0
      let extra = 0, extraMask = 0
      for (let x = start; x < end; x++) {
        const i = offset + x
        if (sameSize) {
          if (a[i] === b[i]) continue
          const p = i * 4 + 3
          if (original[p] === 0 && rendered[p] === 0) continue
          if (original[p] !== rendered[p]) alphaChangedPixels++
        }
        // Pixelmatch opaque red [255, 0, 0, 255] is the same word on either byte order.
        const red = heatmap[i] === 0xff0000ff
        if (red) {
          hits++
          hitMask |= 1 << (x - start)
        }
        if (native ? native[x] : !red) {
          extra++
          extraMask |= 1 << (x - start)
        }
      }
      markedPixels += hits
      if (hits) marked.addRow(cell, y, start, hitMask, hits)
      if (extra) {
        additional ??= createCells(image)
        additional.addRow(cell, y, start, extraMask, extra)
        additionalPixels += extra
      }
    }
  }

  const samples = sameSize ? { original: a, rendered: b } : undefined
  const visible = summarize(image, candidate, marked, samples)
  const other = additional && summarize(image, candidate, additional, samples)
  return {
    diffRegionCount: visible.listed.length + (visible.remaining?.count ?? 0),
    diffRegions: visible.listed,
    remainingDiffRegions: visible.remaining,
    exactChanges: sameSize ? {
      changedPixels: markedPixels + additionalPixels, alphaChangedPixels, unmarkedPixels: additionalPixels,
      unmarkedRegions: other?.listed ?? [],
      remainingUnmarkedRegions: other?.remaining ?? null,
    } : null,
    ...(!sameSize && {
      nativeSamples: {
        affectedReferencePixels: additionalPixels,
        regions: other?.listed ?? [],
        remainingRegions: other?.remaining ?? null,
      },
    }),
  }
}
