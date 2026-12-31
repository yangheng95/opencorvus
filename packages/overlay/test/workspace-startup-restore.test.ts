import { nativeReceipt } from "./fixtures/host"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { ApiError, captureApiAuthority, configure } from "../src/services/api"
import {
  HOST_CAPABILITIES,
  type HostTransport,
  type TransportRequest,
  type TransportResponse,
} from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { restoreInitialWorkspace, restoreInitialWorkspaceLocation } from "../src/services/init"
import { resolveTaskLocationDirectory } from "../src/services/init.restore"
import { createRightDockController } from "../src/services/right-dock-controller"
import type { PersistedOverlaySettings } from "../src/services/persisted-overlay-settings"
import { deleteTask } from "../src/services/task"
import {
  activeDirectory,
  applyDirectory,
  beginWorkspaceSelection,
  leaveUnavailableProject,
  setDirectory,
} from "../src/services/workspace"
import {
  composerWorkspaceLocation,
  workspaceLocationFromSearch,
  workspaceLocationHref,
  WorkspaceLocationError,
} from "../src/services/workspace-location"
import { appStore, setAppStore } from "../src/store/app"
import { boardStore, setBoardStore } from "../src/store/board"
import { primaryWorkspaceSurface, setPrimaryWorkspaceSurface } from "../src/store/board.selection"
import {
  applySettings,
  bootstrapOverlaySettings,
  confirmedPersistedSettingsSnapshot,
  DEFAULT_SETTINGS,
  loadSettings,
  setSavedDirectory,
  setSettingsStore,
  settingsStore,
} from "../src/store/settings"
import { setLocale } from "../src/utils/i18n"
import { installRealOverlayI18n } from "./fixtures/i18n"

installRealOverlayI18n()

const SERVER = "http://startup-restore.invalid"
const PROJECT_A = "C:\\Users\\hengu\\AppData\\Local\\OpenCorvus\\data\\projects\\project-a"
const PROJECT_B = "C:\\Users\\hengu\\AppData\\Local\\OpenCorvus\\data\\projects\\project-b"
const STALE_TASK_ID = "tsk_g00VXMejke00KwIb9xRv"

const ok = (body: unknown): TransportResponse<unknown> => ({ status: 200, ok: true, headers: {}, body })

let persisted: PersistedOverlaySettings
let requests: TransportRequest[]
let savedPayloads: PersistedOverlaySettings[]
let reply: (request: TransportRequest) => Promise<TransportResponse<unknown>>
const originalFrame = globalThis.requestAnimationFrame

function installTransport() {
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      requests.push(request)
      return (await reply(request)) as TransportResponse<T>
    },
    openStream() {
      throw new Error("Unexpected stream in startup restore test")
    },
    native: nativeReceipt(async command => {
      if (command.kind === "settings.load") return structuredClone(persisted)
      if (command.kind === "settings.save") {
        persisted = structuredClone(command.payload)
        savedPayloads.push(structuredClone(command.payload))
        return structuredClone(persisted)
      }
      throw new Error(`Unexpected native command ${command.kind}`)
    }),
  } satisfies HostTransport)
}

async function seedPersisted(overrides: Partial<typeof DEFAULT_SETTINGS>) {
  applySettings({
    ...DEFAULT_SETTINGS,
    serverUrl: SERVER,
    autoServer: false,
    locale: "en-US",
    ...overrides,
  })
  setSavedDirectory(overrides.savedDirectory ?? overrides.directory ?? "")
  persisted = bootstrapOverlaySettings(settingsStore)
  await loadSettings()
  if (overrides.directory) {
    setSettingsStore("directory", overrides.directory)
    configure({ serverUrl: SERVER, directory: overrides.directory, username: "opencorvus", password: "" })
  } else {
    configure({ serverUrl: SERVER, directory: "", username: "opencorvus", password: "" })
  }
}

