import { expect, test } from "bun:test"
import { vega, type Result } from "vega-embed"
import {
  artifactVegaInteractionChanges,
  artifactVegaInteractionState,
  artifactVegaReadingState,
} from "../src/services/artifact-vega-state"
import { artifactVegaPosition, setArtifactVegaPosition } from "../src/store/conversation-ui"

function nativeDataflow(width: number, height: number) {
  const vgSpec = {
    width,
    height,
    background: "white",
    signals: [{ name: "chosen", value: "all" }],
    data: [
      { name: "selection", values: [] },
      {
        name: "records",
        values: [
          { site: "A", value: 3 },
          { site: "B", value: 7 },
        ],
      },
      {
        name: "visible",
        source: "records",
        transform: [{ type: "filter", expr: "chosen === 'all' || datum.site === chosen" }],
      },
    ],
  } satisfies Parameters<typeof vega.parse>[0]
  const view = new vega.View(vega.parse(vgSpec), { renderer: "none" })
  return { view, vgSpec } satisfies Pick<Result, "view" | "vgSpec">
}

test("native Vega selection and data survive two retirements while the new view owns its dimensions", async () => {
  const first = nativeDataflow(320, 240)
  const second = nativeDataflow(900, 480)
  const third = nativeDataflow(650, 360)
  try {
    await first.view.runAsync()
    first.view.signal("chosen", "B")
    first.view.change("selection", vega.changeset().insert([{ site: "B" }]))
    await first.view.runAsync()
    const position = {
      source: { kind: "two-site" },
      data: [{ site: "A" }, { site: "B" }],
      state: artifactVegaInteractionState(first),
    }
    setArtifactVegaPosition("native-chart-round-trip", position, { revision: 2401 })
    await second.view.runAsync()
    second.view.setState(
      artifactVegaInteractionChanges(
        artifactVegaReadingState(
          artifactVegaPosition("native-chart-round-trip", { revision: 2401 }),
          JSON.parse(JSON.stringify(position.source)),
          JSON.parse(JSON.stringify(position.data)),
        )!,
        second.view.getState(),
      ),
    )
    await second.view.runAsync()
    expect(second.view.signal("chosen")).toBe("B")
    expect(second.view.data("visible").map(({ site, value }) => ({ site, value }))).toEqual([{ site: "B", value: 7 }])
    expect(second.view.data("selection").map(({ site }) => site)).toEqual(["B"])
    expect([second.view.width(), second.view.height(), second.view.background()]).toEqual([900, 480, "white"])
    await third.view.runAsync()
    third.view.setState(artifactVegaInteractionChanges(artifactVegaInteractionState(second), third.view.getState()))
    await third.view.runAsync()
    expect(third.view.data("selection").map(({ site }) => site)).toEqual(["B"])
    expect(third.view.data("visible").map(({ site, value }) => ({ site, value }))).toEqual([{ site: "B", value: 7 }])
    expect([third.view.width(), third.view.height()]).toEqual([650, 360])
  } finally {
    first.view.finalize()
    second.view.finalize()
    third.view.finalize()
  }
})

test("native reading positions retain each actual view and captured authority independently", async () => {
  const views = [nativeDataflow(300, 240), nativeDataflow(400, 260), nativeDataflow(500, 280)]
  const owners = [
    { id: JSON.stringify(["session-one/artifact-one", "view-A"]), authority: { revision: 2402 }, chosen: "A" },
    { id: JSON.stringify(["session-one/artifact-one", "view-B"]), authority: { revision: 2402 }, chosen: "B" },
    { id: JSON.stringify(["session-one/artifact-one", "view-A"]), authority: { revision: 2403 }, chosen: "all" },
  ]
  try {
    for (const [index, owner] of owners.entries()) {
      const result = views[index]!
      await result.view.runAsync()
      result.view.signal("chosen", owner.chosen)
      await result.view.runAsync()
      setArtifactVegaPosition(
        owner.id,
        {
          source: { chart: "sites" },
          data: [{ site: "A" }, { site: "B" }],
          state: artifactVegaInteractionState(result),
        },
        owner.authority,
      )
    }
    expect(owners.map((owner) => artifactVegaPosition(owner.id, owner.authority)!.state.signals!.chosen)).toEqual([
      "A",
      "B",
      "all",
    ])
    expect(owners.map((owner) => artifactVegaPosition(owner.id, owner.authority)!.data)).toEqual(
      owners.map(() => [{ site: "A" }, { site: "B" }]),
    )
  } finally {
    for (const result of views) result.view.finalize()
  }
})
