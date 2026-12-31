import { expect, test } from "bun:test"
import cytoscape from "cytoscape"
import {
  artifactNetworkElements,
  artifactNetworkMatchingIDs,
  projectNetworkViewport,
  type ArtifactNetworkPayload,
} from "../src/services/artifact-network"
import { artifactExports } from "../src/services/artifact-export"

function published(): ArtifactNetworkPayload {
  return {
    schemaVersion: "1", renderer: "network@1", title: "来源关系", layout: "breadthfirst",
    nodes: [
      { id: "all", label: "全量 35.60", metadata: { count: 5, amount: "35.60" } },
      { id: "east", label: "华东 28.25", metadata: { region: "华东", amount: "28.25" } },
    ],
    edges: [{ id: "all-east", source: "all", target: "east", directed: true }],
  }
}

const searchable: ArtifactNetworkPayload = {
  ...published(),
  nodes: [
    { id: "supplier-a", label: "北仓供应商", group: "华东", metadata: { 登记号: "SYN-EA-001", 验收状态: "已验收", 可用: true, 额度: 0, 备注: "" } },
    { id: "supplier-b", label: "北仓供应商", group: "华北", metadata: { 登记号: "SYN-NB-004", 验收状态: "待复核", 可用: false, 额度: 12.3, 备注: null } },
    { id: "sensor", label: "检验点 ος", group: "量程 10 µm", metadata: { "ſerial": "SYN-SENSOR-07" } },
  ],
  edges: [{ id: "supplier-a", source: "supplier-a", target: "supplier-b", directed: true }],
}

test.each([
  ["SYN-NB-004", ["supplier-b"]],
  ["supplier-a", ["supplier-a"]],
  ["华北 false", ["supplier-b"]],
  ["北仓 已验收", ["supplier-a"]],
  [" 北仓\t待复核 ", ["supplier-b"]],
  ["北仓　待复核", ["supplier-b"]],
  ['备注 "" true', ["supplier-a"]],
  ["备注 null 12.3", ["supplier-b"]],
  ["检验点 ΟΣ", ["sensor"]],
  ["量程 μm serial", ["sensor"]],
])("query %s returns the matching original node identity", (query, ids) => {
  expect([...artifactNetworkMatchingIDs(searchable, query as string)]).toEqual(ids)
})

test("shared labels and blank queries retain distinct original identities in authored order", () => {
  expect([...artifactNetworkMatchingIDs(searchable, "北仓")]).toEqual(["supplier-a", "supplier-b"])
  expect([...artifactNetworkMatchingIDs(searchable, "\t　")]).toEqual(["supplier-a", "supplier-b", "sensor"])
})

test("network search matches canonical spellings across original labels, IDs and metadata", () => {
  const payload = {
    ...published(),
    nodes: [
      { id: "G", label: "Cafe\u0301 ☕ 合影", metadata: { 场地: "Montréal" } },
      { id: "G-Cafe\u0301", label: "撤场" },
    ],
    edges: [],
  }
  expect([...artifactNetworkMatchingIDs(payload, "CAFÉ 合影 Montre\u0301al")]).toEqual(["G"])
  expect([...artifactNetworkMatchingIDs(payload, "G-Café")]).toEqual(["G-Cafe\u0301"])
})

test("matching reads canonical published metadata alongside independent mutable graph data", () => {
  const graph = artifactNetworkElements(searchable)
  graph[0]!.data.metadata.登记号 = "drawing-only"
  expect([...artifactNetworkMatchingIDs(searchable, "SYN-EA-001 true")]).toEqual(["supplier-a"])
  const file = artifactExports(searchable)[0]!
  if (!("text" in file)) throw new Error("Network export must provide JSON text")
  expect(JSON.parse(file.text)).toEqual({ nodes: searchable.nodes, edges: searchable.edges })
})

test("graph elements retain source identities and provide scoped native references", () => {
  expect(artifactNetworkElements(published()).map((element) => element.data)).toEqual([
    { id: "node:all", originalID: "all", label: "全量 35.60", metadata: { count: 5, amount: "35.60" } },
    { id: "node:east", originalID: "east", label: "华东 28.25", metadata: { region: "华东", amount: "28.25" } },
    { id: "edge:all-east", originalID: "all-east", source: "node:all", target: "node:east", directed: true, weight: 1 },
  ])
})

test("published export retains exact source values while graph data changes", () => {
  const payload = published()
  const graph = artifactNetworkElements(payload)
  Object.assign(graph[0]!.data, { themeColor: "#ffffff", themeSize: 46 })
  graph[0]!.data.metadata.amount = "99.99"
  graph[2]!.data.weight = 3
  graph[2]!.data.directed = false
  expect(graph[0]!.data.metadata.amount).toBe("99.99")
  expect(graph[2]!.data).toEqual({ id: "edge:all-east", originalID: "all-east", source: "node:all", target: "node:east", directed: false, weight: 3 })
  const file = artifactExports(payload)[0]!
  expect(file.mime).toBe("application/json")
  if (!("text" in file)) throw new Error("Network export must provide JSON text")
  expect(JSON.parse(file.text)).toEqual({
    nodes: [
      { id: "all", label: "全量 35.60", metadata: { count: 5, amount: "35.60" } },
      { id: "east", label: "华东 28.25", metadata: { region: "华东", amount: "28.25" } },
    ],
    edges: [{ id: "all-east", source: "all", target: "east", directed: true }],
  })
})

