import { expect, test } from "bun:test"
import * as apiState from "../src/services/api-state"
import * as ui from "../src/store/conversation-ui"
import {
  pushWorkspaceLocation,
  replaceWorkspaceLocation,
  workspaceLocationFromSearch,
  workspaceLocationHref,
} from "../src/services/workspace-location"

test("BR-02: standalone artifact display state persists filters and search queries outside active conversations and isolates by authority", () => {
  ui.clearConversationUiState()
  const dashboardKey = JSON.stringify(["artifact-reader", "interactive", "space-direct", "dashboard-sales"])
  const networkKey = JSON.stringify(["artifact-reader", "interactive", "space-direct", "network-topology"])

  apiState.configure({ serverUrl: "http://127.0.0.1:18666" })
  ui.setConversationArtifactDisplayState(dashboardKey, { dashboardFilters: { region: "北区" } })
  ui.setConversationArtifactDisplayState(networkKey, { query: "南京" })
  expect(ui.conversationArtifactDisplayState(dashboardKey)).toEqual({ dashboardFilters: { region: "北区" } })
  expect(ui.conversationArtifactDisplayState(networkKey)).toEqual({ query: "南京" })

  // Switching API authority isolates standalone presentation state.
  apiState.configure({ serverUrl: "http://127.0.0.1:18667" })
  expect(ui.conversationArtifactDisplayState(dashboardKey)).toBeUndefined()
  ui.setConversationArtifactDisplayState(dashboardKey, { dashboardFilters: { region: "华东" } })
  expect(ui.conversationArtifactDisplayState(dashboardKey)).toEqual({ dashboardFilters: { region: "华东" } })

  // Active conversations continue using their own isolated conversation bucket.
  ui.loadConversationUiStateForSource({ kind: "session", id: "br02-conversation" }, { revision: 901 })
  ui.setConversationArtifactDisplayState(dashboardKey, { dashboardFilters: { region: "华南" } })
  expect(ui.conversationArtifactDisplayState(dashboardKey)).toEqual({ dashboardFilters: { region: "华南" } })
})

test("BR-04: pushing Space after Mission Board preserves Mission Board as the preceding history entry while Space filter refinements replace in place", () => {
  const entries: string[] = ["http://127.0.0.1:18666/ui/?launcher=chat&productPillar=code"]
  let index = 0
  const originalWindow = (globalThis as { window?: unknown }).window
  const mockWindow = {
    location: {
      get href() {
        return entries[index]!
      },
      get search() {
        return new URL(entries[index]!).search
      },
    },
    history: {
      state: null as unknown,
      pushState(state: unknown, _title: string, url?: string | URL | null) {
        entries.splice(index + 1)
        entries.push(String(url))
        index = entries.length - 1
        this.state = state
      },
      replaceState(state: unknown, _title: string, url?: string | URL | null) {
        entries[index] = String(url)
        this.state = state
      },
    },
  }
  ;(globalThis as { window?: unknown }).window = mockWindow
  try {
    pushWorkspaceLocation({ kind: "mission-board" })
    pushWorkspaceLocation({ kind: "space" })
    replaceWorkspaceLocation({ kind: "space", category: "spreadsheet", search: "预算" })

    expect(entries).toEqual([
      "http://127.0.0.1:18666/ui/?launcher=chat&productPillar=code",
      workspaceLocationHref({ kind: "mission-board" }, "http://127.0.0.1:18666/ui/"),
      workspaceLocationHref({ kind: "space", category: "spreadsheet", search: "预算" }, "http://127.0.0.1:18666/ui/"),
    ])
    expect(workspaceLocationFromSearch(new URL(entries[1]!).search)).toEqual({ kind: "mission-board" })
    expect(workspaceLocationFromSearch(new URL(entries[2]!).search)).toEqual({
      kind: "space",
      category: "spreadsheet",
      search: "预算",
    })
  } finally {
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = originalWindow
  }
})
