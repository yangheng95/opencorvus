import { createSignal } from "solid-js"

export interface ImagePreviewState {
  open: boolean
  src: string
  alt: string
  filename?: string
  revision: number
  resourceUrl?: string
  returnFocusTarget?: () => HTMLElement | null
}

const [imagePreviewState, setImagePreviewState] = createSignal<ImagePreviewState>({
  open: false,
  src: "",
  alt: "",
  revision: 0,
})

export { imagePreviewState }

type ImagePreviewInput = Pick<ImagePreviewState, "src" | "resourceUrl" | "filename" | "returnFocusTarget"> & { alt?: string }

export function openImagePreview(input: ImagePreviewInput): void {
  if (!input.src) return
  const resource = input.resourceUrl ?? (input.src.startsWith("/") ? input.src : undefined)
  if (resource && !resource.startsWith("/")) throw new Error("Image preview resource must be host-relative")
  setImagePreviewState((current) => ({
    open: true, src: input.src, alt: input.alt ?? "", filename: input.filename, revision: current.revision + 1,
    returnFocusTarget: input.returnFocusTarget,
    ...(resource ? { resourceUrl: resource } : {}),
  }))
}

export function closeImagePreview(): void {
  // Dialog resolves its return target after the controlled state closes.
  setImagePreviewState((current) => ({
    open: false, src: "", alt: "", revision: current.revision + 1, returnFocusTarget: current.returnFocusTarget,
  }))
}
