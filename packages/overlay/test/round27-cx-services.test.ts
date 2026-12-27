import { expect, test } from "bun:test"
import type { ArtifactReadLocator } from "@opencorvus-ai/plugin/artifact-read-locator-key"
import { captureApiAuthority } from "../src/services/api-state"
import {
  openTaskArtifactInRightDock, registerRightDockArtifactPresenter, removeRightDockArtifactTab,
} from "../src/services/right-dock-artifact"
import { createRightDockController, displayedFrameDocument } from "../src/services/right-dock-controller"
import type { PersistedRightDockProjectState } from "../src/services/right-dock-persistence"
import { artifactTimelinePosition, setArtifactTimelinePosition } from "../src/store/conversation-ui"
import { clearRightDockPersistenceSuspension, suspendRightDockPersistence } from "../src/store/right-dock"

function layout(path: string, updatedAt: number): PersistedRightDockProjectState {
  return { open: true, expanded: false, activeTabIndex: 0, tabs: [{ kind: "file", path }], updatedAt }
}

function persistence(canRestore: () => boolean, load: () => Promise<PersistedRightDockProjectState | null>) {
  const writes: Array<{ serverUrl: string; directory: string; snapshot: PersistedRightDockProjectState }> = []
  const dock = createRightDockController({
    canRestore,
    openTab: tab => tab.kind,
    openFile: async () => true,
    registerFile: tab => tab.path,
    restoreLayout() {},
  }, load, async (serverUrl, directory, snapshot) => {
    writes.push({ serverUrl, directory, snapshot })
  })
  return { dock, writes }
}

test("project departure flushes the last accepted snapshot under its original server and directory", async () => {
  const authority = captureApiAuthority()
  const from = { serverUrl: "https://one.example", directory: "D:/cx/one", authority }
  const to = { serverUrl: "https://two.example", directory: "D:/cx/two", authority }
  const { dock, writes } = persistence(() => true, async () => null)
  try {
    await dock.select(from)
    dock.schedule(from, layout("initial.ts", 1))
    const accepted = layout("current.ts", 2)
    dock.schedule(from, accepted)
    suspendRightDockPersistence(from.directory, authority.revision)
    dock.schedule(from, { ...accepted, open: false, tabs: [], updatedAt: 3 })
    await dock.select(to)
    expect(writes).toEqual([{ serverUrl: from.serverUrl, directory: from.directory, snapshot: accepted }])
    const next = layout("other.ts", 4)
    dock.schedule(to, next)
    await dock.select()
    expect(writes.at(-1)).toEqual({ serverUrl: to.serverUrl, directory: to.directory, snapshot: next })
  } finally {
    dock.dispose()
    clearRightDockPersistenceSuspension()
  }
})

test("an explicit layout survives a skipped restore during or after the storage read", async () => {
  const project = { serverUrl: "https://cx.example", directory: "D:/cx/claimed", authority: captureApiAuthority() }
  for (const duringLoad of [true, false]) {
    const saved = Promise.withResolvers<PersistedRightDockProjectState>()
    const reading = Promise.withResolvers<void>()
    let claimed = false
    const { dock, writes } = persistence(() => !claimed, () => {
      reading.resolve()
      return saved.promise
    })
    try {
      const selected = dock.select(project)
      await reading.promise
      const explicit = layout("chosen.ts", 2)
      claimed = true
      if (duringLoad) dock.schedule(project, explicit)
      saved.resolve(layout("previous.ts", 1))
      await selected
      if (!duringLoad) dock.schedule(project, explicit)
      await dock.select()
      expect(writes).toEqual([{ serverUrl: project.serverUrl, directory: project.directory, snapshot: explicit }])
    } finally {
      dock.dispose()
    }
  }
})

test("timeline intent, selection and custom window round-trip per authority and reader", () => {
  const authority = captureApiAuthority()
  const other = { revision: authority.revision + 1 }
  const window = { start: 1000, end: 5000 }
  const all = { fitted: true, fitScope: "all" as const, window, selection: ["A"] }
  const authored = { fitted: true, fitScope: "authored" as const, window, selection: ["B"] }
  const custom = { fitted: false, window: { start: 2000, end: 3000 }, selection: ["C"] }
  setArtifactTimelinePosition("cx:primary", all, authority)
  setArtifactTimelinePosition("cx:secondary", authored, authority)
  setArtifactTimelinePosition("cx:primary", custom, other)
  expect(artifactTimelinePosition("cx:primary", authority)).toEqual(all)
  expect(artifactTimelinePosition("cx:secondary", authority)).toEqual(authored)
  expect(artifactTimelinePosition("cx:primary", other)).toEqual(custom)
})

test("task resources forward the focus option on creation and reuse of their stable tab", () => {
  const opens: Array<[string, { focus?: boolean } | undefined]> = []
  const release = registerRightDockArtifactPresenter({
    openTab: (id, options) => opens.push([id, options]),
    closeTab() {},
  })
  // Use the plugin's validated resource example as the tab identity.
  const snapshot = {
    schema_version: 2,
    project_id: "prj_hu878TDjnIllZW4pCcHJ",
    task_id: "tsk_g00VXIVZ7600ZoPUE4Is",
    snapshot_id: "99256fdd-6131-5bd0-a6ad-9a88a06fd768",
    manifest_sha256: "e56e0807ab38bfc9078df744f4ef9175cbacf244b7d0c97e4603d065cf3d1dc2",
  } as const
  const locator = {
    source: "task_artifact_resource",
    ref: {
      snapshot, tree: "resources", path: "hello.txt", media_type: "text/plain", bytes: 26,
      sha256: "91d5d1acf4e0de3211d4a9ac6f5f5753ec6cbe6fad377999e8cbe027de86e67e",
    },
  } satisfies ArtifactReadLocator
  const input = { taskID: snapshot.task_id, directory: "D:/cx", title: locator.ref.path, locator }
  let id = ""
  try {
    id = openTaskArtifactInRightDock({ ...input, focus: true })
    const reused = openTaskArtifactInRightDock({ ...input, focus: true })
    openTaskArtifactInRightDock(input)
    expect(reused).toBe(id)
    expect(opens).toEqual([[id, { focus: true }], [id, { focus: true }], [id, undefined]])
  } finally {
    release()
    if (id) removeRightDockArtifactTab(id)
  }
})

test("decoded frames admit input for the displayed document occurrence across same-tab replacements", () => {
  const first = { tabId: "tab-1", url: "https://cx.example" }
  const replacement = { ...first }
  const decoded = { tabId: first.tabId, sequence: 1 }
  const next = { ...decoded, sequence: 2 }
  const admitted = [
    displayedFrameDocument(first, undefined, decoded, decoded),
    displayedFrameDocument(first, first, next, decoded),
    displayedFrameDocument(replacement, first, next, decoded),
    displayedFrameDocument(replacement, undefined, next, decoded),
    displayedFrameDocument(replacement, replacement, next, next),
  ].filter(Boolean)
  expect(admitted).toHaveLength(3)
  expect(admitted[0]).toBe(first)
  expect(admitted[1]).toBe(first)
  expect(admitted[2]).toBe(replacement)
})