beforeEach(async () => {
  globalThis.requestAnimationFrame = (callback) => {
    queueMicrotask(() => callback(performance.now()))
    return 0
  }
  requests = []
  savedPayloads = []
  reply = async () => ok({ tasks: [] })
  installTransport()
  await setLocale("en-US")
  setBoardStore({
    selectedSource: null,
    board: null,
    tasks: [],
    pendingTasks: [],
    taskSwitching: false,
    taskSelectionError: null,
  })
  setAppStore({
    connected: true,
    workspaceLocationError: null,
    config: { marker: "ready" },
    providerCatalog: { all: [], connected: [], default: {}, issues: [], accountUsage: {} },
    providerLoadIssues: [],
  })
  setSettingsStore({ workspaceEpoch: 0, directoryEpoch: 0 })
})

afterEach(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve))
  setPrimaryWorkspaceSurface("conversation")
  globalThis.requestAnimationFrame = originalFrame
  __setHostTransportForTest(undefined)
  setBoardStore({
    selectedSource: null,
    board: null,
    tasks: [],
    pendingTasks: [],
    taskSwitching: false,
    taskSelectionError: null,
  })
  setAppStore({
    connected: false,
    workspaceLocationError: null,
    config: null,
    providerCatalog: null,
    providerLoadIssues: [],
  })
  applySettings(DEFAULT_SETTINGS)
  setSavedDirectory("")
  setSettingsStore({ workspaceEpoch: 0, directoryEpoch: 0 })
  configure({ serverUrl: DEFAULT_SETTINGS.serverUrl, directory: "", username: "opencorvus", password: "" })
  await setLocale("en-US")
})

test("cold-start restore retires an absent persisted workspaceTaskID and keeps current project home", async () => {
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_A,
  })
  const authority = captureApiAuthority()

  const restored = await restoreInitialWorkspace(authority)

  expect(restored).toBe(false)
  expect(requests.map((item) => [item.method, item.path, item.query])).toEqual([
    ["GET", "global/tasks", { taskID: STALE_TASK_ID, limit: "1" }],
  ])
  expect({
    activeDir: settingsStore.directory,
    savedDir: settingsStore.savedDirectory,
    taskID: settingsStore.workspaceTaskID,
    workspaceDir: settingsStore.workspaceDirectory,
    locationError: appStore.workspaceLocationError,
    selectedSource: boardStore.selectedSource,
    persistedDir: persisted.directory,
    persistedTaskID: persisted.workspaceTaskID,
    persistedWorkspaceDir: persisted.workspaceDirectory,
    confirmedTaskID: confirmedPersistedSettingsSnapshot().workspaceTaskID,
    saveCount: savedPayloads.length,
  }).toEqual({
    activeDir: PROJECT_A,
    savedDir: PROJECT_A,
    taskID: "",
    workspaceDir: "",
    locationError: null,
    selectedSource: null,
    persistedDir: PROJECT_A,
    persistedTaskID: undefined,
    persistedWorkspaceDir: undefined,
    confirmedTaskID: undefined,
    saveCount: 1,
  })
})

test("project home and the global launcher keep distinct refresh inputs", () => {
  const directory = "D:/资料/周五 & 周六/#1"
  const intent = { productPillar: "work", conversationTarget: "mission" } as const
  const base = "http://localhost/ui/?taskID=tsk_previous&lang=zh#section"
  const project = new URL(workspaceLocationHref(composerWorkspaceLocation(directory, intent), base))
  expect(Object.fromEntries(project.searchParams)).toEqual({ lang: "zh", surface: "project", directory })
  expect(project.hash).toBe("#section")
  expect(workspaceLocationFromSearch(project.search)).toEqual({ kind: "project", directory })
  const global = new URL(workspaceLocationHref(composerWorkspaceLocation("", intent), project.href))
  expect(workspaceLocationFromSearch(global.search)).toEqual({ kind: "launcher", ...intent })
})

test.each(["", "&directory=/dir&taskID=tsk_a", "&directory=/dir&layout=list", "&directory=/dir&launcher=chat"])(
  "project home reports a location error for missing or conflicting scope %s",
  suffix => {
    expect(() => workspaceLocationFromSearch("?surface=project" + suffix)).toThrow(WorkspaceLocationError)
  },
)

