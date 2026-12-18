import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { AgentProfileRegistry } from "@/agent/profile"
import { FileTime } from "@/file/time"
import { Database } from "@/storage/db"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import {
  applyManagedSubagent,
  createSubagentWorktree,
  inspectSubagentWorktree,
  readSessionDelegationMetadata,
  removeSubagentWorktree,
} from "@/session/subagent-worktree"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import { Tool } from "@/tool/tool"
import { hostGit } from "@/util/git"
import { conversationAuthority } from "../fixture/conversation-authority"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

async function git(cwd: string, ...args: string[]) {
  const result = await hostGit(["--literal-pathspecs", ...args], { cwd })
  if (result.exitCode) throw new Error(result.stderr.toString())
}

async function createOwners(wt: Awaited<ReturnType<typeof createSubagentWorktree>>) {
  const parent = await Session.create({ kind: "assistant", title: "Owner" })
  const child = await Session.createNext({
    kind: "assistant", parentID: parent.id, directory: wt.worktreeDir, title: "Editor",
    metadata: { delegation: {
      kind: "session-local", worktreeIsolation: true, worktreeState: "active",
      worktreeDirectory: wt.worktreeDir, baseWorktree: wt.baseWorktree, baseHead: wt.baseHead,
      worktreeBaselineDigests: wt.baselineDigests, worktreeParentBaselineDigests: wt.parentBaselineDigests,
    } },
  })
  expect((await Session.get(child.id)).directory).toBe(wt.worktreeDir)
  return { parentSessionID: parent.id, sessionID: child.id, signal: new AbortController().signal }
}

async function previewSingleFile(directory: string, name: string) {
  const summary = await inspectSubagentWorktree({
    kind: "session-local", worktreeIsolation: true, worktreeDirectory: directory, baseWorktree: directory,
  })
  expect(summary?.changed_files).toEqual([name])
  return summary!.diff_preview
}

test("delegated previews retain the last added line including spaces and tabs", async () => {
  await using project = await memoryProject()
  const name = "review.md"
  const file = path.join(project.path, name)
  const last = async () => (await previewSingleFile(project.path, name)).split("\n").at(-1)
  await fs.writeFile(file, "Ticket\t")
  const draft = await last()
  await fs.writeFile(file, "Ticket  \n")
  await git(project.path, "add", name)
  expect([draft, await last()]).toEqual(["+Ticket\t", "+Ticket  "])
}, 60_000)

test("delegated previews preserve whole characters at file, display and redaction limits", async () => {
  await using project = await memoryProject()
  const directory = project.path
  const name = "review.txt"
  const file = path.join(directory, name)
  const inspect = () => previewSingleFile(directory, name)
  const draft = "行".repeat(1999)
  await fs.writeFile(file, draft + "🧾end")
  const untracked = await inspect()

  // Use the actual diff header length from this repository.
  await git(directory, "add", name)
  const offset = (await inspect()).indexOf("行")
  expect(offset).toBeGreaterThan(0)
  const stage = async (limit: number, prefix = "") => {
    await fs.writeFile(file, prefix + "行".repeat(limit - offset - prefix.length - 1) + "🧾end")
    await git(directory, "add", name)
    return inspect()
  }
  const visible = await stage(16_000)
  const redacted = await stage(128_000, "data:text/plain;base64," + "A".repeat(120_000) + " ")
  expect(redacted).toContain("payload_chars=120000)")
  const tail = (text: string) => text.slice(text.lastIndexOf("行"))
  expect([tail(untracked), tail(visible), tail(redacted)]).toEqual([
    "行\n+...[untracked file truncated at 2000 chars]",
    "行\n...[diff preview truncated at 16000 chars]",
    "行\n...[diff source truncated at 128000 chars]",
  ])
}, 60_000)

