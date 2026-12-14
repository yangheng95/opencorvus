import type { CanonicalDigestSource } from "@/util/canonical-digest"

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
  private readonly entries = new Map<string, T>()
  private readonly maxEntries: number

  constructor(maxEntries = DEFAULT_MAX_CANONICAL_CACHE_ENTRIES) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError(`CanonicalCache maxEntries must be a positive integer, got ${maxEntries}`)
    }
    this.maxEntries = maxEntries
  }

  get size(): number {
    return this.entries.size
  }

  get(source: CanonicalDigestSource): T | undefined {
    const key = canonicalCacheKey(source)
    if (!this.entries.has(key)) return undefined
    const value = this.entries.get(key) as T
    this.entries.delete(key)
    this.entries.set(key, value)
    return value
  }

  set(source: CanonicalDigestSource, value: T): void {
    const key = canonicalCacheKey(source)
    this.entries.delete(key)
    this.entries.set(key, value)
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  delete(source: CanonicalDigestSource, value?: T): void {
    const key = canonicalCacheKey(source)
    if (!this.entries.has(key)) return
    if (value !== undefined && this.entries.get(key) !== value) return
    this.entries.delete(key)
  }

  clear(): number {
    const detached = this.entries.size
    this.entries.clear()
    return detached
  }
}
