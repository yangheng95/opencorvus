import { describe, expect, test } from "bun:test"
import {
  commandPaletteMatchTier,
  presentCommandPaletteEntries,
  type PaletteCommandEntry,
} from "../src/components/command-palette-grouping"

describe("Slices AG-AH overlay coherence contracts", () => {
  test("AH-07: non-empty command palette queries rank visible word/prefix hits ahead of hidden metadata substrings", () => {
    const enEntries: PaletteCommandEntry[] = [
      {
        id: "project:browse",
        label: "Directory path",
        group: "Suggested",
        keywords: "open folder project workspace directory path",
      },
      {
        id: "files:browse",
        label: "Browse files",
        hint: "Browse and edit files in the selected project.",
        group: "Commands",
        keywords: "files explorer workspace tree",
      },
      {
        id: "space:open",
        label: "Open Artifact Space",
        hint: "Browse, search, and inspect all generated artifacts",
        group: "Commands",
        keywords: "artifact space deliverables",
      },
    ]

    // Empty query preserves Suggested group ahead of Commands
    const emptyPresented = presentCommandPaletteEntries(enEntries, {
      groupOrder: ["Work", "Suggested", "Commands"],
      recentLimit: 9,
      query: "",
    })
    expect(emptyPresented.map((entry) => entry.id)).toEqual(["project:browse", "files:browse", "space:open"])

    // Query "space" puts visible word match "Open Artifact Space" first ahead of hidden "workspace" substring
    expect(commandPaletteMatchTier(enEntries[2]!, "space")).toBe(1)
    expect(commandPaletteMatchTier(enEntries[0]!, "space")).toBe(6)
    const spacePresented = presentCommandPaletteEntries(enEntries, {
      groupOrder: ["Work", "Suggested", "Commands"],
      recentLimit: 9,
      query: "space",
    })
    expect(spacePresented[0]!.id).toBe("space:open")
    expect(spacePresented[0]!.groupStart).toBe(true)

    // Chinese query "MCP" ranks visible "MCP 连接" ahead of keyword-only matches "编程" and "通用工作"
    const zhEntries: PaletteCommandEntry[] = [
      { id: "settings:code", label: "编程", hint: "设置", group: "命令", keywords: "code mcp cli" },
      { id: "settings:work", label: "通用工作", hint: "设置", group: "命令", keywords: "work mcp" },
      { id: "settings:mcp", label: "MCP 连接", hint: "设置", group: "命令", keywords: "mcp servers connections" },
    ]
    const mcpPresented = presentCommandPaletteEntries(zhEntries, {
      groupOrder: ["工作", "推荐", "命令"],
      recentLimit: 9,
      query: "MCP",
    })
    expect(mcpPresented.map((entry) => entry.id)).toEqual(["settings:mcp", "settings:code", "settings:work"])
  })
})