test("isolated spawn reports an unreadable parent index and retries with the actual parent edits", async () => {
  await using project = await memoryProject("index recovery")
  const root = project.path
  const draft = "草稿 [1].txt"
  const hidden = "retired.txt"
  await fs.writeFile(path.join(root, draft), "Initial")
  await fs.writeFile(path.join(root, hidden), "Tracked")
  await git(root, "add", draft, hidden)
  await git(root, "commit", "-m", "Seed originals")
  await git(root, "rm", "--cached", draft, hidden)
  await fs.writeFile(path.join(root, draft), "Owner draft")
  await fs.writeFile(path.join(root, ".gitignore"), "retired.txt\n")
  await fs.writeFile(path.join(root, hidden), "Local only")

  await Instance.provide({ directory: root, fn: async () => {
    const index = path.join(root, ".git", "index")
    const original = await fs.readFile(index)
    await fs.writeFile(index, "incomplete")
    try {
      await expect(createSubagentWorktree(root)).rejects.toThrow(/Cannot enumerate worktree changes with git (diff|ls-files)/)
    } finally {
      await fs.writeFile(index, original)
    }
    const registered = await hostGit(["worktree", "list", "--porcelain", "-z"], { cwd: root })
    expect(registered.exitCode).toBe(0)
    expect(registered.text().split("\0").filter((field) => field.startsWith("worktree "))).toHaveLength(1)

    const wt = await createSubagentWorktree(root)
    try {
      const owner = await createOwners(wt)
      expect(await fs.readFile(path.join(wt.worktreeDir, draft), "utf8")).toBe("Owner draft")
      await expect(fs.stat(path.join(wt.worktreeDir, hidden))).rejects.toMatchObject({ code: "ENOENT" })
      expect(await fs.readFile(path.join(root, hidden), "utf8")).toBe("Local only")
      const delegation = readSessionDelegationMetadata(await Session.get(owner.sessionID))
      expect((await inspectSubagentWorktree(delegation))?.changed_files).toEqual([])
      await fs.writeFile(path.join(wt.worktreeDir, draft), "Child revision")
      expect((await inspectSubagentWorktree(delegation))?.changed_files).toEqual([draft])
    } finally {
      await removeSubagentWorktree(root, wt.worktreeDir)
    }
  } })
}, 120_000)

test("an isolated checkout inherits staged and unstaged directory replacements before editing", async () => {
  await using project = await memoryProject("shape-changes")
  const directory = project.path
  const replacements = ["staged", "working"]
  for (const name of replacements) {
    await fs.mkdir(path.join(directory, name, "nested"), { recursive: true })
    await fs.writeFile(path.join(directory, name, "nested", "previous.txt"), "original")
  }
  await fs.writeFile(path.join(directory, "expanded"), "old file")
  await git(directory, "add", "staged", "working", "expanded")
  await git(directory, "commit", "-m", "Record the initial tree")
  for (const name of replacements) {
    const target = path.join(directory, name)
    await fs.unlink(path.join(target, "nested", "previous.txt"))
    await fs.rmdir(path.join(target, "nested"))
    await fs.rmdir(target)
    await fs.writeFile(target, name + " version")
  }
  await fs.unlink(path.join(directory, "expanded"))
  await fs.mkdir(path.join(directory, "expanded"))
  await fs.writeFile(path.join(directory, "expanded", "note.txt"), "new child")
  await git(directory, "add", "-A", "--", "staged")
  const working = path.join(directory, "working")
  const wt = await Instance.provide({ directory, fn: () => createSubagentWorktree(directory) })
  try {
    const owner = await Instance.provide({ directory, fn: () => createOwners(wt) })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const inspect = async () => inspectSubagentWorktree(readSessionDelegationMetadata(await Session.get(owner.sessionID)))
      const read = (name: string) => fs.readFile(path.join(wt.worktreeDir, name), "utf8")
      expect(await Promise.all([...replacements, "expanded/note.txt"].map(read))).toEqual([
        "staged version", "working version", "new child",
      ])
      expect((await inspect())?.changed_files).toEqual([])
      await fs.writeFile(path.join(wt.worktreeDir, "working"), "revised version")
      expect((await inspect())?.changed_files).toEqual(["working"])
      expect(await fs.readFile(working, "utf8")).toBe("working version")
      expect(await applyManagedSubagent({ ...owner, cleanup: false })).toMatchObject({
        kind: "applied", applied_files: ["working"],
      })
      expect(await fs.readFile(working, "utf8")).toBe("revised version")
      const index = await hostGit(["ls-files", "--stage", "-z", "--", ...replacements], { cwd: directory })
      expect(index.text().split("\0").filter(Boolean).map(row => row.split("\t")[1]))
        .toEqual(["staged", "working/nested/previous.txt"])
    } })
  } finally {
    await removeSubagentWorktree(directory, wt.worktreeDir)
  }
}, 120_000)

