import { AsyncLruCache } from "./lru-cache"

const MAX_IMAGES = 16
const MAX_BYTES = 32 * 1024 * 1024

/** Each image pipeline shares in-flight work and retains only complete results within its budget. */
export function createPreparedImageCache<T>(size: (image: T) => number) {
  const entries = new AsyncLruCache<string, T>(MAX_IMAGES, { max: MAX_BYTES, size })
  return (key: string, prepare: () => Promise<T>) => entries.load(key, prepare)
}
