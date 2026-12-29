import { parse, type DefaultTreeAdapterMap } from "parse5"

export function settingsLoadFailureKeys(retiredBundle: boolean) {
  return retiredBundle
    ? { title: "common.reload", body: "rsi.operation.refresh" } as const
    : { title: "settings.page_load_failed", body: "settings.page_load_retry" } as const
}

export function shouldAutoRetrySettingsPanelLoad(input: {
  connected: boolean
  wasDisconnected: boolean
  hasImportFailure: boolean
  retiredBundle: boolean
  loading: boolean
  alreadyRetried: boolean
}): boolean {
  return (
    input.connected &&
    input.wasDisconnected &&
    input.hasImportFailure &&
    !input.retiredBundle &&
    !input.loading &&
    !input.alreadyRetried
  )
}

export function isStaleChunkImportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === "ChunkLoadError" ||
    /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading (?:css )?chunk .+ failed|unable to preload css for/i.test(error.message)
}

function entryScript(node: DefaultTreeAdapterMap["node"]): string | undefined {
  if ("tagName" in node && node.tagName === "script" &&
    node.attrs.some(attr => attr.name === "type" && attr.value.toLowerCase() === "module")) {
    return node.attrs.find(attr => attr.name === "src")?.value
  }
  if ("childNodes" in node) {
    for (const child of node.childNodes) {
      const src = entryScript(child)
      if (src) return src
    }
  }
}

export function detectBundleDrift(currentEntryScript: string, htmlText: string): boolean {
  const next = entryScript(parse(htmlText))
  if (!currentEntryScript || !next) return false
  try {
    const current = new URL(currentEntryScript, "http://localhost/ui/")
    return current.href !== new URL(next, new URL("/ui/", current)).href
  } catch {
    return false
  }
}
