import { createSignal } from "solid-js"
import { adjacentImage, type ImageSequence, type ImageSource } from "../utils/image-sequence"

type FocusReturn = {
  returnFocusTarget?: () => HTMLElement | null
  onFocusRestored?: (target: HTMLElement) => void
}

export interface ImagePreviewState extends ImageSequence, FocusReturn {
  open: boolean
  src: string
  alt: string
  filename?: string
  label?: string
  revision: number
  resourceUrl?: string
}

type Session = ImageSequence & FocusReturn & { revision: number }
const [session, setSession] = createSignal<Session>({
  items: [], index: 0, revision: 0,
})

export function imagePreviewState(): ImagePreviewState {
  const current = session()
  const item = current.items[current.index]
  return {
    ...current, open: !!item,
    src: item?.src ?? "", alt: item?.alt ?? "", filename: item?.filename, label: item?.label,
    resourceUrl: item?.resourceUrl ?? (item?.src.startsWith("/") ? item.src : undefined),
  }
}

export function openImagePreview(input: (ImageSource | ImageSequence) & FocusReturn): void {
  const { items, index } = "items" in input ? input : { items: [input], index: 0 }
  if (!items[index]?.src) return
  for (const item of items) {
    if (item.resourceUrl && !item.resourceUrl.startsWith("/")) throw new Error("Image preview resource must be host-relative")
  }
  setSession((current) => ({
    items, index, revision: current.revision + 1,
    returnFocusTarget: input.returnFocusTarget,
    onFocusRestored: input.onFocusRestored,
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
    ...current, items: [], index: 0, revision: current.revision + 1,
  }))
}
