import { afterEach, expect, spyOn, test } from "bun:test"
import { realpathSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { PermissionAuthority } from "@/permission/authority"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { memoryProject, resetMemoryDatabase, scopedDirectory } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("a multi-file patch resolves the project root once per scope decision", async () => {
  await using project = await memoryProject()
  const names = Array.from({ length: 12 }, (_, i) => `record-${i}.txt`)
  const paths = names.map(name => path.join(project.path, name))
  await Promise.all(paths.map(file => writeFile(file, "before\n")))
  await Instance.provide({ directory: project.path, fn: async () => {
    const patchText = ["*** Begin Patch", ...names.map(name =>
      `*** Update File: ${name}\n@@\n-before\n+after`), "*** End Patch"].join("\n")
    const tool = { providerKind: "builtin", providerID: "apply_patch", toolName: "apply_patch" } as const
    using resolved = spyOn(realpathSync, "native")
    const descriptor = (await permissionDescriptor({ ...tool, args: { patchText } }))!
    expect(descriptor.scope).toMatchObject({
      resource: { paths: paths.toSorted(), working_directory: project.path },
      grant_pattern: { kind: "filesystem_workspace", operation: tool.toolName, workspace_root: project.path },
    })
    expect(PermissionAuthority.isWorkspaceAutoAdmitted({
      ...tool, mode: "workspace_auto", effectClass: descriptor.effectClass, scope: descriptor.scope,
    })).toBe(true)
    // One working directory for the resource, then one root for each independent decision.
    expect(resolved.mock.calls.filter(([file]) => file === project.path)).toHaveLength(3)
  } })
})

test.each(["standalone", "shared"])("patch grants respect the selected directory (%s)", async mode => {
  await using project = await memoryProject()
  const directory = mode === "shared" ? await scopedDirectory(project.path) : path.join(project.path, "reports")
  if (mode === "standalone") await mkdir(directory)
  await Instance.provide({ directory, fn: async () => {
    const local = path.join(directory, "detail.txt")
    const sibling = path.join(project.path, "root.txt")
    const patchText = [
      "*** Begin Patch", `*** Add File: ${local}`, "+one", `*** Add File: ${sibling}`, "+two", "*** End Patch",
    ].join("\n")
    const descriptor = await permissionDescriptor({
      providerKind: "builtin", providerID: "apply_patch", toolName: "apply_patch", args: { patchText },
    })
    expect(descriptor?.scope.grant_pattern).toEqual(mode === "shared"
      ? { kind: "filesystem_workspace", operation: "apply_patch", workspace_root: project.path }
      : { kind: "filesystem_path", operation: "apply_patch", paths: [local, sibling].toSorted() })
  } })
})

test.each([
  { toolName: "artifact_snapshot", args: { files: [{ path: "docs/goal.md", media_type: "text/markdown" }] } },
  { toolName: "artifact_snapshot", args: { source_commit: "a".repeat(40), files: [{ path: "docs/result.md" }] } },
  { toolName: "memory", args: { action: "write", title: "Actual result", content: "Remember the actual result" } },
  { toolName: "work_artifact_validate", args: { artifact_id: "artifact_actual" } },
])("describes the complete structured local operation: %j", async ({ toolName, args }) => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const descriptor = (await permissionDescriptor({
        providerKind: "builtin",
        providerID: "builtin",
        toolName,
        args,
      }))!
      expect(descriptor).toMatchObject({ effectClass: "write_local", projectGrantEligible: false })
      expect(descriptor.scope.resource).toEqual({
        scope_type: "provider",
        operation: toolName,
        arguments: args,
        arguments_sha256: expect.any(String),
      })
    },
  })
})

test("describes an ordinary file write with its actual absolute resource", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const filePath = path.join(project.path, "result.md")
      const descriptor = (await permissionDescriptor({
        providerKind: "builtin",
        providerID: "builtin",
        toolName: "write",
        args: { filePath, content: "Actual result\n" },
      }))!
      expect(descriptor.scope.resource).toMatchObject({
        scope_type: "filesystem",
        operation: "write",
        paths: [filePath],
        working_directory: project.path,
      })
    },
  })
})
