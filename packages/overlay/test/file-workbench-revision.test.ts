import { afterEach, expect, test } from "bun:test"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  closeFileEditor,
  createFileItem,
  currentFileDocumentEntry,
  fileEditorDiskChangeRevision,
  fileEditorRevealRevision,
  fileWorkbenchRevision,
  observeFileWorkbenchCheckout,
  openFileEditor,
  openFileReference,
  openSourceFileEditor,
  requestOpenFileDiskCheck,
  registerFileEditorBeforeNavigate,
  returnToFileDocument,
  selectedFileTarget,
} from "../src/services/file-workbench"

const historyID = expect.any(String)

afterEach(async () => {
  await closeFileEditor()
  __setHostTransportForTest(undefined)
})

test("a checkout notification refreshes the current file at the canonical project directory", async () => {
  const directory = "C:/Review/Branch"
  await openFileEditor("checklist.txt", { directory })
  const before = fileEditorDiskChangeRevision()
  observeFileWorkbenchCheckout("c:\\REVIEW\\BRANCH")
  expect({ target: selectedFileTarget(), revision: fileEditorDiskChangeRevision() }).toEqual({
    target: { historyID, directory, path: "checklist.txt" },
    revision: before + 1,
  })
})

test.each([
  ["reconnect", undefined, "notes.txt"],
  ["matching path", { directory: "c:\\review\\project", path: "NOTES.txt" }, "notes.txt"],
  ["matching resource", { directory: "C:/Review/Project", path: "alias/notes.txt", resourceID: "shared-notes" }, "notes.txt"],
  ["ancestor directory", { directory: "c:\\review\\project", path: "NOTES" }, "notes/nested/checklist.txt"],
] as const)("%s rechecks the exact file belonging to the current editor owner", async (_trigger, notification, path) => {
  const directory = "C:/Review/Project"
  await openFileEditor(path, { directory })
  const owner = selectedFileTarget()
  const checks: ReturnType<typeof selectedFileTarget>[] = []
  const release = registerFileEditorBeforeNavigate({
    confirmLeave: async () => null,
    getRevision: () => 4,
    isBusy: () => false,
    isDirty: () => true,
    resourceID: () => "shared-notes",
    requestDiskCheck() {
      checks.push(selectedFileTarget())
    },
  })
  try {
    requestOpenFileDiskCheck(notification)
    expect(checks).toEqual([{ directory, path, historyID }])
    expect(checks[0]).toBe(owner)
  } finally {
    release()
  }
})

test("preview changes deliver the reader's original paths for a file and its parent directory", async () => {
  const directory = "C:/Review/Project"
  await openFileEditor("notes.md", { directory })
  const checks: (readonly string[] | undefined)[] = []
  const release = registerFileEditorBeforeNavigate({
    confirmLeave: async () => null,
    getRevision: () => 1,
    isBusy: () => false,
    isDirty: () => true,
    previewPaths: () => ["Shots/A.png", "Shots/nested/B.png", "Shots-2/A.png"],
    requestDiskCheck: (paths) => { checks.push(paths) },
  })
  try {
    requestOpenFileDiskCheck({ directory, path: "shots/a.PNG" })
    requestOpenFileDiskCheck({ directory, path: "SHOTS" })
    requestOpenFileDiskCheck()
    expect(checks).toEqual([["Shots/A.png"], ["Shots/A.png", "Shots/nested/B.png"], undefined])
  } finally {
    release()
  }
})

