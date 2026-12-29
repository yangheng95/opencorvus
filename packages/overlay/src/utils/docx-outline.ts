import type { DocxTextRunInfo } from "@silurus/ooxml/docx"

type Paragraph = {
  type: string
  paragraphId?: string
  outlineLevel?: number
  runs?: readonly { type: string; text?: string; fallbackText?: string; revision?: { kind: string } }[]
}
type Run = Pick<DocxTextRunInfo, "source" | "paragraphId" | "text" | "y">

export interface DocxHeading {
  index: number
  paragraphId?: string
  level: number
  title: string
  page?: number
  y?: number
  ambiguous?: boolean
}

export function selectActiveDocxHeadingIndex(input: {
  headings: readonly Pick<DocxHeading, "index" | "page" | "y" | "ambiguous">[]
  currentPage: number
  visibleHeadings?: ReadonlyArray<{ index: number; topOffsetPx: number }>
  thresholdPx?: number
}): number | undefined {
  const mapped = input.headings.filter(
    (heading): heading is Pick<DocxHeading, "index" | "page" | "y" | "ambiguous"> & { page: number } =>
      !heading.ambiguous && heading.page !== undefined,
  )
  if (mapped.length === 0) return undefined
  const orderByIndex = new Map<number, number>()
  mapped.forEach((heading, order) => orderByIndex.set(heading.index, order))

  if (input.visibleHeadings && input.visibleHeadings.length > 0) {
    const threshold = input.thresholdPx ?? 48
    const orderedVisible = [...input.visibleHeadings]
      .filter((entry) => orderByIndex.has(entry.index))
      .sort((left, right) => (orderByIndex.get(left.index) ?? 0) - (orderByIndex.get(right.index) ?? 0))
    if (orderedVisible.length > 0) {
      let active: number | undefined
      for (const entry of orderedVisible) {
        if (entry.topOffsetPx <= threshold) active = entry.index
      }
      if (active !== undefined) return active
      const firstVisibleOrder = orderByIndex.get(orderedVisible[0]!.index) ?? 0
      if (firstVisibleOrder > 0) return mapped[firstVisibleOrder - 1]!.index
      return orderedVisible[0]!.index
    }
  }

  const onPage = mapped.find((heading) => heading.page === input.currentPage)
  if (onPage) return onPage.index
  let prior: (typeof mapped)[number] | undefined
  for (const heading of mapped) {
    if (heading.page <= input.currentPage) prior = heading
  }
  return prior?.index ?? mapped[0]!.index
}

/** Paths refer to the original body, including non-paragraph elements. */
export async function docxOutline(
  body: readonly Paragraph[], pages: number,
  collect: (page: number) => Promise<readonly Run[]>,
  current: () => boolean,
  yieldBatch: () => Promise<void>,
): Promise<DocxHeading[]> {
  const headings = new Map<number, DocxHeading>()
  const ids = new Map<string, number[]>()
  body.forEach((item, index) => {
    if (item.type !== "paragraph") return
    if (item.paragraphId) {
      const entries = ids.get(item.paragraphId) ?? []
      entries.push(index)
      ids.set(item.paragraphId, entries)
    }
    const level = item.outlineLevel
    if (level === undefined || !Number.isInteger(level) || level < 0 || level > 8) return
    const title = item.runs?.map(run => {
      if (run.revision?.kind === "deletion" || run.revision?.kind === "moveFrom") return ""
      if (run.type === "text") return run.text
      if (run.type === "field") return run.fallbackText
      return " "
    }).join("").replace(/\s+/g, " ").trim() ?? ""
    headings.set(index, { index, ...(item.paragraphId ? { paragraphId: item.paragraphId } : {}), title, level: level + 1 })
  })
  function checkLayout() {
    if (!current()) throw new Error("stale-layout")
  }
  function ambiguous(index: number) {
    const item = headings.get(index)
    if (item) item.ambiguous = true
  }
  for (let page = 0; headings.size && page < pages; page++) {
    if (page && page % 4 === 0) await yieldBatch()
    checkLayout()
    const runs = await collect(page)
    checkLayout()
    for (const { source, paragraphId, text, y } of runs) {
      if (!text.trim() || source?.story !== "body" || source.storyInstance !== "body") continue
      const path = source.path
      if (path.length > 1) continue
      const matches = paragraphId ? ids.get(paragraphId) : undefined
      const index = path.length ? path[0] : matches?.length === 1 ? matches[0] : undefined
      if (index === undefined) {
        matches?.forEach(ambiguous)
        continue
      }
      const item = headings.get(index)
      if (paragraphId && (!matches?.includes(index) || body[index]?.paragraphId !== paragraphId)) {
        ambiguous(index)
        matches?.forEach(ambiguous)
        continue
      }
      if (item && item.title) {
        if (item.page === undefined) {
          item.page = page
          item.y = y
        } else if (item.page === page && item.y !== undefined && y < item.y) {
          item.y = y
        }
      }
    }
  }
  checkLayout()
  return [...headings.values()]
}