test("explicit task location resolves the exact owner across projects with an empty activity page", async () => {
  await seedPersisted({ directory: PROJECT_A })
  reply = async () => ok({ tasks: [{ task: { id: STALE_TASK_ID, directory: PROJECT_B } }] })
  const directory = await resolveTaskLocationDirectory(STALE_TASK_ID, captureApiAuthority(), boardStore.selectEpoch)
  expect(directory).toBe(PROJECT_B)
  expect(requests.at(-1)).toMatchObject({ path: "global/tasks", query: { taskID: STALE_TASK_ID, limit: "1" } })
})

test("explicit task URL location reports WorkspaceLocationError when target task is absent", async () => {
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_A,
  })
  const authority = captureApiAuthority()

  const error = await restoreInitialWorkspaceLocation({
    location: { kind: "task", taskID: STALE_TASK_ID },
    authority,
  }).catch((cause) => cause)

  expect(error).toBeInstanceOf(WorkspaceLocationError)
  expect((error as Error).message).toBe(`Task ${STALE_TASK_ID} is unavailable in the global task index`)
  expect({
    persistedTaskID: persisted.workspaceTaskID,
    persistedWorkspaceDir: persisted.workspaceDirectory,
  }).toEqual({
    persistedTaskID: STALE_TASK_ID,
    persistedWorkspaceDir: PROJECT_A,
  })
})

test("cold-start restore surfaces real server read errors while retaining the saved task pointer", async () => {
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_B,
  })
  reply = async () => ({
    status: 500,
    ok: false,
    headers: {},
    body: { message: "global task index temporarily unavailable" },
  })
  const authority = captureApiAuthority()

  const error = await restoreInitialWorkspace(authority).catch((cause) => cause)

  expect(error).toBeInstanceOf(ApiError)
  expect((error as ApiError).status).toBe(500)
  expect({
    activeDir: settingsStore.directory,
    taskID: settingsStore.workspaceTaskID,
    workspaceDir: settingsStore.workspaceDirectory,
    persistedTaskID: persisted.workspaceTaskID,
    persistedWorkspaceDir: persisted.workspaceDirectory,
  }).toEqual({
    activeDir: PROJECT_A,
    taskID: STALE_TASK_ID,
    workspaceDir: PROJECT_B,
    persistedTaskID: STALE_TASK_ID,
    persistedWorkspaceDir: PROJECT_B,
  })
})

test.each(["mission-board", "space"] as const)("explicit project home takes ownership from %s", async (surface) => {
  await seedPersisted({ directory: PROJECT_A, savedDirectory: PROJECT_A })
  setPrimaryWorkspaceSurface(surface)
  const applied = await applyDirectory(PROJECT_A, {
    openProjectHome: true,
    save: true,
    selectionEpoch: beginWorkspaceSelection(),
    authority: captureApiAuthority(),
  })
  expect({ applied, surface: primaryWorkspaceSurface(), directory: activeDirectory() }).toEqual({
    applied: true, surface: "conversation", directory: PROJECT_A,
  })
})

test("reselecting the current directory keeps subsequent changes to existing tools writable", async () => {
  await seedPersisted({ directory: PROJECT_A, savedDirectory: PROJECT_A })
  const writes: unknown[] = []
  const dock = createRightDockController({
    canRestore: () => true,
    openTab: item => item.kind,
    openFile: async () => true,
    registerFile: item => item.path,
    restoreLayout() {},
  }, async () => null, async (_, directory, state) => { writes.push([directory, state]) })
  const project = { serverUrl: SERVER, directory: PROJECT_A, authority: captureApiAuthority() }
  await dock.select(project)
  await setDirectory(PROJECT_A, { openProjectHome: true })
  const layout = {
    open: true, expanded: false, activeTabIndex: 0, updatedAt: 2,
    tabs: [{ kind: "panel" as const, panel: "explorer" as const }, { kind: "panel" as const, panel: "problems" as const }],
  }
  dock.schedule(project, layout)
  await dock.select()
  expect(writes).toEqual([[PROJECT_A, layout]])
})