test.each([
  ["C:/project", "c:\\PROJECT\\资料\\note.md", "资料/note.md"],
  ["\\\\host\\share\\project", "//HOST/SHARE/project/note.md", "note.md"],
  ["/repo", "/repo/资料/file\\name.md ", "资料/file\\name.md "],
  ["/", "/note.md", "note.md"],
])("absolute citations use the existing project resource in %s", async (directory, absolute, relative) => {
  await openFileEditor(relative, { directory })
  const release = registerFileEditorBeforeNavigate({
    confirmLeave: async () => null,
    getRevision: () => 7,
    isBusy: () => false,
    isDirty: () => true,
  })
  try {
    const before = fileEditorRevealRevision()
    const range = { startLine: 2, endLine: 3 }
    expect(await openFileReference(absolute, { directory }, range)).toBe(true)
    expect({ target: selectedFileTarget(), revision: fileEditorRevealRevision() }).toEqual({
      target: { historyID, directory, path: relative, range }, revision: before + 1,
    })
    expect(await openFileReference(relative, { directory }, range)).toBe(true)
    expect(selectedFileTarget()).toEqual({ historyID, directory, path: relative, range })
  } finally {
    release()
  }
})

test("external citations and explicitly opened attachments retain exact source identities", async () => {
  const scope = { directory: "/repo" }
  await openFileReference("/repo-other/note.md", scope)
  expect(selectedFileTarget()).toEqual({ historyID, ...scope, path: "/repo-other/note.md", sourceAbsolutePath: "/repo-other/note.md" })
  await openSourceFileEditor("/repo/.opencorvus/blob.txt", scope, undefined, "研究附件.txt")
  expect(selectedFileTarget()).toEqual({
    historyID,
    ...scope, path: "/repo/.opencorvus/blob.txt", sourceAbsolutePath: "/repo/.opencorvus/blob.txt", displayName: "研究附件.txt",
  })
})

test("revealing another Markdown heading preserves its current file and draft owner", async () => {
  const scope = { directory: "/repo" }
  expect(await openFileEditor("notes.md", scope)).toBe(true)
  const release = registerFileEditorBeforeNavigate({
    confirmLeave: async () => null,
    getRevision: () => 7,
    isBusy: () => false,
    isDirty: () => true,
  })
  try {
    const revision = fileEditorRevealRevision()
    expect(await openFileReference("/repo/notes.md", scope, { markdownSection: "results" })).toBe(true)
    expect({ target: selectedFileTarget(), revision: fileEditorRevealRevision() }).toEqual({
      target: { historyID, ...scope, path: "notes.md", markdownSection: "results" },
      revision: revision + 1,
    })
    expect(await openFileReference("./notes.md", scope, { markdownSection: "results-1" })).toBe(true)
    expect({ target: selectedFileTarget(), revision: fileEditorRevealRevision() }).toEqual({
      target: { historyID, ...scope, path: "notes.md", markdownSection: "results-1" },
      revision: revision + 2,
    })
  } finally {
    release()
  }
})

test("following document links preserves each previous document's reading position", async () => {
  const scope = { directory: "/repo" }
  const guidePosition = { scrollTop: 1200, linkOffset: 302, linkIndex: 1, linkPath: "./rollout.md", linkLabel: "Rollout" }
  const rolloutPosition = { scrollTop: 85, linkOffset: 150, linkIndex: 2, linkPath: "./appendix.md", linkLabel: "Appendix" }
  await openFileEditor("manual/guide.md", scope)
  await openFileReference("manual/rollout.md", scope, { markdownSection: "checkpoint-two" }, {
    target: selectedFileTarget()!, position: guidePosition,
  })
  const reveal = fileEditorRevealRevision()
  await openFileReference("manual/appendix.md", scope, undefined, {
    target: selectedFileTarget()!, position: rolloutPosition,
  })
  expect(selectedFileTarget()).toMatchObject({ ...scope, path: "manual/appendix.md", previousDocument: {
    ...scope, path: "manual/rollout.md", documentPosition: rolloutPosition, previousDocument: {
      ...scope, path: "manual/guide.md", documentPosition: guidePosition,
    },
  } })
  expect(await returnToFileDocument()).toBe(true)
  expect(selectedFileTarget()).toMatchObject({ path: "manual/rollout.md", documentPosition: rolloutPosition })
  expect(await returnToFileDocument()).toBe(true)
  expect(selectedFileTarget()).toMatchObject({ path: "manual/guide.md", documentPosition: guidePosition })
  expect(fileEditorRevealRevision()).toBe(reveal + 3)
})

