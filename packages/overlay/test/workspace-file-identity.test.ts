import { afterEach, expect, test } from "bun:test"
import { setBoardStore } from "../src/store/board"
import { editorTargetPath, openPathInSelectedEditor, openProjectFile, openProjectPathInEditor } from "../src/services/workspace"
import { closeFileEditor, selectedFileTarget } from "../src/services/file-workbench"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { HOST_CAPABILITIES, type HostTransport, type NativeCommand } from "../src/services/host-transport"

afterEach(async () => {
  await closeFileEditor()
  setBoardStore({ selectedSource: null, board: null })
  __setHostTransportForTest(undefined)
})

test.each(["C:/repo/ source.md\u00a0", "/repo/ source.md "])("the native editor receives the literal target %j and cited location", async (path) => {
  const commands: NativeCommand[] = []
  __setHostTransportForTest({
    native: async (command: NativeCommand) => {
      commands.push(command)
      return true
    },
  } as unknown as HostTransport)
  await openProjectPathInEditor("vscode", path, { line: 2, column: 3 })
  expect(commands).toEqual([{ kind: "workspace.openProjectEditor", editor: "vscode", path, line: 2, column: 3 }])
})

test.each([
  ["C:\\repo", " Source note.md", "C:/repo/ Source note.md"],
  ["/repo", "file\\name.md ", "/repo/file\\name.md "],
])("located file references retain exact filenames from %s", async (directory, path, absolute) => {
  setBoardStore({ selectedSource: { kind: "session", id: "session-files", directory, sessionKind: "assistant" } })
  expect(editorTargetPath(path)).toBe(absolute)
  await openProjectFile(path, { line: 2 })
  expect(selectedFileTarget()).toEqual({ directory, path, range: { startLine: 2, endLine: 2 } })
})

test("an absolute located source retains its exact suffix and read-only target", async () => {
  const path = "/outside/ source.md "
  setBoardStore({ selectedSource: { kind: "session", id: "session-files", directory: "/repo", sessionKind: "assistant" } })
  expect(editorTargetPath(path)).toBe(path)
  await openProjectFile(path, { line: 3 })
  expect(selectedFileTarget()).toEqual({
    directory: "/repo", path, sourceAbsolutePath: path, range: { startLine: 3, endLine: 3 },
  })
})

test.each(["~", "~/Desktop/report.pdf", "~\\Documents\\plan.md"])(
  "home-relative target %j stays unprefixed for native host home expansion",
  (path) => {
    setBoardStore({ selectedSource: { kind: "session", id: "session-files", directory: "/repo", sessionKind: "assistant" } })
    expect(editorTargetPath(path)).toBe(path)
  },
)

test("desktop host opens project documents and code paths in Right Dock by default instead of jumping out", async () => {
  const nativeCalls: NativeCommand[] = []
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    request() {
      throw new Error("request not used")
    },
    openStream() {
      throw new Error("openStream not used")
    },
    async native(command: NativeCommand) {
      nativeCalls.push(command)
      return true
    },
  } as unknown as HostTransport)
  setBoardStore({ selectedSource: { kind: "session", id: "session-files", directory: "/repo", sessionKind: "assistant" } })

  await openProjectFile("report/index.html")
  expect(selectedFileTarget()).toEqual({ directory: "/repo", path: "report/index.html" })

  await openPathInSelectedEditor("src/main.ts", { line: 42 })
  expect(selectedFileTarget()).toEqual({ directory: "/repo", path: "src/main.ts", range: { startLine: 42, endLine: 42 } })
  expect(nativeCalls).toEqual([])
})
