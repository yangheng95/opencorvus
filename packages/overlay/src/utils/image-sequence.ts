export type ImageSource = { src: string; alt?: string; filename?: string; label?: string; resourceUrl?: string }
export type ImageSequence = { items: readonly ImageSource[]; index: number }

type ImageFile = { messageID?: string; url?: string; filename?: string; alt?: string }

/** The caller supplies one ordered attachment group, already filtered by media type. */
export function imageSequence<T extends ImageFile>(
  files: readonly T[],
  selected: T,
  label?: (file: T) => string | undefined,
): ImageSequence | undefined {
  const items: ImageSource[] = []
  let index = -1
  for (const file of files) {
    if (!file.url || file.messageID !== selected.messageID) continue
    // URLs and filenames can repeat. The occurrence in this group is the identity.
    if (file === selected) index = items.length
    items.push({ src: file.url, alt: file.alt || file.filename || file.url, filename: file.filename, label: label?.(file) })
  }
  if (items.length > 1 && index >= 0) return { items, index }
}

export function adjacentImage(sequence: ImageSequence, direction: -1 | 1): ImageSequence {
  const index = sequence.index + direction
  return index < 0 || index >= sequence.items.length ? sequence : { items: sequence.items, index }
}