test("an open project page follows its own return entry through nested file links", async () => {
  const scope = { directory: "C:/Dispatch" }
  await openFileEditor("index.html", scope)
  const page = selectedFileTarget()!
  expect(currentFileDocumentEntry(page)).toBe(page)
  await openFileReference("notes.md", scope, undefined, { target: page })
  const notes = selectedFileTarget()!
  const origin = notes.previousDocument!
  expect(currentFileDocumentEntry(page)).toBe(origin)
  const position = { scrollTop: 18, linkOffset: 4, linkIndex: 0, linkPath: "grid.json", linkLabel: "Grid" }
  await openFileReference("grid.json", scope, undefined, { target: notes, position })
  expect(currentFileDocumentEntry(origin)).toBe(origin)
  await returnToFileDocument()
  expect(selectedFileTarget()?.documentPosition).toEqual(position)
  await returnToFileDocument()
  expect(selectedFileTarget()).toBe(origin)
  expect(currentFileDocumentEntry(origin)).toBe(origin)
})

test("revisiting a page in a document cycle tracks the most recent visit on return", async () => {
  const scope = { directory: "/project" }
  await openFileEditor("index.html", scope)
  await openFileReference("notes.md", scope, undefined, { target: selectedFileTarget()! })
  await openFileReference("index.html", scope, undefined, { target: selectedFileTarget()! })
  const revisit = selectedFileTarget()!
  await openFileReference("source.py", scope, undefined, { target: revisit })
  const back = selectedFileTarget()!.previousDocument!
  expect(currentFileDocumentEntry(revisit)).toBe(back)
  await returnToFileDocument()
  expect(selectedFileTarget()).toBe(back)
  expect(selectedFileTarget()?.previousDocument?.path).toBe("notes.md")
})

test("revealing a heading in the current file keeps the previous document's exact identity", async () => {
  const scope = { directory: "/repo" }
  const position = { scrollTop: 491, linkOffset: 130, linkIndex: 0, linkPath: "./rollout.md", linkLabel: "Rollout" }
  await openSourceFileEditor("/outside/guide.md", scope, undefined, "Guide source")
  await openFileReference("manual/rollout.md", scope, undefined, { target: selectedFileTarget()!, position })
  await openFileReference("manual/rollout.md", scope, { markdownSection: "last-checkpoint" }, {
    target: selectedFileTarget()!, position: { ...position, linkPath: "./rollout.md#last-checkpoint" },
  })
  expect(selectedFileTarget()).toMatchObject({ path: "manual/rollout.md", markdownSection: "last-checkpoint" })
  expect(await returnToFileDocument()).toBe(true)
  expect(selectedFileTarget()).toMatchObject({ ...scope, path: "/outside/guide.md", sourceAbsolutePath: "/outside/guide.md",
    displayName: "Guide source", documentPosition: position,
  })
  await openFileEditor("guide.md", { directory: "/other-project" })
  expect(selectedFileTarget()).toEqual({ historyID, directory: "/other-project", path: "guide.md" })
})

test.each([
  ["/repo", "./notes.md"],
  ["/repo", "folder/../notes.md"],
  ["/repo", "../repo/notes.md"],
  ["/repo", "../../repo/notes.md"],
  ["/repo", "/repo/folder/../notes.md"],
  ["/repo", "/repo-other/../repo/notes.md"],
  ["C:/repo", ".\\notes.md"],
  ["C:/repo", "..\\repo\\notes.md"],
  ["C:/Repo", "../repo/notes.md"],
  ["//Host/Share/Repo", "../repo/notes.md"],
  ["C:/repo", "c:/REPO/folder/../notes.md"],
  ["//host/share/repo", "../../repo/notes.md"],
])("same-file lexical references preserve the current draft owner in %s / %s", async (directory, reference) => {
  const scope = { directory }
  await openFileEditor("notes.md", scope)
  const release = registerFileEditorBeforeNavigate({
    confirmLeave: async () => null,
    getRevision: () => 7,
    isBusy: () => false,
    isDirty: () => true,
  })
  try {
    const reveal = fileEditorRevealRevision()
    const range = { startLine: 2, endLine: 2, startColumn: 9 }
    expect(await openFileReference(reference, scope, range)).toBe(true)
    expect({ target: selectedFileTarget(), reveal: fileEditorRevealRevision() }).toEqual({
      target: { historyID, ...scope, path: "notes.md", range }, reveal: reveal + 1,
    })
  } finally {
    release()
  }
})