test("a checkout hook initializes the child only and its first deliberate revision applies to the parent", async () => {
  await using project = await memoryProject("checkout-generated")
  const hook = path.join(project.path, ".git", "hooks", "post-checkout")
  await fs.mkdir(path.dirname(hook), { recursive: true })
  await fs.writeFile(hook, "#!/bin/sh\nprintf 'Scaffold' > brief.txt\n", { mode: 0o755 })
  const target = path.join(project.path, "brief.txt")

  await Instance.provide({ directory: project.path, fn: async () => {
    const wt = await createSubagentWorktree(project.path)
    try {
      const owner = await createOwners(wt)
      const file = path.join(wt.worktreeDir, "brief.txt")
      const inspect = async () => inspectSubagentWorktree(readSessionDelegationMetadata(await Session.get(owner.sessionID)))
      expect(await fs.readFile(file, "utf8")).toBe("Scaffold")
      await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" })
      expect((await inspect())?.changed_files).toEqual([])

      await fs.writeFile(file, "Child revision")
      expect((await inspect())?.changed_files).toEqual(["brief.txt"])
      const apply = () => applyManagedSubagent({ ...owner, cleanup: false })
      expect(await apply()).toMatchObject({ kind: "applied", applied_files: ["brief.txt"] })
      expect(await fs.readFile(target, "utf8")).toBe("Child revision")
      await fs.appendFile(target, " plus owner edits")
      await fs.writeFile(file, "Second revision")
      expect(await apply()).toMatchObject({ kind: "apply_conflict", conflicts: [{ path: "brief.txt" }] })
      expect(await fs.readFile(target, "utf8")).toBe("Child revision plus owner edits")
    } finally {
      await removeSubagentWorktree(project.path, wt.worktreeDir)
    }
  } })
}, 120_000)