test("same-project applyDirectory clears persisted workspaceTaskID for project home and session views", async () => {
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_A,
  })

  // Case 1: Navigating to Project Home within the same directory.
  const homeEpoch = beginWorkspaceSelection()
  const homeApplied = await applyDirectory(PROJECT_A, {
    save: true,
    selectionEpoch: homeEpoch,
    authority: captureApiAuthority(),
  })
  expect(homeApplied).toBe(true)
  expect({
    activeDir: settingsStore.directory,
    taskID: settingsStore.workspaceTaskID,
    workspaceDir: settingsStore.workspaceDirectory,
    persistedTaskID: persisted.workspaceTaskID,
    persistedWorkspaceDir: persisted.workspaceDirectory,
  }).toEqual({
    activeDir: PROJECT_A,
    taskID: "",
    workspaceDir: "",
    persistedTaskID: undefined,
    persistedWorkspaceDir: undefined,
  })

  // Case 2: Opening a Chat/Mission Session within the same directory (preserveSelection: true).
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_A,
  })
  const sessionSource = {
    kind: "session" as const,
    id: "ses_same_project",
    directory: PROJECT_A,
    sessionKind: "conversation" as const,
    experience: "chat" as const,
  }
  setBoardStore("selectedSource", sessionSource)
  const sessionEpoch = beginWorkspaceSelection()
  const sessionApplied = await applyDirectory(PROJECT_A, {
    save: true,
    preserveSelection: true,
    selectionEpoch: sessionEpoch,
    authority: captureApiAuthority(),
  })
  expect(sessionApplied).toBe(true)
  expect({
    selectedSource: boardStore.selectedSource,
    taskID: settingsStore.workspaceTaskID,
    workspaceDir: settingsStore.workspaceDirectory,
    persistedTaskID: persisted.workspaceTaskID,
    persistedWorkspaceDir: persisted.workspaceDirectory,
  }).toEqual({
    selectedSource: sessionSource,
    taskID: "",
    workspaceDir: "",
    persistedTaskID: undefined,
    persistedWorkspaceDir: undefined,
  })
})

test("deleting a non-active task clears its matching persisted workspaceTaskID", async () => {
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_A,
  })
  reply = async (request) => {
    if (request.method === "DELETE" && request.path.startsWith(`task/${STALE_TASK_ID}`)) {
      return ok({
        taskID: STALE_TASK_ID, committed: true, outcome: "deleted",
        disposition: "tombstoned", auditGraphRetained: true, browserPreviewEvidenceRetained: false,
      })
    }
    return ok({})
  }

  const deleted = await deleteTask(
    { taskID: STALE_TASK_ID, directory: PROJECT_A, authority: captureApiAuthority() },
    { surface: "overlay.work_ledger", reason: "Operator deleted task" },
  )

  expect(deleted).toBe(true)
  expect({
    taskID: settingsStore.workspaceTaskID,
    workspaceDir: settingsStore.workspaceDirectory,
    persistedTaskID: persisted.workspaceTaskID,
    persistedWorkspaceDir: persisted.workspaceDirectory,
  }).toEqual({
    taskID: "",
    workspaceDir: "",
    persistedTaskID: undefined,
    persistedWorkspaceDir: undefined,
  })
})

test("leaveUnavailableProject clears inactive workspaceDirectory and active directory across Windows path casing", async () => {
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_B,
  })
  reply = async () => ok({})

  // Deleting inactive PROJECT_B with lowercase forward-slash Windows variant preserves active PROJECT_A.
  await leaveUnavailableProject("c:/users/hengu/appdata/local/opencorvus/data/projects/project-b/")
  expect({
    activeDir: activeDirectory(),
    savedDir: settingsStore.savedDirectory,
    taskID: settingsStore.workspaceTaskID,
    workspaceDir: settingsStore.workspaceDirectory,
    persistedDir: persisted.directory,
    persistedTaskID: persisted.workspaceTaskID,
    persistedWorkspaceDir: persisted.workspaceDirectory,
  }).toEqual({
    activeDir: PROJECT_A,
    savedDir: PROJECT_A,
    taskID: "",
    workspaceDir: "",
    persistedDir: PROJECT_A,
    persistedTaskID: undefined,
    persistedWorkspaceDir: undefined,
  })

  // Deleting active PROJECT_A with lowercase forward-slash Windows variant enters directory-free workspace.
  await leaveUnavailableProject("c:/users/hengu/appdata/local/opencorvus/data/projects/project-a")
  expect({
    activeDir: activeDirectory(),
    savedDir: settingsStore.savedDirectory,
    persistedDir: persisted.directory,
    persistedTaskID: persisted.workspaceTaskID,
  }).toEqual({
    activeDir: "",
    savedDir: "",
    persistedDir: undefined,
    persistedTaskID: undefined,
  })
})

