// pdfjs-dist/web/pdf_viewer.mjs destructures globalThis.pdfjsLib at top-level
// module evaluation time without importing pdfjs-dist itself. Keep both imports
// in this canonical entry module so bundlers and import sorters always evaluate
// pdfjs-dist before pdf_viewer.mjs.
import * as pdfjs from "pdfjs-dist"
import { EventBus, FindState, PDFFindController, PDFLinkService } from "pdfjs-dist/web/pdf_viewer.mjs"

export { EventBus, FindState, PDFFindController, PDFLinkService, pdfjs }
