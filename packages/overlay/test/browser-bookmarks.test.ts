import { expect, test } from "bun:test"
import {
  BROWSER_BOOKMARKS_STORAGE_KEY, isBrowserUrlBookmarked, normalizeBookmarkUrl, readBrowserBookmarks,
  removeBrowserBookmark, toggleBrowserBookmark,
} from "../src/utils/browser-bookmarks"

test("bookmarks persist normalized URLs, titles and creation time in newest-first order", () => {
  const data = new Map<string, string>()
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) }
  const first = { url: "https://example.org", title: "Home", createdAt: 1 }
  expect(normalizeBookmarkUrl(" HTTPS://EXAMPLE.ORG:443/ ")).toBe(first.url)
  expect(toggleBrowserBookmark(first.url + "/", " Home ", storage, 1)).toEqual([first])
  expect(isBrowserUrlBookmarked("https://example.org/", readBrowserBookmarks(storage))).toBe(true)
  const next = { url: "https://example.org/doc?q=a#part", title: "Doc", createdAt: 2 }
  toggleBrowserBookmark(next.url, next.title, storage, 2)
  expect(readBrowserBookmarks(storage)).toEqual([next, first])
  data.set(BROWSER_BOOKMARKS_STORAGE_KEY, JSON.stringify([next, first, { ...first, url: first.url + "/" }]))
  expect(readBrowserBookmarks(storage)).toEqual([next, first])
  expect(toggleBrowserBookmark("https://EXAMPLE.ORG/", "", storage)).toEqual([next])
  expect(removeBrowserBookmark(next.url, storage)).toEqual([])
  expect(JSON.parse(data.get(BROWSER_BOOKMARKS_STORAGE_KEY)!)).toEqual([])
})
