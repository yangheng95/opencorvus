import { expect, test } from "bun:test"
import {
  artifactTreeMetadataText,
  artifactTreeVisibleNodes,
  createArtifactTreeSearch,
  normalizeArtifactTreeQuery,
} from "../src/services/artifact-tree"
import { jsonArtifactTree } from "../src/services/json-artifact"

const nodes = [
  { id: "packages", label: "packages" },
  { id: "components", label: "components", parentID: "packages" },
  { id: "app", label: "App.tsx", parentID: "components", description: "index: 1; bytes: 50553; kib: 49.3681640625" },
  {
    id: "inline",
    label: "InlineToolPart.tsx",
    parentID: "components",
    description: "index: 53; bytes: 27225; kib: 26.5869140625",
  },
  { id: "other", label: "other root", description: "index: 54" },
]
const search = createArtifactTreeSearch(nodes)

test("tree blank query returns the complete published node order and forest", () => {
  expect([...search(" \t ")]).toEqual(["packages", "components", "app", "inline", "other"])
})

test("tree search normalizes casing and outside whitespace while retaining the actual ancestor path", () => {
  expect(normalizeArtifactTreeQuery("  InlineToolPart\t")).toBe("inlinetoolpart")
  expect(search("  inLINETOOLpart\t")).toEqual(new Set(["inline", "components", "packages"]))
})

test("tree searches complete numeric descriptions at original precision", () => {
  expect(search("26.5869140625")).toEqual(new Set(["inline", "components", "packages"]))
  expect(search("49.3681640625")).toEqual(new Set(["app", "components", "packages"]))
})

test("tree query terms can span the same node label and description", () => {
  expect(search("Part.tsx index: 53")).toEqual(new Set(["inline", "components", "packages"]))
})

const unicodeNodes = [
  { id: "root", label: "模拟检验名录" },
  { id: "line", parentID: "root", label: "检验线路 A" },
  { id: "final", parentID: "line", label: "检验点 ος" },
  { id: "capital", parentID: "line", label: "检验点 ΟΣ" },
  { id: "normal", parentID: "line", label: "检验点 οσ" },
  { id: "micro", parentID: "line", label: "微米传感器", description: "量程 10 µm" },
  { id: "serial", parentID: "line", label: "历史登记设备", metadata: { "ſerial": "SYN-SENSOR-07" } },
]
const unicodeSearch = createArtifactTreeSearch(unicodeNodes)

for (const query of ["οσ", "ΟΣ", "ος"]) {
  test(`tree literal ${query} discovers all case-equivalent source labels and real ancestors`, () => {
    expect([...unicodeSearch(query)]).toEqual(["final", "line", "root", "capital", "normal"])
  })
}

test("tree searches equivalent micro signs in original descriptions", () => {
  expect([...unicodeSearch("μm")]).toEqual(["micro", "line", "root"])
  expect([...unicodeSearch("µm")]).toEqual(["micro", "line", "root"])
})

test("tree searches original metadata keys through the shared simple case fold", () => {
  expect([...unicodeSearch("serial")]).toEqual(["serial", "line", "root"])
  expect([...unicodeSearch("ſerial")]).toEqual(["serial", "line", "root"])
})

test("tree query identity uses canonical simple folding with original literal symbols", () => {
  expect([" οσ ", "ΟΣ", "ος", "µm", "ſerial", "İ-🙂-[A+B].*?"].map(normalizeArtifactTreeQuery))
    .toEqual(["οσ", "οσ", "οσ", "μm", "serial", "İ-🙂-[a+b].*?"])
})

test("canonical JSON tree uses the same literal fold and actual source parent paths", () => {
  const payload = jsonArtifactTree("原始.json", '{"ος":{"µm":0,"ſerial":false}}')
  const find = createArtifactTreeSearch(payload.nodes)
  expect([...find("οσ")]).toEqual(["json-1", "json-0"])
  expect([...find("μm")]).toEqual(["json-2", "json-1", "json-0"])
  expect([...find("serial")]).toEqual(["json-3", "json-1", "json-0"])
})

test("tree shared matches preserve one real ancestor path and independent roots", () => {
  expect(search("index:")).toEqual(new Set(["app", "inline", "components", "packages", "other"]))
  expect(search("components")).toEqual(new Set(["components", "packages"]))
})

test("JSON source values search through the same declared typed nodes and real parents", () => {
  const payload = jsonArtifactTree(
    "summary.json",
    '{"order_count":5,"total_amount":"35.60","by_region":{"华东":{"order_count":3,"total_amount":"28.25"},"华南":{"order_count":2,"total_amount":"7.35"}}}',
  )
  const find = createArtifactTreeSearch(payload.nodes)
  expect(find("28.25")).toEqual(new Set(["json-6", "json-4", "json-3", "json-0"]))
  expect(find("7.35")).toEqual(new Set(["json-9", "json-7", "json-3", "json-0"]))
})

const propertyNodes = [
  { id: "root", label: "Inventory", metadata: { revision: 3 } },
  { id: "line", label: "Line A", parentID: "root", metadata: { area: "North" } },
  {
    id: "pump",
    label: "Pump A",
    parentID: "line",
    metadata: { serial: "SYN-PUMP-041", quantity: 0, enabled: false, inspection: null, note: "" },
  },
  {
    id: "valve",
    label: "Valve B",
    parentID: "line",
    metadata: { serial: "SYN-VALVE-208", enabled: true, owner: "林工" },
  },
]
const propertySearch = createArtifactTreeSearch(propertyNodes)

