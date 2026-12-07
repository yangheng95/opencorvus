import { expect, test } from "bun:test"
import cytoscape from "cytoscape"
import { artifactNetworkElements, artifactNetworkMatchingIDs, type ArtifactNetworkPayload } from "../src/services/artifact-network"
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
  const payload: ArtifactNetworkPayload = {
    ...published(),
    nodes: ids.map((id, index) => ({
      id, label: `节点 ${index}`, metadata: { batch: "0007", enabled: false, quantity: 0, note: null },
    })),
    edges: ids.map((id, index) => ({
      id, source: id, target: ids[(index + 1) % ids.length]!, directed: true, weight: index + 1,
    })),
  }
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