test("committed renames keep both literal paths across inspection, retained apply and subsequent edits", async () => {
  await using project = await memoryProject("retained-worktree")
  const original = "旧稿.txt"
  const renamed = "新稿[1].txt"
  await git(project.path, "config", "core.quotePath", "true")
  await fs.writeFile(path.join(project.path, original), "First draft")
  await git(project.path, "add", original)
  await git(project.path, "commit", "-m", "Save the draft")
  await fs.writeFile(path.join(project.path, "notes.txt"), "Parent notes\n")

  const directory = project.path
  const wt = await Instance.provide({ directory, fn: () => createSubagentWorktree(directory) })
  const cwd = wt.worktreeDir
  try {
    const owner = await Instance.provide({ directory, fn: async () => {
      const ids = await createOwners(wt)
      await git(cwd, "mv", original, renamed)
      await git(cwd, "add", "notes.txt")
      await git(cwd, "commit", "-m", "Rename the draft")
      const before = await inspectSubagentWorktree(readSessionDelegationMetadata(await Session.get(ids.sessionID)))
      expect(before?.changed_files).toEqual([original, renamed].sort())
      expect(before?.diff_preview).toContain("First draft")
      const first = await applyManagedSubagent({ ...ids, cleanup: false })
      expect(first).toMatchObject({ kind: "applied", applied_files: [renamed], deleted_files: [original] })
      expect(await fs.readFile(path.join(project.path, renamed), "utf8")).toBe("First draft")
      return ids
    } })

    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const inspect = async () => inspectSubagentWorktree(readSessionDelegationMetadata(await Session.get(owner.sessionID)))
      const apply = () => applyManagedSubagent({ ...owner, cleanup: false })
      expect((await inspect())?.changed_files).toEqual([])
      expect(await apply()).toMatchObject({ kind: "applied", applied_files: [], deleted_files: [], worktree_path: cwd })
      await fs.writeFile(path.join(cwd, renamed), "Second draft\n")
      await git(cwd, "config", "--local", "diff.external", "git unavailable-diff-driver")
      const draft = path.join(cwd, "untracked.txt")
      await fs.writeFile(draft, "Review this note")
      const events: string[] = []
      let closing: Promise<void> | undefined
      const open = fs.open
      using observer = spyOn(fs, "open").mockImplementation(async (...args) => {
        const handle = await open(...args)
        if (args[0] === draft) {
          const close = handle.close.bind(handle)
          handle.close = () => closing ??= (async () => {
            await Bun.sleep(1500)
            await close()
            events.push("preview closed")
          })()
        }
        return handle
      })
      await expect(inspect()).rejects.toThrow("Cannot read worktree diff:")
      events.push("inspection failed")
      await closing
      expect(events).toEqual(["preview closed", "inspection failed"])
      await fs.unlink(draft)
      await git(cwd, "config", "--local", "--unset", "diff.external")
      const revision = await inspect()
      expect(revision?.changed_files).toEqual([renamed])
      expect(revision?.diff_preview).toContain("Second draft")
      expect(await apply()).toMatchObject({ kind: "applied", applied_files: [renamed] })
      expect(await fs.readFile(path.join(project.path, renamed), "utf8")).toBe("Second draft\n")
      await fs.writeFile(path.join(project.path, renamed), "Owner revision\n")
      await fs.writeFile(path.join(cwd, renamed), "Third draft\n")
      expect(await apply()).toMatchObject({ kind: "apply_conflict", conflicts: [{ path: renamed }] })
      expect(await fs.readFile(path.join(project.path, renamed), "utf8")).toBe("Owner revision\n")
    } })
  } finally {
    await removeSubagentWorktree(directory, cwd)
  }
}, 120_000)

