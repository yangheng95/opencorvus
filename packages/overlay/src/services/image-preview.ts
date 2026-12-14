import { createSignal } from "solid-js"
import { adjacentImage, type ImageSequence, type ImageSource } from "../utils/image-sequence"

export interface ImagePreviewState {
  open: boolean
  src: string
  alt: string
  filename?: string
  label?: string
  revision: number
  index: number
  count: number
  resourceUrl?: string
  returnFocusTarget?: () => HTMLElement | null
}

type Session = ImageSequence & Pick<ImagePreviewState, "revision" | "returnFocusTarget">
const [session, setSession] = createSignal<Session>({
  items: [], index: 0, revision: 0,
})

export function imagePreviewState(): ImagePreviewState {
  const { items, index, revision, returnFocusTarget } = session()
  const item = items[index]
  return {
    open: !!item, index, count: items.length, revision, returnFocusTarget,
    src: item?.src ?? "", alt: item?.alt ?? "", filename: item?.filename, label: item?.label,
    resourceUrl: item?.resourceUrl ?? (item?.src.startsWith("/") ? item.src : undefined),
  }
}

export function openImagePreview(input: (ImageSource | ImageSequence) & Pick<Session, "returnFocusTarget">): void {
  const { items, index } = "items" in input ? input : { items: [input], index: 0 }
  if (!items[index]?.src) return
  for (const item of items) {
    if (item.resourceUrl && !item.resourceUrl.startsWith("/")) throw new Error("Image preview resource must be host-relative")
  }
  setSession((current) => ({
    items, index, revision: current.revision + 1,
    returnFocusTarget: input.returnFocusTarget,
  }))
}

export function stepImagePreview(direction: -1 | 1): void {
  setSession(current => {
    const next = adjacentImage(current, direction)
    return next === current ? current : { ...current, index: next.index, revision: current.revision + 1 }
  })
}

export function closeImagePreview(): void {
  // Dialog resolves its return target after the controlled state closes.
  setSession((current) => ({
    items: [], index: 0, revision: current.revision + 1, returnFocusTarget: current.returnFocusTarget,
  }))
}
