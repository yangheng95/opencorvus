import { afterEach, describe, expect, test } from "bun:test"
import type { Model, ProviderListResponse } from "@opencorvus-ai/sdk"
import { computeFittedTimelineWindow } from "../src/services/artifact-timeline"
import { resolveResponsiveCategoryAxisLayout } from "../src/services/artifact-vega-layout"
import {
  composerModelCatalogStatus,
  loadedConnectedModelIDs,
  resolveComposerModelState,
} from "../src/services/composer-model"
import {
  isWorkspaceProviderCatalogRefreshing,
  refreshWorkspaceConfigurationAndProviders,
} from "../src/services/config-load"
import { captureApiAuthority, configure } from "../src/services/api"
import {
  HOST_CAPABILITIES,
  type HostTransport,
  type TransportRequest,
  type TransportResponse,
} from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { appStore, setAppStore, setConfigSnapshot } from "../src/store/app"
import { boardStore, setBoardStore } from "../src/store/board"
import { settingsStore, setSettingsStore } from "../src/store/settings"

const TEST_DIR = "C:/fixture/slice-at-proj"

function makeModel(providerID: string, id: string, name: string): Model {
  const text = { text: true, image: false, audio: false, video: false, pdf: false }
  return {
    id,
    name,
    providerID,
    variants: {},
    api: { id, npm: "@ai-sdk/openai", protocol: "openai-chat" },
    capabilities: {
      input: text,
      output: text,
      reasoning: false,
      temperature: true,
      attachment: false,
      interleaved: false,
      toolcall: true,
    },
    cost: { available: false, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 8192, output: 2048 },
    headers: {},
    options: {},
    status: "active",
    release_date: "2026-01-01",
  }
}

function makeCatalog(models: Array<{ id: string; name: string }>): ProviderListResponse {
  return {
    all: [
      {
        id: "astra",
        name: "Astra local",
        source: "config",
        env: [],
        options: {},
        models: Object.fromEntries(models.map((item) => [item.id, makeModel("astra", item.id, item.name)])),
      },
    ],
    accountUsage: {},
    issues: [],
    connected: models.length > 0 ? ["astra"] : [],
    default: models.length > 0 ? { astra: models[0]!.id } : {},
  }
}

