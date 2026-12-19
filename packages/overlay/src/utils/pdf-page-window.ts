export type PdfAnchor = { x: number; y: number }

const clamp = (x: number) => Math.max(0, Math.min(1, x))

export function pdfAnchor(x: number, y: number, clockwise = 0): PdfAnchor {
  let point = { x: clamp(x), y: clamp(y) }
  for (let angle = (clockwise % 360 + 360) % 360; angle >= 90; angle -= 90)
    point = { x: 1 - point.y, y: point.x }
  return point
}

export function pdfPageWindow(visible: Iterable<number>, count: number) {
  const window = new Set<number>()
  for (const page of visible) {
    for (let n = Math.max(1, page - 1); n <= Math.min(count, page + 1); n++) window.add(n)
  }
  return window
}

type Purpose = "main" | "thumbnail"
type Request = {
  kind: Purpose
  width: number
  height: number
  ratio: number
  signal: AbortSignal
  continuousHeight?: number
}
type Lease = {
  width: number
  height: number
  settle: () => void
  release: () => void
}

const totalPixels = 24_000_000
const mainPixels = 8_000_000
export const thumbnailEdge = 320

/** One reader pool spans both modes, thumbnails and retiring source generations.
 * A settled job returns its slot. Its backing store stays charged until cleared. */
export function pdfRenderPool() {
  const running = { main: 0, thumbnail: 0 }
  const queue: { request: Request; grant: (lease: Lease) => void }[] = []
  let pixels = 0
  function pump() {
    while (queue.length) {
      let index = queue.findIndex(item => item.request.kind === "main" && running.main < 2)
      if (index < 0) index = queue.findIndex(item => item.request.kind === "thumbnail" && running.thumbnail < 1)
      if (index < 0) return
      const { request, grant } = queue[index]
      const { kind, width, height, ratio, continuousHeight } = request
      // At most two partial pages and two neighbours in addition to the
      // viewport's worth of full pages. Keep room for small rail canvases.
      const share = continuousHeight ? 22_000_000 / (4 + continuousHeight / height) : mainPixels
      const cap = Math.max(1, Math.floor(Math.min(mainPixels, share)))
      const limit = Math.min(totalPixels - pixels, cap)
      // Wait for retiring canvases instead of pinning a nearly empty bitmap.
      if (limit < Math.min(cap, Math.ceil(width * height))) return
      const scale = Math.min(ratio, Math.sqrt(limit / (width * height)),
        (kind === "thumbnail" ? thumbnailEdge : Math.min(limit, 16384)) / Math.max(width, height))
      const w = Math.max(1, Math.floor(width * scale))
      const h = Math.max(1, Math.floor(height * scale))
      const cost = w * h
      if (cost > limit) return
      queue.splice(index, 1)
      pixels += cost
      running[kind]++
      let settled = false, released = false
      grant({
        width: w, height: h,
        settle() {
          if (settled) return
          settled = true
          running[kind]--
          pump()
        },
        release() {
          if (!settled) throw new Error("render-pending")
          if (released) return
          released = true
          pixels -= cost
          pump()
        },
      })
    }
  }
  return {
    get pixels() { return pixels },
    acquire(request: Request) {
      return new Promise<Lease>((resolve, reject) => {
        const { signal, width, height, ratio } = request
        signal.throwIfAborted()
        if (![width, height, width * height, ratio].every(n => Number.isFinite(n) && n > 0)) throw new RangeError("invalid-page-size")
        const item = { request, grant(lease: Lease) {
          signal.removeEventListener("abort", cancel)
          resolve(lease)
        } }
        const cancel = () => {
          queue.splice(queue.indexOf(item), 1)
          reject(signal.reason)
          pump()
        }
        signal.addEventListener("abort", cancel, { once: true })
        queue.push(item)
        pump()
      })
    },
  }
}

const pageOwners = new WeakMap<object, number>()
export function retainPdfPage(page: { cleanup: () => unknown }) {
  pageOwners.set(page, (pageOwners.get(page) ?? 0) + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    const remaining = pageOwners.get(page)! - 1
    if (remaining) pageOwners.set(page, remaining)
    else {
      pageOwners.delete(page)
      page.cleanup()
    }
  }
}
