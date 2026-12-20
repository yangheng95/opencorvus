import { expect, test } from "bun:test"
import { shareResourceRead } from "../src/services/shared-resource-read"
import { pdfAnchor, pdfPageWindow, pdfRenderPool } from "../src/utils/pdf-page-window"
import {
  displayProperty,
  pageNumber,
  previewSubscription,
  rendererLifetime,
  type RenderState,
} from "../src/components/interactive-artifact/preview-lifetime"

test("replacing one owner releases only its pending resource subscription", async () => {
  const first = previewSubscription()
  const remaining = previewSubscription()
  const response = Promise.withResolvers<string>()
  const shared = shareResourceRead(() => response.promise)
  const retired = shared.read(first.replace()).catch((error: unknown) => (error as Error).name)
  const retained = shared.read(remaining.replace())
  const replacement = first.replace()
  response.resolve("report")
  expect(await Promise.all([retired, retained])).toEqual(["AbortError", "report"])
  const next = shareResourceRead<string>(
    (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  )
  const stopped = next.read(replacement).catch((error: unknown) => (error as Error).name)
  first.retire()
  expect(await stopped).toBe("AbortError")
  expect((next.signal.reason as Error).name).toBe("AbortError")
})

test("renderer transitions retain the failure and retire pending work", () => {
  const transitions: RenderState[] = []
  const lifecycle = rendererLifetime((state) => transitions.push(state))
  const cause = new Error("layout")
  lifecycle.ready()
  lifecycle.fail(cause)
  lifecycle.retire()
  lifecycle.ready()
  expect(transitions).toEqual([
    { status: "loading" },
    { status: "ready" },
    { status: "failed", cause },
    { status: "retired" },
  ])
})

test("document navigation, property numbers and page allocation use the current contract", async () => {
  expect([" 2 ", "1e1", "3.2", "11", "10"].map((text) => pageNumber(text, 10) ?? "invalid")).toEqual([
    2,
    "invalid",
    "invalid",
    "invalid",
    10,
  ])
  expect(displayProperty(1500.25, "de-DE")).toBe("1.500,25")
  expect(displayProperty(1500.25, "zh-CN")).toBe("1,500.25")
  expect(pdfAnchor(0.25, 0.5, 90)).toEqual({ x: 0.5, y: 0.25 })
  expect([...pdfPageWindow([2, 3], 3)]).toEqual([1, 2, 3])
  const pool = pdfRenderPool()
  const page = await pool.acquire({
    width: 100,
    height: 200,
    kind: "main",
    ratio: 1,
    signal: new AbortController().signal,
  })
  page.settle()
  expect(pool.pixels).toBe(20000)
  page.release()
  expect(pool.pixels).toBe(0)
})
