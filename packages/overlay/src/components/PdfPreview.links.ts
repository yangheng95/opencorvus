import { EventBus, PDFLinkService, pdfjs } from "../utils/pdfjs-viewer"
import { batch } from "solid-js"
import { pdfDestinationView, PdfDestinationError } from "../utils/pdf-destination"
import { pdfAnchor } from "../utils/pdf-page-window"

export function createPdfLinks({
  begin, host, anchor, viewportFor, viewportSize, page, zoom, setZoomIntent, changePage, setNavigationError,
}: {
  begin: (loaded: pdfjs.PDFDocumentProxy) => () => boolean
  host: () => HTMLDivElement | undefined
  anchor: () => ReturnType<typeof pdfAnchor>
  viewportFor: (page: pdfjs.PDFPageProxy, scale: number) => ReturnType<pdfjs.PDFPageProxy["getViewport"]>
  viewportSize: () => { width: number; height: number }
  page: () => number
  zoom: () => number
  setZoomIntent: (value: number | "page") => void
  changePage: (number: number, position: ReturnType<typeof pdfAnchor>, focus?: HTMLElement) => void
  setNavigationError: (error: unknown) => void
}) {
  return function linkServiceFor(loaded: pdfjs.PDFDocumentProxy, focus: "reader" | "retain") {
    const service = new PDFLinkService({ eventBus: new EventBus() })
    service.setDocument(loaded)
    service.goToDestination = async (destination) => {
      const ownsNavigation = begin(loaded)
      const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const navigation = new PDFLinkService({ eventBus: new EventBus() })
      let resolved = false
      // A resolver belongs to one click and one document, including its awaits.
      navigation.setDocument(loaded)
      navigation.setViewer({
        scrollPageIntoView({ pageNumber, destArray }: { pageNumber: number; destArray: readonly unknown[] }) {
          resolved = true
          void loaded
            .getPage(pageNumber)
            .then((targetPage) => {
              if (!ownsNavigation() || !host()) return
              const natural = viewportFor(targetPage, 1)
              const size = viewportSize()
              const fitScale = size.width / natural.width
              const currentPoint =
                pageNumber === page()
                  ? (natural.convertToPdfPoint(anchor().x * natural.width, anchor().y * natural.height) as [number, number])
                  : undefined
              const view = pdfDestinationView({
                destination: destArray,
                viewport: natural,
                availableWidth: size.width,
                availableHeight: size.height,
                fitScale,
                currentZoom: zoom(),
                currentPoint,
              })
              const kind = (destArray[1] as { name: string }).name
              const coords = view.rect && natural.convertToViewportRectangle(view.rect)
              const position = coords
                ? pdfAnchor(
                    Math.min(coords[0], coords[2]) / natural.width,
                    Math.min(coords[1], coords[3]) / natural.height,
                  )
                : pdfAnchor(0, 0)
              batch(() => {
                setZoomIntent(kind === "Fit" || kind === "FitB" ? "page" : view.zoom)
                changePage(pageNumber, position, focus === "reader" ? origin : undefined)
              })
            })
            .catch((reason) => {
              if (ownsNavigation()) setNavigationError(() => reason)
            })
        },
      })
      try {
        await navigation.goToDestination(destination)
        if (ownsNavigation() && !resolved) {
          setNavigationError(new PdfDestinationError("PDF destination could not be resolved"))
        }
      } catch (reason) {
        if (ownsNavigation()) setNavigationError(() => reason)
      }
    }
    return service
  }
}
