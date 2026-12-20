import { createPdfPreview } from "./PdfPreview.controller"
import { PdfPreviewView } from "./PdfPreview.view"

export function PdfPreview(props: Parameters<typeof createPdfPreview>[0]) {
  return PdfPreviewView(createPdfPreview(props))
}