test.each([
  ["/repo", "/repo/../outside.md"],
  ["C:/repo", "C:/repo/../outside.md"],
  ["//host/share/repo", "//host/share/repo/../outside.md"],
])("absolute references outside the reduced project keep their exact source target in %s", async (directory, path) => {
  expect(await openFileReference(path, { directory })).toBe(true)
  expect(selectedFileTarget()).toEqual({ historyID, directory, path, sourceAbsolutePath: path })
})

test.each([
  ["C:/project", " Source note.md", " Source note.md"],
  ["C:\\project", "dir\\ Source note.md", "dir/ Source note.md"],
  ["/repo", "file\\name.ts", "file\\name.ts"],
  ["/repo", "note.md ", "note.md "],
])("editor target retains filename identity for %s / %s", async (directory, path, expected) => {
  expect(await openFileEditor(path, { directory }, { startLine: 1, endLine: 2 })).toBe(true)
  expect(selectedFileTarget()).toEqual({ historyID, directory, path: expected, range: { startLine: 1, endLine: 2 } })
})

test("read-only source target preserves a POSIX filename suffix", async () => {
  expect(await openSourceFileEditor("/outside/file\\name.md ", { directory: "/repo" })).toBe(true)
  expect(selectedFileTarget()).toEqual({
    historyID,
    directory: "/repo", path: "/outside/file\\name.md ", sourceAbsolutePath: "/outside/file\\name.md ",
  })
})

test("every accepted range-free open emits a reveal revision with its exact resource target", async () => {
  const beforeOpen = fileEditorRevealRevision()
  expect(await openFileEditor("acceptance-note.md", { directory: "/repo" })).toBe(true)
  const target = selectedFileTarget()
  expect({ target, revision: fileEditorRevealRevision() }).toEqual({
    target: { historyID, directory: "/repo", path: "acceptance-note.md" },
    revision: beforeOpen + 1,
  })
  expect(await openFileEditor("acceptance-note.md", { directory: "/repo" })).toBe(true)
  expect({ target: selectedFileTarget(), revision: fileEditorRevealRevision() }).toEqual({
    target,
    revision: beforeOpen + 2,
  })
  expect(await openFileEditor("next-note.md", { directory: "/repo" })).toBe(true)
  expect({ target: selectedFileTarget(), revision: fileEditorRevealRevision() }).toEqual({
    target: { historyID, directory: "/repo", path: "next-note.md" },
    revision: beforeOpen + 3,
  })
})

test("source display names update the selected target while retaining the exact resource path", async () => {
  const source = "/owned/attachments/content.md"
  const scope = { directory: "/owned" }
  const before = fileEditorRevealRevision()
  expect(await openSourceFileEditor(source, scope, { startLine: 24, endLine: 24 }, "研究记录.md")).toBe(true)
  expect(selectedFileTarget()).toEqual({
    historyID,
    ...scope, path: source, sourceAbsolutePath: source, displayName: "研究记录.md", range: { startLine: 24, endLine: 24 },
  })
  expect(await openSourceFileEditor(source, scope, { startLine: 24, endLine: 24 }, "原始名称.md")).toBe(true)
  expect({ target: selectedFileTarget(), reveal: fileEditorRevealRevision() }).toEqual({
    target: { historyID, ...scope, path: source, sourceAbsolutePath: source, displayName: "原始名称.md", range: { startLine: 24, endLine: 24 } },
    reveal: before + 2,
  })
})

