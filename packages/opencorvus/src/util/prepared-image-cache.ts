import { AsyncLruCache } from "./lru-cache"

// A model request replays many historical batches. Preview requests follow
// the current viewport. Both are bounded by retained bytes first.
export const MAX_PREPARED_IMAGES = { tool: 64, preview: 16 } as const
export const MAX_PREPARED_IMAGE_BYTES = 32 * 1024 * 1024

/** Each image pipeline shares in-flight work and retains only complete results within its budget. */
export function createPreparedImageEntries<T>(scope: keyof typeof MAX_PREPARED_IMAGES, size: (image: T) => number) {
  return new AsyncLruCache<string, T>(MAX_PREPARED_IMAGES[scope], { max: MAX_PREPARED_IMAGE_BYTES, size })
}

export function createPreparedImageCache<T>(scope: keyof typeof MAX_PREPARED_IMAGES, size: (image: T) => number) {
  const entries = createPreparedImageEntries(scope, size)
  return entries.load.bind(entries)
}
