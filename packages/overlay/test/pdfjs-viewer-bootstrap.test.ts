import { describe, expect, test } from "bun:test"

describe("pdfjs viewer bootstrap", () => {
  test("evaluates pdfjs-dist before pdf_viewer.mjs so globalThis.pdfjsLib is defined", async () => {
    const g = globalThis as Record<string, unknown>
    const restore: Array<() => void> = []
    const stub = (key: string, value: unknown) => {
      const had = key in g
      const prev = g[key]
      if (!had) g[key] = value
      restore.push(() => {
        if (!had) delete g[key]
        else g[key] = prev
      })
    }
    stub("DOMMatrix", class DOMMatrixStub {})
    stub("window", { requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0) })
    stub("document", { documentElement: { style: {} }, createElement: () => ({ style: {} }) })
    try {
      const mod = await import("../src/utils/pdfjs-viewer")
      expect(typeof mod.pdfjs.getDocument).toBe("function")
      expect(typeof mod.EventBus).toBe("function")
      expect(typeof mod.PDFFindController).toBe("function")
      expect(typeof mod.PDFLinkService).toBe("function")
      expect(typeof mod.FindState.FOUND).toBe("number")
      expect(g.pdfjsLib).toBeDefined()
      const eventBus = new mod.EventBus()
      const linkService = new mod.PDFLinkService({ eventBus })
      expect(linkService).toBeInstanceOf(mod.PDFLinkService)
    } finally {
      for (const fn of restore.reverse()) fn()
    }
  })
})
