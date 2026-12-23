import { describe, expect, test } from "bun:test"
import {
  keyedListboxCollectionNodes,
  listboxCollectionNodeKey,
  type ListboxCollectionNodeLike,
} from "../src/components/ui/listbox-collection"

describe("keyedListboxCollectionNodes", () => {
  test("assigns distinct stable keys for multi-section collections whose upstream section key is empty", () => {
    const nodes: ListboxCollectionNodeLike[] = [
      { type: "section", key: "", index: 0, rawValue: { kind: "skill", label: "Skill" } },
      { type: "item", key: "skill:archify", index: 0, rawValue: { key: "skill:archify" } },
      { type: "section", key: "", index: 2, rawValue: { kind: "mission-skill", label: "Mission Skill" } },
      { type: "item", key: "mission-skill:general", index: 1, rawValue: { key: "mission-skill:general" } },
      { type: "section", key: "", index: 4, rawValue: { kind: "squad", label: "Expert Squad" } },
      { type: "item", key: "squad:dynamic", index: 2, rawValue: { key: "squad:dynamic" } },
    ]

    const keyed = keyedListboxCollectionNodes(nodes)
    expect(keyed.map((entry) => entry.renderKey)).toEqual([
      "section:skill",
      "item:skill:archify",
      "section:mission-skill",
      "item:mission-skill:general",
      "section:squad",
      "item:squad:dynamic",
    ])
    expect(new Set(keyed.map((entry) => entry.renderKey)).size).toBe(nodes.length)
  })

  test("disambiguates sections with identical metadata or missing rawValue identities", () => {
    const nodes: ListboxCollectionNodeLike[] = [
      { type: "section", key: "", index: 0, rawValue: { label: "Group" } },
      { type: "section", key: "", index: 3, rawValue: { label: "Group" } },
      { type: "section", key: "", index: 6, rawValue: {} },
    ]

    expect(keyedListboxCollectionNodes(nodes).map((entry) => entry.renderKey)).toEqual([
      "section:Group",
      "section:Group#1",
      "section:6:2",
    ])
  })

  test("keeps section and item namespaces separate even when a section key matches an item key", () => {
    expect(listboxCollectionNodeKey({ type: "section", key: "alpha", index: 0, rawValue: {} }, 0)).toBe("section:alpha")
    expect(listboxCollectionNodeKey({ type: "item", key: "alpha", index: 0, rawValue: {} }, 1)).toBe("item:alpha")
  })
})
