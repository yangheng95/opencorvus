import { describe, expect, test } from "bun:test"
import { readProjectImage } from "../src/services/project-html"
import { artifactTableJSON, buildTableArtifactExports } from "../src/services/artifact-table"
import type { InteractiveArtifactPayload } from "../src/services/interactive-artifact"

type TablePayload = Extract<InteractiveArtifactPayload, { renderer: "table@1" }>

const telemetryTable: TablePayload = {
  schemaVersion: "1",
  renderer: "table@1",
  title: "Helios Telemetry Table",
  columns: [
    { id: "service", label: "Service", dataType: "string" },
    { id: "p95_ms", label: "P95 (ms)", dataType: "number" },
    { id: "healthy", label: "Healthy", dataType: "boolean" },
    { id: "region", label: "Region", dataType: "string" },
  ],
  rows: [
    { service: "helios-edge", p95_ms: 142, healthy: true, region: "us-east" },
    { service: "helios-ingest", p95_ms: 285, healthy: false, region: "eu-west" },
    { service: "helios-query", p95_ms: 410, healthy: false, region: "ap-south" },
    { service: "helios-sink", p95_ms: 115, healthy: true, region: "us-west" },
  ],
}

describe("Round 9 overlay pure coherence contracts (R9-04, R9-07)", () => {
  test("R9-04: readProjectImage converts plain-text image/svg+xml project reads into base64 SVG data URLs while preserving URL fragments", async () => {
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg"><text id="mark">Helios</text></svg>'
    const result = await readProjectImage(
      async () => ({
        type: "text",
        content: svgText,
        mimeType: "image/svg+xml",
      }),
      { path: "docs/diagram.svg", fragment: "#mark" },
    )
    expect(result.error).toBeUndefined()
    expect(result.value.startsWith("data:image/svg+xml;charset=utf-8;base64,")).toBe(true)
    expect(result.value.endsWith("#mark")).toBe(true)
    const encoded = result.value.slice("data:image/svg+xml;charset=utf-8;base64,".length, -"#mark".length)
    expect(Buffer.from(encoded, "base64").toString("utf8")).toBe(svgText)
  })

  test("R9-07: artifactTableJSON preserves declared column schema, ordered rows, typed scalars, and null cells", () => {
    const parsed = JSON.parse(
      artifactTableJSON(
        {
          columns: telemetryTable.columns,
          rows: [
            { region: "eu-west", service: "helios-ingest", p95_ms: 285, healthy: false },
            { service: "helios-unknown", p95_ms: null, healthy: true },
          ],
        },
      ),
    )
    expect(parsed).toEqual({
      columns: telemetryTable.columns,
      rows: [
        { service: "helios-ingest", p95_ms: 285, healthy: false, region: "eu-west" },
        { service: "helios-unknown", p95_ms: null, healthy: true, region: null },
      ],
    })
  })

  test("R9-07: published table@1 exports both CSV and JSON for original and filtered/sorted current results without doubling .json suffix", () => {
    const unsorted = buildTableArtifactExports({
      payload: telemetryTable,
      currentResultsLabel: "Current results",
    })
    expect(unsorted.map((file) => [file.filename, file.mime])).toEqual([
      ["Helios Telemetry Table.csv", "text/csv;charset=utf-8"],
      ["Helios Telemetry Table.json", "application/json"],
    ])
    const unsortedJson = unsorted[1]!
    expect("text" in unsortedJson ? JSON.parse(unsortedJson.text).rows.map((r: { p95_ms: number }) => r.p95_ms) : []).toEqual([
      142, 285, 410, 115,
    ])

    const sortedRows = [...telemetryTable.rows].sort((a, b) => Number(a.p95_ms) - Number(b.p95_ms))
    const sorted = buildTableArtifactExports({
      payload: telemetryTable,
      currentRows: sortedRows,
      currentResultsLabel: "Current results",
    })
    expect(sorted.map((file) => [file.filename, file.mime])).toEqual([
      ["Helios Telemetry Table.csv", "text/csv;charset=utf-8"],
      ["Helios Telemetry Table.json", "application/json"],
      ["Helios Telemetry Table - Current results.csv", "text/csv;charset=utf-8"],
      ["Helios Telemetry Table - Current results.json", "application/json"],
    ])
    const sortedJson = sorted[3]!
    expect("text" in sortedJson ? JSON.parse(sortedJson.text).rows.map((r: { p95_ms: number }) => r.p95_ms) : []).toEqual([
      115, 142, 285, 410,
    ])

    const alreadyJsonTitled = buildTableArtifactExports({
      payload: { ...telemetryTable, title: "telemetry.json" },
      currentResultsLabel: "当前结果",
    })
    expect(alreadyJsonTitled.map((file) => file.filename)).toEqual([
      "telemetry.json.csv",
      "telemetry.json",
    ])
  })
})
