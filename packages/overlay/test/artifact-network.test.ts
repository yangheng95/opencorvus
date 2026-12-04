import { expect, test } from "bun:test"
import cytoscape from "cytoscape"
import { artifactNetworkElements, type ArtifactNetworkPayload } from "../src/services/artifact-network"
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
    graph.nodes().filter((node) => node.data("originalID") === "node:all").select()
    expect(graph.nodes(":selected").map((node) => node.data("originalID"))).toEqual(["node:all"])
  } finally {
    graph.destroy()
  }
})
