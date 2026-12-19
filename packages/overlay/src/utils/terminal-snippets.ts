import { browserStorage } from "./browser-viewport"
import { randomUUID } from "./random-id"

export interface TerminalSnippet {
  id: string
  label: string
  command: string
  createdAt: number
}

const storageKey = "opencorvus.terminal.snippets"
const maxSnippets = 30
type SnippetStorage = Pick<Storage, "getItem" | "setItem">

export function readTerminalSnippets(storage: Pick<Storage, "getItem"> | undefined = browserStorage()): TerminalSnippet[] {
  try {
    const items: unknown = JSON.parse(storage?.getItem(storageKey) ?? "[]")
    if (!Array.isArray(items)) return []
    const snippets = new Map<string, TerminalSnippet>()
    for (const item of items) {
      if (typeof item?.id !== "string" || !item.id || typeof item.label !== "string" ||
        typeof item.command !== "string" || !Number.isFinite(item.createdAt)) continue
      const command = item.command.trim()
      if (!command || snippets.has(command)) continue
      snippets.set(command, { id: item.id, command, label: item.label.trim() || command, createdAt: item.createdAt })
      if (snippets.size === maxSnippets) break
    }
    return [...snippets.values()]
  } catch {
    return []
  }
}

function persist(items: TerminalSnippet[], storage?: SnippetStorage) {
  if (!storage) throw new Error("Terminal snippet storage unavailable")
  storage.setItem(storageKey, JSON.stringify(items))
  return items
}

export function addTerminalSnippet(
  input: Pick<TerminalSnippet, "label" | "command">,
  storage: SnippetStorage | undefined = browserStorage(),
) {
  const command = input.command.trim()
  if (!command) throw new TypeError("Terminal snippet command is required")
  const items = readTerminalSnippets(storage)
  const previous = items.find(item => item.command === command)
  const snippet = {
    id: previous?.id ?? randomUUID(),
    label: input.label.trim() || command,
    command,
    createdAt: previous?.createdAt ?? Date.now(),
  }
  return persist([snippet, ...items.filter(item => item.command !== command)].slice(0, maxSnippets), storage)
}

export function removeTerminalSnippet(id: string, storage: SnippetStorage | undefined = browserStorage()) {
  return persist(readTerminalSnippets(storage).filter(item => item.id !== id), storage)
}