test("P1-2: subagent worktree syncs parent edits and protects a mixed batch until its conflict is resolved", async () => {
  await using project = await memoryProject("worktree-apply")
  const root = project.path
  const tracked = path.join(root, "tracked.txt")
  const obsolete = path.join(root, "obsolete.txt")
  const dependency = path.join("node_modules", "demo-pkg", "index.js")
  await fs.writeFile(path.join(root, ".gitignore"), "node_modules/\n")
  await fs.writeFile(tracked, "v1")
  await fs.writeFile(obsolete, "Original")
  await fs.writeFile(path.join(root, "retired.txt"), "Retire this")
  await git(root, "add", ".")
  await git(root, "commit", "-m", "Seed tracked files")
  await fs.writeFile(tracked, "Parent edits")
  await fs.writeFile(path.join(root, "draft.ts"), "export const draft = 1")
  await fs.mkdir(path.dirname(path.join(root, dependency)), { recursive: true })
  await fs.writeFile(path.join(root, dependency), "module.exports = 42")

  await Instance.provide({ directory: root, fn: async () => {
    const wt = await createSubagentWorktree(root)
    const cwd = wt.worktreeDir
    try {
      const owner = await createOwners(wt)
      const tool = { providerKind: "builtin", providerID: "delegate_agent", toolName: "delegate_agent" } as const
      const desc = await permissionDescriptor({ ...tool, args: { action: "apply", session_id: owner.sessionID } })
      expect(desc?.effectClass).toBe("write_local")
      expect(PermissionAuthority.isWorkspaceAutoAdmitted({
        ...tool, mode: "workspace_auto", effectClass: desc!.effectClass, scope: desc!.scope,
      })).toBe(true)
      expect(await fs.readFile(path.join(cwd, "tracked.txt"), "utf8")).toBe("Parent edits")
      expect(await fs.readFile(path.join(cwd, "draft.ts"), "utf8")).toBe("export const draft = 1")
      expect(await fs.readFile(path.join(cwd, dependency), "utf8")).toBe("module.exports = 42")
      const initial = await inspectSubagentWorktree(readSessionDelegationMetadata(await Session.get(owner.sessionID)))
      expect(initial).toMatchObject({ state: "active", changed_files: [] })
      await fs.writeFile(path.join(cwd, "tracked.txt"), "Child edits")
      await fs.writeFile(path.join(cwd, "added.ts"), "export const added = true")
      await fs.rm(path.join(cwd, "obsolete.txt"))
      await fs.writeFile(tracked, "Later parent edits")
      expect(await applyManagedSubagent(owner)).toMatchObject({
        kind: "apply_conflict", conflicts: [{ path: "tracked.txt" }], worktree_path: cwd,
      })
      expect(await fs.readFile(tracked, "utf8")).toBe("Later parent edits")
      expect(await fs.readFile(obsolete, "utf8")).toBe("Original")
      await expect(fs.stat(path.join(root, "added.ts"))).rejects.toMatchObject({ code: "ENOENT" })

      await fs.writeFile(tracked, "Parent edits")
      for (const dir of [root, cwd]) {
        await fs.writeFile(path.join(dir, "agreed.txt"), "Published independently")
        await fs.rm(path.join(dir, "retired.txt"))
      }
      const agreed = path.join(root, "agreed.txt")
      await fs.utimes(agreed, 1_700_000_000, 1_700_000_000)
      const receipt = await applyManagedSubagent({ ...owner, messageID: Identifier.ascending("message") })
      expect({
        receipt,
        modified: (await fs.stat(agreed)).mtimeMs,
        checkpoints: (await FileCheckpoints.list(owner.parentSessionID)).map((row) => row.files.map((f) => path.basename(f.filePath))),
      }).toMatchObject({
        receipt: {
          kind: "applied", applied_files: ["added.ts", "tracked.txt"], deleted_files: ["obsolete.txt"], worktree_cleaned_up: true,
        },
        modified: 1_700_000_000_000,
        checkpoints: [["added.ts", "obsolete.txt", "tracked.txt"]],
      })
      expect(await fs.readFile(tracked, "utf8")).toBe("Child edits")
      expect(await fs.readFile(path.join(root, "added.ts"), "utf8")).toBe("export const added = true")
      await expect(fs.stat(obsolete)).rejects.toMatchObject({ code: "ENOENT" })
      expect(await fs.readFile(path.join(root, dependency), "utf8")).toBe("module.exports = 42")
      FileTime.assert(owner.parentSessionID, tracked, Buffer.from("Child edits"))
    } finally {
      if (await fs.stat(cwd).catch(() => undefined)) await removeSubagentWorktree(root, cwd)
    }
  } })
}, 120_000)