test("file editor navigation retains and updates the exact cited line range", async () => {
  await openFileEditor("src/source.ts", { directory: "/repo" }, { startLine: 12, endLine: 18 })

  expect(selectedFileTarget()).toEqual({
    historyID,
    directory: "/repo",
    path: "src/source.ts",
    range: { startLine: 12, endLine: 18 },
  })

  await openFileEditor("src/source.ts", { directory: "/repo" }, { startLine: 41, endLine: 41 })

  expect(selectedFileTarget()).toEqual({
    historyID,
    directory: "/repo",
    path: "src/source.ts",
    range: { startLine: 41, endLine: 41 },
  })

  const beforeRepeatReveal = fileEditorRevealRevision()
  await openFileEditor("src/source.ts", { directory: "/repo" }, { startLine: 41, endLine: 41 })
  expect(fileEditorRevealRevision()).toBe(beforeRepeatReveal + 1)
})

test("column navigation preserves each precise target and its reveal revision", async () => {
  const before = fileEditorRevealRevision()
  for (const [index, startColumn] of [9, 24, 24].entries()) {
    expect(await openFileEditor("src/source.ts", { directory: "/repo" }, { startLine: 7, endLine: 7, startColumn })).toBe(true)
    expect({ target: selectedFileTarget(), revision: fileEditorRevealRevision() }).toEqual({
      target: { historyID, directory: "/repo", path: "src/source.ts", range: { startLine: 7, endLine: 7, startColumn } },
      revision: before + index + 1,
    })
  }
  expect(await openSourceFileEditor("/outside/source.ts", { directory: "/repo" }, { startLine: 7, endLine: 7, startColumn: 24 })).toBe(true)
  expect(selectedFileTarget()).toEqual({
    historyID,
    directory: "/repo", path: "/outside/source.ts", sourceAbsolutePath: "/outside/source.ts",
    range: { startLine: 7, endLine: 7, startColumn: 24 },
  })
})

test("absolute source navigation retains the exact read-only source path", async () => {
  await openSourceFileEditor(
    "C:\\external-worktree\\src\\source.ts",
    { directory: "D:\\active-project" },
    { startLine: 7, endLine: 9 },
  )

  expect(selectedFileTarget()).toEqual({
    historyID,
    directory: "D:\\active-project",
    path: "C:\\external-worktree\\src\\source.ts",
    sourceAbsolutePath: "C:\\external-worktree\\src\\source.ts",
    range: { startLine: 7, endLine: 9 },
  })

  await openSourceFileEditor(
    "/external-worktree/src/source.ts",
    { directory: "/active-project" },
    { startLine: 11, endLine: 13 },
  )

  expect(selectedFileTarget()).toEqual({
    historyID,
    directory: "/active-project",
    path: "/external-worktree/src/source.ts",
    sourceAbsolutePath: "/external-worktree/src/source.ts",
    range: { startLine: 11, endLine: 13 },
  })
})

test("a successful file mutation advances the exact workbench revision", async () => {
  const requests: TransportRequest[] = []
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      requests.push(request)
      return {
        status: 200,
        ok: true,
        headers: {},
        body: {
          name: "notes.md",
          path: "notes.md",
          absolute: "/repo/notes.md",
          type: "file",
          ignored: false,
        } as T,
      }
    },
    openStream() {
      throw new Error("openStream not used in file workbench contract")
    },
    async native() {
      throw new Error("native not used in file workbench contract")
    },
    onUiCommand() {
      return { unsubscribe() {} }
    },
  } as HostTransport)

  const before = fileWorkbenchRevision()
  const created = await createFileItem(
    { path: "notes.md", type: "file", content: "ready" },
    { directory: "/repo" },
  )

  expect(created.path).toBe("notes.md")
  expect(fileWorkbenchRevision()).toBe(before + 1)
  expect(requests).toHaveLength(1)
})
