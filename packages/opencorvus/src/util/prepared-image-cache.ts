import { AsyncLruCache } from "./lru-cache"

// A model request replays many historical batches. Preview requests follow
// the current viewport. Both are bounded by retained bytes first.
const MAX_IMAGES = { tool: 64, preview: 16 }
const MAX_BYTES = 32 * 1024 * 1024

/** Each image pipeline shares in-flight work and retains only complete results within its budget. */
export function createPreparedImageCache<T>(scope: keyof typeof MAX_IMAGES, size: (image: T) => number) {
  const entries = new AsyncLruCache<string, T>(MAX_IMAGES[scope], { max: MAX_BYTES, size })
  return (key: string, prepare: () => Promise<T>) => entries.load(key, prepare)
}