test.each(["direct", "alias"] as const)("parent entries blocking a new child path preserve the whole batch using %s paths", async mode => {
  await using project = await memoryProject("occupied-parent")
  await using link = mode === "alias" ? await memoryDirectory() : undefined
  const directory = link ? path.join(link.path, "project") : project.path
  if (link) await fs.symlink(project.path, directory, process.platform === "win32" ? "junction" : "dir")
  const parent = (name: string) => path.join(directory, name)
  await fs.writeFile(parent("a.txt"), "before review")
  await Instance.provide({ directory, fn: async () => {
    const wt = await createSubagentWorktree(directory)
    try {
      const owner = await createOwners(wt)
      const child = (name: string) => path.join(wt.worktreeDir, name)
      const paths = ["a.txt", "b", "c/nested/note.txt"]
      await fs.mkdir(child("c/nested"), { recursive: true })
      for (const file of paths) await fs.writeFile(child(file), "reviewed " + file)
      await fs.mkdir(parent("b"))
      await fs.writeFile(parent("b/draft.txt"), "parent draft")
      await fs.writeFile(parent("c"), "parent file")
      const apply = () => applyManagedSubagent({ ...owner, cleanup: false, messageID: Identifier.ascending("message") })
      const result = await apply().catch(error => ({ error: error.code }))
      expect({
        result, first: await fs.readFile(parent("a.txt"), "utf8"),
        draft: await fs.readFile(parent("b/draft.txt"), "utf8"), file: await fs.readFile(parent("c"), "utf8"),
      }).toMatchObject({
        result: { kind: "apply_conflict", conflicts: [{ path: "b" }, { path: "c/nested/note.txt" }], worktree_path: wt.worktreeDir },
        first: "before review", draft: "parent draft", file: "parent file",
      })
      await fs.rename(parent("b"), parent("saved-b"))
      await fs.rename(parent("c"), parent("saved-c"))
      expect(await apply()).toMatchObject({ kind: "applied", applied_files: paths })
      expect(await Promise.all(paths.map(file => fs.readFile(parent(file), "utf8")))).toEqual(paths.map(file => "reviewed " + file))
      const checkpoints = await FileCheckpoints.list(owner.parentSessionID)
      expect(checkpoints.map(row => row.files.map(file => file.filePath))).toEqual([paths.map(parent)])
    } finally {
      await removeSubagentWorktree(directory, wt.worktreeDir)
    }
  } })
}, 120_000)

test("large worktree inventories retain the actual cancel, conflict, apply and discard decisions", async () => {
  await using project = await memoryProject("inventory")
  const root = project.path
  await Instance.provide({ directory: root, fn: async () => {
    const wt = await createSubagentWorktree(root)
    try {
      const owner = await createOwners(wt)
      const executionAuthority = await conversationAuthority(owner.parentSessionID)
      const delegate = await DelegateAgentTool.init()
      const session_id = owner.sessionID
      const execute = (action: "cancel" | "apply" | "discard") => delegate.execute(
        { action, session_id, ...(action === "apply" && { cleanup: false }) },
        {
          sessionID: owner.parentSessionID, messageID: Identifier.ascending("message"), agent: "coding",
          abort: owner.signal, messages: [], executionAuthority,
          executionSurface: Tool.executionSurface(["delegate_agent", "read"], []), metadata() {},
        },
      )
      const folder = "清单".repeat(30)
      const names = Array.from({ length: 190 }, (_, index) =>
        `${folder}/${"literal [group] ".repeat(7)}${String(index).padStart(3, "0")}.txt`)
      for (const directory of [root, wt.worktreeDir]) await fs.mkdir(path.join(directory, folder))
      const write = (directory: string, text: string) =>
        Promise.all(names.map(name => fs.writeFile(path.join(directory, name), text)))
      await write(wt.worktreeDir, "Reviewed")
      await git(wt.worktreeDir, "add", "--", folder)
      await git(wt.worktreeDir, "-c", "user.name=Editor", "-c", "user.email=test@example.com", "commit", "-m", "Reviewed files")
      const cancelled = await execute("cancel")
      await write(root, "Owner draft")
      const conflict = await execute("apply")
      expect(await fs.readFile(path.join(root, names[0]!), "utf8")).toBe("Owner draft")
      await Promise.all(names.map(name => fs.rm(path.join(root, name))))
      const applied = await execute("apply")
      await write(wt.worktreeDir, "Later unsubmitted changes")
      const discarded = await execute("discard")
      expect((await Session.get(session_id)).metadata).toMatchObject({ delegation: { worktreeState: "discarded" } })
      expect(await Promise.all(names.map(name => fs.readFile(path.join(root, name), "utf8"))))
        .toEqual(names.map(() => "Reviewed"))

      async function check(result: typeof applied, summary: Record<string, unknown>) {
        const preview = JSON.parse(result.output)
        expect(preview).toMatchObject({ session_id, truncated: true, ...summary })
        expect(result.metadata).toMatchObject({ truncated: true, outputPath: preview.full_output_path })
        return JSON.parse(await fs.readFile(preview.full_output_path, "utf8"))
      }
      const kept = await check(cancelled, {
        kind: "cancelled", cancelled: false, already_settled: true,
        worktree: { state: "active", has_changes: true, changed_file_count: names.length },
      })
      expect(kept.worktree.changed_files).toEqual(names)
      const blocked = await check(conflict, {
        kind: "apply_conflict", applied: false, conflict_count: names.length, first_conflict: { path: names[0] },
        worktree_cleaned_up: false, worktree_path: wt.worktreeDir,
      })
      expect(blocked.conflicts.map((item: { path: string }) => item.path)).toEqual(names)
      const merged = await check(applied, {
        kind: "applied", applied: true, applied_file_count: names.length, deleted_file_count: 0,
        worktree_cleaned_up: false, worktree_path: wt.worktreeDir,
      })
      expect(merged.applied_files).toEqual(names)
      const removed = await check(discarded, {
        kind: "discarded", discarded_file_count: names.length, discarded_commit_count: 1, worktree_cleaned_up: true,
      })
      expect(removed.discarded_files).toEqual(names)
    } finally {
      if (await fs.stat(wt.worktreeDir).catch(() => undefined)) await removeSubagentWorktree(root, wt.worktreeDir)
    }
  } })
}, 240_000)

