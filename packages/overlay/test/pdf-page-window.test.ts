import { expect, test } from "bun:test"
import { pdfAnchor, pdfPageWindow, pdfRenderPool, retainPdfPage } from "../src/utils/pdf-page-window"

test("visible pages keep one neighbour on each side and rotate normalized reading coordinates", () => {
  expect([...pdfPageWindow([1, 2, 4, 5], 5)]).toEqual([1, 2, 3, 4, 5])
  expect([...pdfPageWindow([200], 300)]).toEqual([199, 200, 201])
  expect(pdfAnchor(0.5, 0.25, 90)).toEqual({ x: 0.75, y: 0.5 })
  expect(pdfAnchor(2, -1, 180)).toEqual({ x: 0, y: 1 })
})

test("two main jobs and one thumbnail share backing stores until settlement and release", async () => {
  const pool = pdfRenderPool()
  const cancel = new AbortController()
  const main = { kind: "main" as const, width: 4000, height: 2000, ratio: 2, signal: cancel.signal }
  const first = await pool.acquire(main)
  const second = await pool.acquire(main)
  const third = pool.acquire(main)
  const thumb = await pool.acquire({ ...main, kind: "thumbnail" })
  expect([first.width, first.height, thumb.width, thumb.height, pool.pixels]).toEqual([4000, 2000, 320, 160, 16_051_200])
  cancel.abort(new Error("window-changed"))
  await expect(third).rejects.toThrow("window-changed")
  expect(() => first.release()).toThrow("render-pending")
  first.settle()
  expect(pool.pixels).toBe(16_051_200)
  const next = await pool.acquire({ ...main, width: 3000, signal: new AbortController().signal })
  expect(next.width * next.height).toBeLessThanOrEqual(7_948_800)
  expect(pool.pixels).toBe(16_051_200 + next.width * next.height)
  first.release()
  for (const lease of [second, thumb, next]) {
    lease.settle()
    lease.release()
  }
  expect(pool.pixels).toBe(0)
})

test("the last canvas owner retires a shared page exactly once", () => {
  let releases = 0
  const page = { cleanup: () => ++releases }
  const main = retainPdfPage(page)
  const rail = retainPdfPage(page)
  main()
  rail()
  rail()
  expect(releases).toBe(1)
})

test("a saturated pool grants the next released pixels to a waiting main page first", async () => {
  const pool = pdfRenderPool()
  const signal = new AbortController().signal
  const request = { kind: "main" as const, width: 4000, height: 2000, ratio: 1, signal }
  const leases = []
  for (let i = 0; i < 3; i++) {
    const lease = await pool.acquire(request)
    lease.settle()
    leases.push(lease)
  }
  expect(pool.pixels).toBe(24_000_000)
  const grants: string[] = []
  const thumb = pool.acquire({ ...request, kind: "thumbnail", width: 320, height: 180 })
    .then(lease => { grants.push("thumbnail"); return lease })
  const main = pool.acquire(request).then(lease => { grants.push("main"); return lease })
  leases[0].release()
  const page = await main
  expect(grants).toEqual(["main"])
  expect(pool.pixels).toBe(24_000_000)
  page.settle()
  page.release()
  const image = await thumb
  expect(grants).toEqual(["main", "thumbnail"])
  image.settle()
  image.release()
  leases[1].release()
  leases[2].release()
  expect(pool.pixels).toBe(0)
})
