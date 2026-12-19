import type { DocxTextRunInfo } from "@silurus/ooxml/docx"

type Paragraph = {
  type: string
  paragraphId?: string
  outlineLevel?: number
  runs?: readonly { type: string; text?: string; fallbackText?: string; revision?: { kind: string } }[]
}
type Run = Pick<DocxTextRunInfo, "source" | "paragraphId" | "text">

export interface DocxHeading {
  index: number
  level: number
  title: string
  page?: number
  ambiguous?: boolean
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
    headings.set(index, { index, title, level: level + 1 })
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
    for (const { source, paragraphId, text } of runs) {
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
      if (item && item.title) item.page ??= page
    }
  }
  checkLayout()
  return [...headings.values()]
}