test("concurrent user selection supersedes stale task retirement without overwriting newer settings", async () => {
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_A,
  })
  const lookup = Promise.withResolvers<TransportResponse<unknown>>()
  reply = async () => lookup.promise
  const authority = captureApiAuthority()

  const pending = restoreInitialWorkspace(authority)
  await new Promise<void>((resolve) => setImmediate(resolve))

  // A newer user selection supersedes the startup epoch and updates saved preference.
  beginWorkspaceSelection()
  setSettingsStore({ workspaceTaskID: "tsk_newer_user_choice", workspaceDirectory: PROJECT_B })
  lookup.resolve(ok({ tasks: [] }))

  expect(await pending).toBe(false)
  expect({
    taskID: settingsStore.workspaceTaskID,
    workspaceDir: settingsStore.workspaceDirectory,
    saveCount: savedPayloads.length,
  }).toEqual({
    taskID: "tsk_newer_user_choice",
    workspaceDir: PROJECT_B,
    saveCount: 0,
  })
})

test("malformed global/tasks payload during cold-start restore rejects visibly and preserves saved preference", async () => {
  await seedPersisted({
    directory: PROJECT_A,
    savedDirectory: PROJECT_A,
    workspaceTaskID: STALE_TASK_ID,
    workspaceDirectory: PROJECT_A,
  })
  reply = async () => ok({ tasks: "not-an-array" })
  const authority = captureApiAuthority()

  const error = await restoreInitialWorkspace(authority).catch((cause) => cause)

  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe("Invalid global/tasks response: tasks must be an array")
  expect({
    taskID: settingsStore.workspaceTaskID,
    persistedTaskID: persisted.workspaceTaskID,
    saveCount: savedPayloads.length,
  }).toEqual({
    taskID: STALE_TASK_ID,
    persistedTaskID: STALE_TASK_ID,
    saveCount: 0,
  })
})

test.each([
  ["missing row identity", [{}], "expected one matching task"],
  ["missing task ID", [{ task: { directory: PROJECT_B } }], "expected one matching task"],
  ["foreign ID", [{ task: { id: "foreign", directory: PROJECT_B } }], "expected one matching task"],
  ["duplicate ID", Array(2).fill({ task: { id: STALE_TASK_ID, directory: PROJECT_B } }), "expected one matching task"],
  ["missing directory", [{ task: { id: STALE_TASK_ID, directory: " " } }], "task directory is required"],
] as const)("exact lookup rejects %s and retains the confirmed task", async (_, tasks, reason) => {
  const tuple = { workspaceTaskID: STALE_TASK_ID, workspaceDirectory: PROJECT_B }
  await seedPersisted({ directory: PROJECT_A, ...tuple })
  reply = async () => ok({ tasks })
  await expect(restoreInitialWorkspace(captureApiAuthority())).rejects.toThrow(new TypeError("Invalid global/tasks response: " + reason))
  for (const state of [settingsStore, persisted, confirmedPersistedSettingsSnapshot()]) expect(state).toMatchObject(tuple)
})

test("cross-project conversation hydration failure preserves the saved task through reload", async () => {
  const tuple = { workspaceTaskID: STALE_TASK_ID, workspaceDirectory: PROJECT_B }
  await seedPersisted({ directory: PROJECT_A, ...tuple })
  reply = async request => {
    if (request.path === "global/tasks") return ok({ tasks: [{ task: { id: STALE_TASK_ID, directory: PROJECT_B } }] })
    if (request.path.startsWith("task/")) throw new Error("conversation unavailable")
    return ok({})
  }
  await expect(restoreInitialWorkspace(captureApiAuthority())).rejects.toThrow("conversation unavailable")
  expect(boardStore.taskSelectionError).toMatchObject({ taskID: STALE_TASK_ID, directory: PROJECT_B })
  for (const state of [settingsStore, persisted, confirmedPersistedSettingsSnapshot()]) expect(state).toMatchObject(tuple)
  await loadSettings()
  expect(settingsStore).toMatchObject(tuple)
})
