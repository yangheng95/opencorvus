import { browserStorage, normalizeRecentBrowserUrl } from "./browser-viewport"

export const BROWSER_BOOKMARKS_STORAGE_KEY = "opencorvus.browser.bookmarks"
export interface BrowserBookmark {
  url: string
  title: string
  createdAt: number
}

type BookmarkStorage = Pick<Storage, "getItem" | "setItem">

export const normalizeBookmarkUrl = normalizeRecentBrowserUrl

export function readBrowserBookmarks(storage: Pick<Storage, "getItem"> | undefined = browserStorage()): BrowserBookmark[] {
  const bookmarks = new Map<string, BrowserBookmark>()
  try {
    const items: unknown = JSON.parse(storage?.getItem(BROWSER_BOOKMARKS_STORAGE_KEY) ?? "[]")
    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item?.url !== "string" || typeof item.title !== "string" || !Number.isFinite(item.createdAt)) continue
        const url = normalizeBookmarkUrl(item.url)
        if (url && !bookmarks.has(url)) bookmarks.set(url, { url, title: item.title, createdAt: item.createdAt })
      }
    }
  } catch {
    return []
  }
  return [...bookmarks.values()]
}

export function isBrowserUrlBookmarked(url: string, bookmarks: readonly BrowserBookmark[] = readBrowserBookmarks()) {
  const normalized = normalizeBookmarkUrl(url)
  return bookmarks.some((item) => item.url === normalized)
}

type BookmarkListener = (items: BrowserBookmark[]) => void
const bookmarkListeners = new Set<BookmarkListener>()

export function subscribeBrowserBookmarks(listener: BookmarkListener): () => void {
  bookmarkListeners.add(listener)
  return () => {
    bookmarkListeners.delete(listener)
  }
}

function writeBookmarks(items: BrowserBookmark[], storage?: BookmarkStorage) {
  storage?.setItem(BROWSER_BOOKMARKS_STORAGE_KEY, JSON.stringify(items))
  if (storage === undefined || storage === browserStorage()) {
    for (const listener of bookmarkListeners) listener(items)
  }
  return items
}

export function addBrowserBookmark(
  raw: string, title: string, storage: BookmarkStorage | undefined = browserStorage(), createdAt = Date.now(),
) {
  const items = readBrowserBookmarks(storage)
  const url = normalizeBookmarkUrl(raw)
  if (!url) return items
  if (isBrowserUrlBookmarked(url, items)) return items
  return writeBookmarks([{ url, title: title.trim() || url, createdAt }, ...items], storage)
}

export function toggleBrowserBookmark(
  raw: string, title: string, storage: BookmarkStorage | undefined = browserStorage(), createdAt = Date.now(),
) {
  const items = readBrowserBookmarks(storage)
  const url = normalizeBookmarkUrl(raw)
  if (!url) return items
  if (isBrowserUrlBookmarked(url, items)) return removeBrowserBookmark(url, storage)
  return writeBookmarks([{ url, title: title.trim() || url, createdAt }, ...items], storage)
}

export function removeBrowserBookmark(raw: string, storage: BookmarkStorage | undefined = browserStorage()) {
  const url = normalizeBookmarkUrl(raw)
  return writeBookmarks(readBrowserBookmarks(storage).filter((item) => item.url !== url), storage)
}
