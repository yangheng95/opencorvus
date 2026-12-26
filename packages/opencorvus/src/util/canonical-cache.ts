import type { CanonicalDigestSource } from "@/util/canonical-digest"
import { LruCache } from "@opencorvus-ai/util/lru-cache"

const DEFAULT_MAX_CANONICAL_CACHE_ENTRIES = 256

/** Length-prefixed injective composite key so hash collisions never alias distinct canonical bytes. */
function canonicalCacheKey(source: CanonicalDigestSource): string {
  return `${source.sha256.length}:${source.sha256}:${source.bytes}`
}

/**
 * Bounded O(1) true-LRU cache keyed by canonical digest + exact bytes.
 * SHA-256 acts as prefix framing while exact canonical bytes remain the equality authority.
 */
export class CanonicalCache<T> {
  private readonly entries: LruCache<string, T>

  constructor(maxEntries = DEFAULT_MAX_CANONICAL_CACHE_ENTRIES) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError(`CanonicalCache maxEntries must be a positive integer, got ${maxEntries}`)
    }
    this.entries = new LruCache(maxEntries)
  }

  get size(): number {
    return this.entries.size
  }

  get(source: CanonicalDigestSource): T | undefined {
    return this.entries.get(canonicalCacheKey(source))
  }

  set(source: CanonicalDigestSource, value: T): void {
    this.entries.set(canonicalCacheKey(source), value)
  }

  delete(source: CanonicalDigestSource, value?: T): void {
    const key = canonicalCacheKey(source)
    if (value !== undefined && this.entries.peek(key) !== value) return
    this.entries.delete(key)
  }

  clear(): number {
    const detached = this.entries.size
    this.entries.clear()
    return detached
  }
}
