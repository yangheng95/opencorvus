export class PdfMatchRangeError extends Error {
  constructor(readonly start: number, readonly length: number) {
    super(`PDF match range is outside the rendered text: ${start} + ${length}`)
    this.name = "PdfMatchRangeError"
  }
}

/** PDF.js matches and text items both use offsets in the original UTF-16 text. */
export function pdfMatchRange(items: readonly string[], start: number, length: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length <= 0) {
    throw new PdfMatchRangeError(start, length)
  }
  let offset = 0
  let begin: { item: number; offset: number } | undefined
  for (let item = 0; item < items.length; item++) {
    const end = offset + items[item]!.length
    if (!begin && start < end) begin = { item, offset: start - offset }
    if (begin && start + length <= end) return { begin, end: { item, offset: start + length - offset } }
    offset = end
  }
  throw new PdfMatchRangeError(start, length)
}
