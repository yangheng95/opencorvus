import { describe, expect, test } from "bun:test"
import { addTerminalSnippet, readTerminalSnippets, removeTerminalSnippet } from "../src/utils/terminal-snippets"

function storage() {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value) },
  }
}

describe("saved terminal snippets", () => {
  test("trims, names, reorders and persists unique commands with stable identity", () => {
    const store = storage()
    const [first] = addTerminalSnippet({ label: " ", command: "  git status " }, store)
    expect(first.label).toBe("git status")
    const [second] = addTerminalSnippet({ label: "Build", command: "bun run build" }, store)
    const result = addTerminalSnippet({ label: " Status ", command: "git status" }, store)
    expect(result).toEqual([{ ...first, label: "Status" }, second])
    expect(JSON.parse(store.getItem("opencorvus.terminal.snippets")!)).toEqual(result)
    expect(readTerminalSnippets(store)).toEqual(result)
    expect(removeTerminalSnippet(first.id, store)).toEqual([second])
    expect(readTerminalSnippets(store)).toEqual([second])
  })

  test("requires a command and retains the 30 newest snippets", () => {
    const store = storage()
    expect(() => addTerminalSnippet({ label: "Blank", command: " " }, store)).toThrow(TypeError)
    for (let i = 1; i <= 32; i++) addTerminalSnippet({ label: "", command: `echo ${i}` }, store)
    expect(readTerminalSnippets(store).map(item => item.command)).toEqual(
      Array.from({ length: 30 }, (_, index) => `echo ${32 - index}`),
    )
  })
})