test("native graph imports complete shared node and edge identities with their original endpoints", () => {
  const ids = ["all", "node:all", "edge:all", "中文:节点"]
  const payload = {
    ...published(),
    nodes: ids.map((id, index) => ({
      id, label: `节点 ${index}`, metadata: { batch: "0007", enabled: false, quantity: 0, note: null },
    })),
    edges: ids.map((id, index) => ({
      id, source: id, target: ids[(index + 1) % ids.length]!, directed: true, weight: index + 1,
    })),
  } satisfies ArtifactNetworkPayload
  const graph = cytoscape({ headless: true, elements: artifactNetworkElements(payload), layout: { name: "preset" } })
  try {
    expect({
      nodes: graph.nodes().map((node) => ({
        id: node.data("originalID"), label: node.data("label"), metadata: node.data("metadata"),
      })),
      edges: graph.edges().map((edge) => ({
        id: edge.data("originalID"), source: edge.source().data("originalID"), target: edge.target().data("originalID"),
        directed: edge.data("directed"), weight: edge.data("weight"),
      })),
    }).toEqual({ nodes: payload.nodes, edges: payload.edges })
  } finally {
    graph.destroy()
  }
})

test("projectNetworkViewport scales custom pan and zoom to keep the focal model point centered across Right Dock and Expand resizes", () => {
  const from = { width: 740, height: 420 }
  const initialPan = { x: 110, y: 80 }
  const initialZoom = 1.4
  const centerModelX = (from.width / 2 - initialPan.x) / initialZoom
  const centerModelY = (from.height / 2 - initialPan.y) / initialZoom

  const narrowed = projectNetworkViewport({
    pan: initialPan,
    zoom: initialZoom,
    from,
    to: { width: 340, height: 420 },
    minZoom: 0.1,
    maxZoom: 4,
  })
  expect(narrowed.zoom).toBeCloseTo(initialZoom * (340 / 420), 6)
  expect((340 / 2 - narrowed.pan.x) / narrowed.zoom).toBeCloseTo(centerModelX, 6)
  expect((420 / 2 - narrowed.pan.y) / narrowed.zoom).toBeCloseTo(centerModelY, 6)

  const expanded = projectNetworkViewport({
    pan: initialPan,
    zoom: initialZoom,
    from,
    to: { width: 1120, height: 620 },
    minZoom: 0.1,
    maxZoom: 4,
  })
  expect(expanded.zoom).toBeCloseTo(initialZoom * (620 / 420), 6)
  expect((1120 / 2 - expanded.pan.x) / expanded.zoom).toBeCloseTo(centerModelX, 6)
  expect((620 / 2 - expanded.pan.y) / expanded.zoom).toBeCloseTo(centerModelY, 6)

  const unchanged = projectNetworkViewport({
    pan: initialPan,
    zoom: initialZoom,
    from,
    to: { width: 740, height: 420 },
    minZoom: 0.1,
    maxZoom: 4,
  })
  expect(unchanged).toEqual({ pan: initialPan, zoom: initialZoom })

  const clamped = projectNetworkViewport({
    pan: initialPan,
    zoom: 3.5,
    from: { width: 340, height: 420 },
    to: { width: 1200, height: 800 },
    minZoom: 0.1,
    maxZoom: 4,
  })
  expect(clamped.zoom).toBe(4)
  const clampedModelX = (340 / 2 - initialPan.x) / 3.5
  const clampedModelY = (420 / 2 - initialPan.y) / 3.5
  expect((1200 / 2 - clamped.pan.x) / clamped.zoom).toBeCloseTo(clampedModelX, 6)
  expect((800 / 2 - clamped.pan.y) / clamped.zoom).toBeCloseTo(clampedModelY, 6)
})

test("manual network camera returns to its original pan and zoom after repeated aspect changes", () => {
  const dock = { width: 360, height: 420 }
  const inline = { width: 740, height: 420 }
  const expanded = { width: 1080, height: 480 }
  let camera = { pan: { x: 52, y: -83 }, zoom: 1.5 }
  let from = dock
  for (const to of [expanded, dock, expanded, inline, dock]) {
    camera = projectNetworkViewport({ ...camera, from, to, minZoom: 0.1, maxZoom: 4 })
    from = to
  }
  expect(camera.zoom).toBeCloseTo(1.5, 6)
  expect(camera.pan.x).toBeCloseTo(52, 6)
  expect(camera.pan.y).toBeCloseTo(-83, 6)
})
