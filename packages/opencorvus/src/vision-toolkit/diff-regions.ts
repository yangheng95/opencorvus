import { pixelRgbaHex } from "@/util/image-region"
import { imageBounds, type ImageSize } from "./measurement"
import type { DiffRegionEntry, PixelBox } from "./protocol"

const DIFF_CLUSTER_CELL_PX = 32
const MAX_REPORTED_DIFF_REGIONS = 12
// Pixelmatch opaque red [255, 0, 0, 255] is the same word on either byte order.
export const PIXELMATCH_RED = 0xff0000ff

// One bit per column, starting at the left. An empty row is out of reach.
function fromLeft(mask: number) {
  return mask ? 31 - Math.clz32(mask & -mask) : DIFF_CLUSTER_CELL_PX
}

function runLength(mask: number, bit: number) {
  return fromLeft(~(mask >>> bit))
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

type ColorBox = PixelBox & { first: number }
type Patch = Pick<ColorBox, "first" | "width" | "height">

function patchOrder(first: number, width: number, height: number, other: Patch) {
  return other.width * other.height - width * height || first - other.first || other.width - width
}

function describePatch({ first, width, height }: Patch, stride: number, samples: Samples<Uint32Array>) {
  return {
    x: first % stride, y: Math.floor(first / stride), width, height,
    referenceRGBA: pixelRgbaHex(samples.original, first), candidateRGBA: pixelRgbaHex(samples.rendered, first),
  }
}

function sampleTracker(equal: (i: number, j: number) => boolean, limit: number) {
  // A cluster may contain millions of different pairs. Bound the shortlist
  // by the report budget and allocate only when a candidate improves it.
  // Reserve one extra place until the primary sample's color pair is known.
  const patches: Patch[] = []
  function retain(first: number, width: number, height: number) {
    const cutoff = patches[limit]
    if (cutoff && patchOrder(first, width, height, cutoff) >= 0) return
    let at = 0
    while (at < patches.length) {
      const other = patches[at]!
      if (equal(first, other.first)) {
        if (patchOrder(first, width, height, other) >= 0) return
        break
      }
      at++
    }
    if (at > limit) at = limit
    while (at && patchOrder(first, width, height, patches[at - 1]!) < 0) {
      patches[at] = patches[at - 1]!
      at--
    }
    patches[at] = { first, width, height }
  }

  return { patches, retain }
}

// A long vertical stroke with attached ticks can split into many row runs.
// Between consecutive x edges every column is identical. Sweep these strips
// in the existing top-to-bottom order, without revisiting the source pixels.
function columnCover(rows: ColorBox[], equal: (a: number, b: number) => boolean, limit: number) {
  const edges = new Set<number>()
  for (const box of rows) {
    edges.add(box.x)
    edges.add(box.x + box.width)
  }
  const cuts = [...edges].sort((a, b) => a - b)
  const columns: ColorBox[] = []
  for (let i = 1; i < cuts.length; i++) {
    const x = cuts[i - 1]!
    const width = cuts[i]! - x
    const runs: ColorBox[] = []
    for (const box of rows) {
      if (box.x > x || box.x + box.width <= x) continue
      const prev = runs.at(-1)
      if (prev && prev.y + prev.height === box.y && equal(prev.first, box.first)) {
        prev.height += box.height
      } else {
        runs.push({ x, width, y: box.y, height: box.height, first: box.first })
      }
    }
    for (const run of runs) {
      const prev = columns.find(box => box.x + box.width === x && box.y === run.y &&
        box.height === run.height && equal(box.first, run.first))
      if (prev) prev.width += width
      else {
        if (columns.length === limit) return
        columns.push(run)
      }
    }
  }
  return columns.sort((a, b) => a.y - b.y || a.x - b.x)
}

// Coalesce identical horizontal runs across rows. A bounding box can contain
// gaps and even another component. Only visit hits belonging to this cluster.
function measureRegion(
  region: Cluster, cells: Cells, owner: Uint32Array, width: number, samples: Samples<Uint32Array>, limit: number,
  sampleLimit: number,
) {
  const { pixels, id } = region
  const { original, rendered } = samples
  const boxes: ColorBox[] = []
  const equal = (i: number, j: number) => original[i] === original[j] && rendered[i] === rendered[j]
  const { patches, retain } = sampleTracker(equal, sampleLimit)
  const best = { first: region.first, width: 1, height: 1 }
  const interior = { first: 0, width: 0, height: 0 }
  const last = new Uint32Array(pixels.width)
  const heights = new Uint32Array(pixels.width)
  const lefts = new Uint32Array(pixels.width)
  const levels = new Uint32Array(pixels.width)
  let complete = limit >= 2
  function add(x: number, y: number, length: number, depth: number) {
    const first = y * width + x
    for (const box of boxes) {
      if (box.x === x && box.width === length && box.y + box.height === y && equal(box.first, first)) {
        box.height += depth
        return true
      }
    }
    // In any cover of k rectangles, a new horizontal run either contains
    // a rectangle's top edge or borders an ended rectangle on its left or
    // right. Each rectangle can therefore start at most three such runs.
    if (boxes.length === 3 * limit) return false
    boxes.push({ x, y, width: length, height: depth, first })
    return true
  }
  // Check each contiguous span in memory order. Dense fills should not pay
  // for searching the mask again at every individual pixel.
  function addSpan(y: number, start: number, end: number, depth: number) {
    const offset = y * width
    while (start < end) {
      // Once a full cover is out of reach, skip isolated color pairs.
      // They cannot improve the initial single-pixel sample or extend a
      // vertical streak above or below this row.
      if (!complete && depth === 1) {
        while (start < end) {
          const i = offset + start
          const a = original[i], b = rendered[i]
          if ((start + 1 < end && original[i + 1] === a && rendered[i + 1] === b) ||
              (y > pixels.y && original[i - width] === a && rendered[i - width] === b) ||
              (y + 1 < bottom && original[i + width] === a && rendered[i + width] === b)) break
          start++
        }
        if (start === end) break
      }
      const a = original[offset + start]!
      const b = rendered[offset + start]!
      // Detect the run boundary while updating column heights. A change in
      // either color closes the stack without consuming the next run.
      let x = start, size = 0
      interior.width = 0
      while (true) {
        let height = 0
        if (x < end && original[offset + x] === a && rendered[offset + x] === b) {
          const col = x - pixels.x
          const above = offset + x - width
          const joins = y > pixels.y && last[col] === y && original[above] === a && rendered[above] === b
          height = joins ? heights[col]! + depth : depth
          last[col] = y + depth
          heights[col] = height
        }
        let left = x
        while (size && levels[size - 1]! > height) {
          size--
          left = lefts[size]!
          const h = levels[size]!, w = x - left
          const first = (y + depth - h) * width + left
          if (patchOrder(first, w, h, best) < 0) {
            best.first = first
            best.width = w
            best.height = h
          }
          // All rectangles closed in this run have the same color pair.
          // A thin stroke may win overall but cannot displace an interior.
          if (sampleLimit && w > 1 && h > 1 && patchOrder(first, w, h, interior) < 0) {
            interior.first = first
            interior.width = w
            interior.height = h
          }
        }
        if (!height) break
        x++
        if (!size || levels[size - 1]! < height) {
          lefts[size] = left
          levels[size++] = height
        }
      }
      if (interior.width) retain(interior.first, interior.width, interior.height)
      if (complete) complete = add(start, y, x - start, depth)
      start = x
    }
  }
  const left = Math.floor(pixels.x / DIFF_CLUSTER_CELL_PX)
  const right = Math.ceil((pixels.x + pixels.width) / DIFF_CLUSTER_CELL_PX)
  const bottom = pixels.y + pixels.height

  function hits(y: number, col: number) {
    const cell = Math.floor(y / DIFF_CLUSTER_CELL_PX) * cells.cols + col
    return owner[cell] === id ? cells.masks[cell * DIFF_CLUSTER_CELL_PX + y % DIFF_CLUSTER_CELL_PX]! : 0
  }

  // Equal adjacent rows can be processed as one band. Only compare occupied
  // cells, since other clusters may lie inside the bounding box.
  function repeats(y: number) {
    for (let col = left; col < right; col++) {
      const mask = hits(y, col)
      if (mask !== hits(y - 1, col)) return false
      if (!mask) continue
      const base = y * width + col * DIFF_CLUSTER_CELL_PX
      const end = base + DIFF_CLUSTER_CELL_PX - Math.clz32(mask)
      for (let i = base + fromLeft(mask); i < end; i++) {
        if (original[i] !== original[i - width] || rendered[i] !== rendered[i - width]) return false
      }
    }
    return true
  }

  for (let y = pixels.y; y < bottom;) {
    let depth = 1
    while (y + depth < bottom && repeats(y + depth)) depth++
    let start = -1, end = -1
    for (let col = left; col < right; col++) {
      let mask = hits(y, col)
      while (mask) {
        // The next zero after the first hit ends this run. A shift by 32
        // wraps to zero in JavaScript, so stop explicitly at the cell edge.
        const bit = fromLeft(mask)
        const next = bit + runLength(mask, bit)
        const x = col * DIFF_CLUSTER_CELL_PX + bit
        if (x !== end) {
          if (start >= 0) addSpan(y, start, end, depth)
          start = x
        }
        end = col * DIFF_CLUSTER_CELL_PX + next
        if (next === DIFF_CLUSTER_CELL_PX) break
        mask &= -1 << next
      }
    }
    if (start >= 0) addSpan(y, start, end, depth)
    y += depth
  }
  const sample = describePatch(best, width, samples)
  const other = patches.filter(p => !equal(p.first, best.first))
  if (!complete || boxes.length === 1) return { sample, other }
  // Equal counts retain the row decomposition and its reading order.
  const columns = boxes.length > 2 ? columnCover(boxes, equal, Math.min(limit, boxes.length - 1)) : undefined
  const cover = columns ?? boxes
  if (cover.length > limit) return { sample, other }
  const rectangles = cover.map(({ first, ...box }) => ({
    ...box, referenceRGBA: pixelRgbaHex(original, first), candidateRGBA: pixelRgbaHex(rendered, first),
  }))
  return { sample, other, rectangles }
}

// The sample is included with each listed cluster. Spend spare slots
// on whole covers that explain the most additional pixels.
function addDetails(group: ReturnType<typeof summarize>, width: number, samples: Samples<Uint32Array>, sampleLimit: number) {
  const { listed, regions, cells, owner } = group
  const limit = MAX_REPORTED_DIFF_REGIONS - listed.length
  const partial: { entry: DiffRegionEntry; patch: Patch }[] = []
  type Detail = { entry: DiffRegionEntry; rectangles: NonNullable<DiffRegionEntry["rectangles"]> }
  const best = Array.from({ length: limit + 1 }, () => ({ gain: 0, details: [] as Detail[] }))
  // Visit in reverse so an equal score favors the earlier cluster. Descending
  // capacity keeps each cluster eligible only once in a given plan.
  for (let i = listed.length - 1; i >= 0; i--) {
    const entry = listed[i]!
    const { sample, other, rectangles } = measureRegion(regions[i]!, cells, owner, width, samples, limit, sampleLimit)
    entry.sample = sample
    for (const patch of other) partial.push({ entry, patch })
    if (!rectangles) continue
    const extra = entry.changedPixels - sample.width * sample.height
    for (let slots = limit; slots >= rectangles.length; slots--) {
      const rest = best[slots - rectangles.length]!
      const gain = rest.gain + extra
      if (gain >= best[slots]!.gain) best[slots] = { gain, details: [{ entry, rectangles }, ...rest.details] }
    }
  }
  let remaining = limit
  for (const { entry, rectangles } of best[limit]!.details) {
    entry.rectangles = rectangles
    remaining -= rectangles.length
  }
  const candidates = partial.filter(({ entry }) => !entry.rectangles)
  candidates.sort(({ patch: a }, { patch: b }) => patchOrder(a.first, a.width, a.height, b))
  return { remaining, candidates }
}

function addSamples(
  marked: ReturnType<typeof summarize>, unmarked: ReturnType<typeof summarize> | undefined,
  width: number, samples: Samples<Uint32Array>,
) {
  const groups = (unmarked ? [marked, unmarked] : [marked]).filter(group => group.listed.length)
  // Shortlist during the same pixel pass. Only nonempty lists contribute slots.
  const capacity = groups.reduce((sum, group) => sum + MAX_REPORTED_DIFF_REGIONS - group.listed.length, 0)
  const plans = groups.map(group => addDetails(group, width, samples, capacity))
  // Each list keeps its clusters, complete covers and best color samples.
  // Only slots that the other list cannot use may cross the boundary.
  for (const [index, plan] of plans.entries()) {
    const peer = plans[1 - index]
    const spare = peer ? Math.max(0, peer.remaining - peer.candidates.length) : 0
    for (const { entry, patch } of plan.candidates.slice(0, plan.remaining + spare)) {
      entry.additionalSamples ??= []
      entry.additionalSamples.push(describePatch(patch, width, samples))
    }
  }
}

function summarize(image: ImageSize, candidate: ImageSize, cells: Cells) {
  const { regions, owner } = clusterDiffRegions(image, cells)
  const listed: DiffRegionEntry[] = regions.slice(0, MAX_REPORTED_DIFF_REGIONS).map(({ pixels, changedPixels }) => ({
    ...imageBounds(pixels, image, candidate), changedPixels,
  }))
  const count = regions.length - listed.length
  if (!count) return { listed, cells, regions, owner, remaining: null }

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
  return { listed, cells, regions, owner, remaining: { count, changedPixels, bounds } }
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
        const red = heatmap[i] === PIXELMATCH_RED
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

  const visible = summarize(image, candidate, marked)
  const other = additional && summarize(image, candidate, additional)
  if (sameSize) addSamples(visible, other, width, { original: a, rendered: b })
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