describe("Slices AS–AT pure coherence contracts", () => {
  afterEach(() => {
    __setHostTransportForTest(null)
    setAppStore({
      config: null,
      providerCatalog: null,
      providerAuth: null,
      providerLoadIssues: [],
      configLoadIssues: [],
      composerModel: "",
      composerVariant: "",
      composerInheritedVariant: "",
      composerModelLoading: false,
    })
    setBoardStore({
      selectedSource: null,
    })
    setSettingsStore({ directory: "" })
  })
  test("AT-01: computeFittedTimelineWindow is idempotent and keeps all rightmost point labels strictly inside canvas bounds", () => {
    const items = [
      { start: Date.parse("2026-12-10T09:00:00+08:00"), kind: "point" as const, pixelWidth: 82 },
      { start: Date.parse("2026-12-14T09:00:00+08:00"), kind: "point" as const, pixelWidth: 74 },
      { start: Date.parse("2026-12-18T09:00:00+08:00"), kind: "point" as const, pixelWidth: 82 },
      { start: Date.parse("2026-12-22T09:00:00+08:00"), kind: "point" as const, pixelWidth: 80 },
      { start: Date.parse("2026-12-26T09:00:00+08:00"), kind: "point" as const, pixelWidth: 78 },
    ]
    const canvasWidth = 280
    const first = computeFittedTimelineWindow({ items, canvasWidth })
    const second = computeFittedTimelineWindow({ items, canvasWidth })
    const third = computeFittedTimelineWindow({ items, canvasWidth })
    expect(first).toBeDefined()
    expect(second).toEqual(first)
    expect(third).toEqual(first)

    const { start, end } = first!
    const span = end - start
    for (const item of items) {
      const leftPx = ((item.start - start) / span) * canvasWidth
      const rightPx = leftPx + item.pixelWidth
      expect(leftPx).toBeGreaterThanOrEqual(15.5)
      expect(rightPx).toBeLessThanOrEqual(canvasWidth - 15.5)
    }
  })

  test("AT-02: refreshWorkspaceConfigurationAndProviders reconciles config and provider catalog together without false unavailable state", async () => {
    configure({ baseUrl: "http://127.0.0.1:18099" })
    setSettingsStore({ directory: TEST_DIR })
    setBoardStore({ selectedSource: null })
    setConfigSnapshot({ model: "astra/stream-at" })
    setAppStore({
      providerCatalog: makeCatalog([{ id: "stream-at", name: "Stream AT" }]),
      providerLoadIssues: [],
      composerModel: "",
    })

    let resolveProvider!: (response: TransportResponse) => void
    const providerDeferred = new Promise<TransportResponse>((resolve) => {
      resolveProvider = resolve
    })
    const seenPaths: string[] = []
    const transport: HostTransport = {
      capabilities: HOST_CAPABILITIES.web,
      request: async (req: TransportRequest): Promise<TransportResponse> => {
        seenPaths.push(req.path)
        if (req.path.startsWith("config")) {
          return { status: 200, ok: true, headers: {}, body: { model: "astra/stream-at-2" } }
        }
        if (req.path.startsWith("channel")) {
          return { status: 200, ok: true, headers: {}, body: [] }
        }
        if (req.path.startsWith("provider/auth")) {
          return { status: 200, ok: true, headers: {}, body: {} }
        }
        if (req.path.startsWith("provider")) {
          return providerDeferred
        }
        return { status: 200, ok: true, headers: {}, body: {} }
      },
      subscribeEvents: () => () => {},
    }
    __setHostTransportForTest(transport)

    const authority = captureApiAuthority()
    const refreshPromise = refreshWorkspaceConfigurationAndProviders(TEST_DIR, { authority })

    // Wait for /config to settle while /provider is still in flight
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(isWorkspaceProviderCatalogRefreshing(TEST_DIR)).toBe(true)
    expect(appStore.config?.model).toBe("astra/stream-at-2")
    expect(composerModelCatalogStatus()).toBe("pending")

    const midState = resolveComposerModelState({
      selectedSource: false,
      composerModel: appStore.composerModel,
      config: appStore.config,
      catalogStatus: composerModelCatalogStatus(),
      connectedModelIDs: loadedConnectedModelIDs(),
    })
    expect(midState).toEqual({
      effectiveModel: "astra/stream-at-2",
      available: false,
      requiresSelection: false,
      checking: true,
    })

    // Resolve /provider with the newly added model
    resolveProvider({
      status: 200,
      ok: true,
      headers: {},
      body: makeCatalog([
        { id: "stream-at", name: "Stream AT" },
        { id: "stream-at-2", name: "Stream AT Two" },
      ]),
    })
    await refreshPromise

    expect(isWorkspaceProviderCatalogRefreshing(TEST_DIR)).toBe(false)
    expect(composerModelCatalogStatus()).toBe("ready")
    const settledState = resolveComposerModelState({
      selectedSource: false,
      composerModel: appStore.composerModel,
      config: appStore.config,
      catalogStatus: composerModelCatalogStatus(),
      connectedModelIDs: loadedConnectedModelIDs(),
    })
    expect(settledState).toEqual({
      effectiveModel: "astra/stream-at-2",
      available: true,
      requiresSelection: false,
    })
    expect(seenPaths.some((p) => p.startsWith("provider"))).toBe(true)
  })

  test("AT-04: resolveResponsiveCategoryAxisLayout preserves all 6 nominal labels in narrow docks and keeps greedy thinning for overcrowded axes", () => {
    const spec = {
      mark: "bar",
      encoding: {
        x: { field: "region", type: "nominal", title: "Region" },
        y: { field: "units", type: "quantitative", title: "Units sold" },
      },
    }
    const sixCities = [
      { region: "London", units: 410 },
      { region: "Los Angeles", units: 220 },
      { region: "Madrid", units: 610 },
      { region: "Singapore", units: 340 },
      { region: "Tokyo", units: 700 },
      { region: "北京", units: 540 },
    ]

    // Narrow right dock (~260px): 6 bars should rotate to -45° with labelOverlap: false so every bar stays labeled
    const narrow = resolveResponsiveCategoryAxisLayout({
      spec,
      data: sixCities,
      measuredWidth: 260,
      containerSized: true,
    })
    expect(narrow.axisBand).toMatchObject({
      labelAngle: -45,
      labelOverlap: false,
    })

    // Ultra-narrow dock (~210px): 6 bars step to -60° with labelOverlap: false
    const ultraNarrow = resolveResponsiveCategoryAxisLayout({
      spec,
      data: sixCities,
      measuredWidth: 210,
      containerSized: true,
    })
    expect(ultraNarrow.axisBand).toMatchObject({
      labelAngle: -60,
      labelOverlap: false,
    })

    // Overcrowded 30-category axis (~260px): even -90° would physically collide, so greedy thinning activates
    const thirtyCategories = Array.from({ length: 30 }, (_, i) => ({ region: `Cat-${i}`, units: i + 1 }))
    const dense = resolveResponsiveCategoryAxisLayout({
      spec,
      data: thirtyCategories,
      measuredWidth: 260,
      containerSized: true,
    })
    expect(dense.axisBand).toMatchObject({
      labelAngle: -90,
      labelOverlap: "greedy",
    })
  })
})
