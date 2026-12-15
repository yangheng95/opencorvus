import { LruCache } from "./lru-cache"

const MAX_IMAGES = 16
const MAX_BYTES = 32 * 1024 * 1024

/** Each image pipeline shares in-flight work and retains only complete results within its budget. */
export function createPreparedImageCache<T>(size: (image: T) => number) {
  const entries = new LruCache<string, T | Promise<T>>(MAX_IMAGES)
  return async (key: string, prepare: () => Promise<T>): Promise<T> => {
    const existing = entries.get(key)
    if (existing !== undefined) return existing

    const pending = prepare()
    entries.set(key, pending)
    try {
      const image = await pending
      if (entries.peek(key) === pending && size(image) <= MAX_BYTES) {
        entries.set(key, image)
        entries.trimToWeight(MAX_BYTES, (entry) => entry instanceof Promise ? 0 : size(entry))
      }
      return image
    } finally {
      if (entries.peek(key) === pending) entries.delete(key)
    }
  }
}