test("a retained worktree publishes a middle-byte edit with the same file size and timestamp", async () => {
  await using project = await memoryProject("retained-large-file")
  await Instance.provide({ directory: project.path, fn: async () => {
    const wt = await createSubagentWorktree(project.path)
    try {
      const owner = await createOwners(wt)
      const file = "payload.bin"
      const child = path.join(wt.worktreeDir, file)
      const parent = path.join(project.path, file)
      const bytes = Buffer.alloc(17 * 1024 * 1024)
      const middle = bytes.length / 2
      for (const value of [17, 42]) {
        bytes[middle] = value
        await fs.writeFile(child, bytes)
        await fs.utimes(child, 1_700_000_000, 1_700_000_000)
        const summary = await inspectSubagentWorktree(readSessionDelegationMetadata(await Session.get(owner.sessionID)))
        const receipt = await applyManagedSubagent({ ...owner, cleanup: false })
        const published = await fs.readFile(parent)
        expect({
          changed: summary?.changed_files, applied: receipt.applied_files,
          length: published.length, value: published[middle],
        }).toEqual({ changed: [file], applied: [file], length: bytes.length, value })
      }
    } finally {
      await removeSubagentWorktree(project.path, wt.worktreeDir)
    }
  } })
}, 120_000)

test.each(["conflict", "cancel", "child revision", "delegation update"])("queued apply reconciles %s at lock handoff", async (scenario) => {
  await using project = await memoryProject("worktree-apply-lock")
  await Instance.provide({ directory: project.path, fn: async () => {
    const file = "draft.txt"
    const target = path.join(project.path, file)
    if (scenario !== "conflict") await fs.writeFile(target, "Owner draft")
    const wt = await createSubagentWorktree(project.path)
    try {
      const owner = await createOwners(wt)
      const delegate = await DelegateAgentTool.init()
      const executionAuthority = await conversationAuthority(owner.parentSessionID)
      const controller = new AbortController()
      const source = path.join(wt.worktreeDir, file)
      if (scenario === "child revision") {
        await fs.rm(source)
        await fs.writeFile(path.join(wt.worktreeDir, "summary.txt"), "Ready")
      } else {
        await fs.writeFile(source, "Child draft")
      }
      const { outcome } = await FileTime.withLock(target, async () => {
        const key = FileTime.revisionKey(target)
        const { locks } = FileTime.state()
        const held = locks.get(key)
        let settled = false
        const outcome = delegate.execute({ action: "apply", session_id: owner.sessionID, cleanup: scenario === "child revision" }, {
          sessionID: owner.parentSessionID, messageID: Identifier.ascending("message"), agent: "coding",
          abort: controller.signal, messages: [], executionAuthority,
          executionSurface: Tool.executionSurface(["delegate_agent"], []), metadata() {},
        }).then((result) => JSON.parse(result.output), (error) => error).finally(() => { settled = true })
        const deadline = AbortSignal.timeout(45_000)
        while (locks.get(key) === held) {
          if (settled) throw new Error("Apply settled before reaching the file lock", { cause: await outcome })
          deadline.throwIfAborted()
          await Bun.sleep(10)
        }
        if (scenario === "cancel") {
          controller.abort(new DOMException("Stopped while queued", "AbortError"))
          expect(await Promise.race([outcome, Bun.sleep(1000)])).toMatchObject({ name: "AbortError" })
        } else if (scenario === "child revision") {
          await fs.writeFile(source, "Revised after deletion")
          await fs.writeFile(path.join(wt.worktreeDir, "notes.txt"), "New notes")
        } else if (scenario === "delegation update") {
          const profile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly: true })
          const current = await Session.setPermission({
            sessionID: owner.sessionID, permission: AgentProfileRegistry.mergeDelegatedPermissions(profile),
            delegation: { parentID: owner.parentSessionID, readOnly: true, profileID: profile.id },
          })
          expect(current.metadata?.delegation).toMatchObject({ readOnly: true, profileID: profile.id })
        } else {
          await fs.writeFile(target, "Owner draft")
        }
        return { outcome }
      })
      const receipt = await outcome
      if (scenario === "delegation update") {
        expect(receipt).toMatchObject({ kind: "applied", applied_files: [file], worktree_cleaned_up: false })
        expect(await fs.readFile(target, "utf8")).toBe("Child draft")
        await Database.awaitEffectIdle(10_000)
        Database.close()
        const saved = await Session.get(owner.sessionID)
        const profile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly: true })
        expect(saved.permission).toEqual(AgentProfileRegistry.mergeDelegatedPermissions(profile))
        const delegation = readSessionDelegationMetadata(saved)
        expect(delegation).toMatchObject({ readOnly: true, profileID: profile.id, worktreeState: "active" })
        expect(await inspectSubagentWorktree(delegation)).toMatchObject({ state: "active", changed_files: [] })
        return
      }
      if (scenario === "child revision") {
        const saved = async () => readSessionDelegationMetadata(await Session.get(owner.sessionID))
        expect({ receipt, state: (await saved()).worktreeState }).toMatchObject({
          receipt: { kind: "apply_conflict", conflicts: [{ path: file }, { path: "notes.txt" }], worktree_path: wt.worktreeDir },
          state: "active",
        })
        expect(await fs.readFile(target, "utf8")).toBe("Owner draft")
        expect(await fs.readFile(source, "utf8")).toBe("Revised after deletion")
        expect(await applyManagedSubagent({ ...owner, cleanup: false })).toMatchObject({
          kind: "applied", applied_files: [file, "notes.txt", "summary.txt"],
        })
        expect(await fs.readFile(target, "utf8")).toBe("Revised after deletion")
        expect(await fs.readFile(path.join(project.path, "notes.txt"), "utf8")).toBe("New notes")
        expect(await fs.readFile(path.join(project.path, "summary.txt"), "utf8")).toBe("Ready")
        expect((await inspectSubagentWorktree(await saved()))?.changed_files).toEqual([])
        return
      }
      expect({ receipt, parent: await fs.readFile(target, "utf8") }).toMatchObject({
        receipt: scenario === "cancel"
          ? { name: "AbortError", message: "Stopped while queued" }
          : { kind: "apply_conflict", conflicts: [{ path: file }] },
        parent: "Owner draft",
      })
      expect(await fs.readFile(path.join(wt.worktreeDir, file), "utf8")).toBe("Child draft")
    } finally {
      await removeSubagentWorktree(project.path, wt.worktreeDir)
    }
  } })
}, 120_000)