test.each(["Pump false", "false Pump", " Pump\tfalse ", "Pump　false"])(
  "all query terms discover one original node and its real ancestors: %s", query => {
    expect(propertySearch(query)).toEqual(new Set(["pump", "line", "root"]))
  },
)

test("terms combine the same node's metadata keys, values and original scalar content", () => {
  expect(propertySearch("owner 林工 true")).toEqual(new Set(["valve", "line", "root"]))
  expect(propertySearch("quantity 0 false")).toEqual(new Set(["pump", "line", "root"]))
  expect(propertySearch('Pump note "" null')).toEqual(new Set(["pump", "line", "root"]))
})

test("multiple literal terms retain the shared Unicode fold and original matching IDs", () => {
  expect([...unicodeSearch("检验点 ΟΣ")]).toEqual(["final", "line", "root", "capital", "normal"])
  expect([...unicodeSearch("量程 μm")]).toEqual(["micro", "line", "root"])
  expect([...unicodeSearch("serial SYN-SENSOR")]).toEqual(["serial", "line", "root"])
})

test("JSON query terms match one original key/value node before retaining its ancestors", () => {
  const payload = jsonArtifactTree("目录.json", '{"甲":{"owner":"林工","enabled":false},"乙":{"owner":"张工","enabled":true}}')
  const find = createArtifactTreeSearch(payload.nodes)
  expect([...find("owner 林工")]).toEqual(["json-2", "json-1", "json-0"])
  expect([...find("enabled true")]).toEqual(["json-6", "json-4", "json-0"])
})

test("published metadata keys and original string values retain their actual ancestor paths", () => {
  expect(propertySearch("  syn-pump-041 ")).toEqual(new Set(["pump", "line", "root"]))
  expect(propertySearch("林工")).toEqual(new Set(["valve", "line", "root"]))
  expect(propertySearch("inspection")).toEqual(new Set(["pump", "line", "root"]))
  expect(propertySearch("north")).toEqual(new Set(["line", "root"]))
})

test("metadata scalar content maps to explicit preserved text and matching paths", () => {
  expect([0, false, null, "", 26.5869140625, "原文"].map(artifactTreeMetadataText)).toEqual([
    "0",
    "false",
    "null",
    '""',
    "26.5869140625",
    "原文",
  ])
  expect(propertySearch("0")).toEqual(new Set(["pump", "line", "root", "valve"]))
  expect(propertySearch("false")).toEqual(new Set(["pump", "line", "root"]))
  expect(propertySearch("null")).toEqual(new Set(["pump", "line", "root"]))
  expect(propertySearch('""')).toEqual(new Set(["pump", "line", "root"]))
  expect(propertySearch("true")).toEqual(new Set(["valve", "line", "root"]))
})

const forest = [
  { id: "leaf-a", parentID: "branch", label: "Same" },
  { id: "root", label: "First" },
  { id: "branch", parentID: "root", label: "Branch" },
  { id: "leaf-b", parentID: "branch", label: "Same" },
  { id: "root-two", label: "Second" },
  { id: "leaf-c", parentID: "root-two", label: "Same" },
  { id: "archive", label: "Archive" },
]
const forestIndex = new Map<string | undefined, typeof forest>()
for (const node of forest) {
  const siblings = forestIndex.get(node.parentID) ?? []
  siblings.push(node)
  forestIndex.set(node.parentID, siblings)
}
const allForestIDs = new Set(forest.map((node) => node.id))

test("visible forest follows source sibling order across roots and the current expansion depth", () => {
  expect(artifactTreeVisibleNodes(forestIndex, allForestIDs, (_id, depth) => depth < 1).map((node) => node.id))
    .toEqual(["root", "branch", "root-two", "leaf-c", "archive"])
})

test("complete expanded forest preserves original nodes, duplicate labels and the authored array", () => {
  const original = structuredClone(forest)
  expect({ visible: artifactTreeVisibleNodes(forestIndex, allForestIDs, () => true), source: forest }).toStrictEqual({
    visible: [forest[1], forest[2], forest[0], forest[3], forest[4], forest[5], forest[6]],
    source: original,
  })
})

test("filtered forest uses the same actual ancestor set and reader branch choices", () => {
  const visible = createArtifactTreeSearch(forest)("same")
  expect(artifactTreeVisibleNodes(forestIndex, visible, (id) => id === "root-two").map((node) => node.id))
    .toEqual(["root", "root-two", "leaf-c"])
  expect(artifactTreeVisibleNodes(forestIndex, visible, () => true).map((node) => node.id))
    .toEqual(["root", "branch", "leaf-a", "leaf-b", "root-two", "leaf-c"])
})

test("an exact descendant query retains its real source path in visible depth-first order", () => {
  const visible = new Set(["root", "branch", "leaf-b"])
  expect(artifactTreeVisibleNodes(forestIndex, visible, () => true).map((node) => node.id))
    .toEqual(["root", "branch", "leaf-b"])
})
