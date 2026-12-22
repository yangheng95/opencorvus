import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  createManagedTemporaryDirectory,
  createManagedTemporaryDirectorySync,
  initializeOpenCorvusRuntimeDirectories,
  removeManagedDirectoryTree,
  removeManagedDirectoryTreeSync,
} from "../src/runtime-directories"
import { resolveOpenCorvusRuntimePaths } from "../src/runtime-paths"

test("managed removal settles concurrent read-only trees and preserves directory-link targets", async () => {
  const root = await createManagedTemporaryDirectory(os.tmpdir(), "opencorvus-remove-test-")
  expect(path.dirname(await fs.realpath(root)).toLowerCase()).toBe((await fs.realpath(os.tmpdir())).toLowerCase())
  try {
    const retained = path.join(root, "retained")
    await fs.mkdir(retained)
    await fs.writeFile(path.join(retained, "receipt"), "retained target")
    let settled = 0
    for (let round = 0; round < 150; round++) {
      const target = await createManagedTemporaryDirectory(root, "tree-")
      await fs.mkdir(path.join(target, ".git", "objects"), { recursive: true })
      const readonly = path.join(target, ".git", "objects", "receipt")
      await fs.writeFile(readonly, "owned file")
      await fs.chmod(readonly, 0o444)
      await fs.symlink(retained, path.join(target, "linked-target"), process.platform === "win32" ? "junction" : "dir")
      const removals = await Promise.allSettled(
        Array.from({ length: 8 }, async () => {
          await removeManagedDirectoryTree(target)
          settled++
        }),
      )
      expect(removals.map(({ status }) => status)).toEqual(Array(8).fill("fulfilled"))
      // A successful new exclusive directory creation is the cleanup contract.
      await fs.mkdir(target)
      await fs.writeFile(path.join(target, "replacement"), "new occurrence")
      expect(await fs.readFile(path.join(target, "replacement"), "utf8")).toBe("new occurrence")
      removeManagedDirectoryTreeSync(target)
      await removeManagedDirectoryTree(target)
    }
    expect(settled).toBe(1200)
    expect(await fs.readFile(path.join(retained, "receipt"), "utf8")).toBe("retained target")
    expect(await fs.readdir(root)).toEqual(["retained"])
  } finally {
    await removeManagedDirectoryTree(root)
  }
}, 60_000)

test("managed synchronous removal clears nested read-only files for a new occurrence", async () => {
  const root = await createManagedTemporaryDirectory(os.tmpdir(), "opencorvus-remove-sync-")
  expect(path.dirname(await fs.realpath(root)).toLowerCase()).toBe((await fs.realpath(os.tmpdir())).toLowerCase())
  try {
    const target = path.join(root, "literal[tree]")
    await fs.mkdir(path.join(target, "nested"), { recursive: true })
    const file = path.join(target, "nested", "receipt")
    await fs.writeFile(file, "first occurrence")
    await fs.chmod(file, 0o444)
    removeManagedDirectoryTreeSync(target)
    await fs.mkdir(target)
    await fs.writeFile(path.join(target, "receipt"), "replacement occurrence")
    expect(await fs.readFile(path.join(target, "receipt"), "utf8")).toBe("replacement occurrence")
  } finally {
    await removeManagedDirectoryTree(root)
  }
})

test("managed temporary directory creation rejects dot, parent, and NUL prefixes with explicit single-segment errors", async () => {
  const root = await createManagedTemporaryDirectory(os.tmpdir(), "opencorvus-prefix-test-")
  try {
    for (const invalid of [".", "..", "bad\0prefix", "nested/prefix", "nested\\prefix"]) {
      await expect(createManagedTemporaryDirectory(root, invalid)).rejects.toThrow(
        "OpenCorvus temporary-directory prefix must be one path segment",
      )
      expect(() => createManagedTemporaryDirectorySync(root, invalid)).toThrow(
        "OpenCorvus temporary-directory prefix must be one path segment",
      )
    }
  } finally {
    await removeManagedDirectoryTree(root)
  }
})

test("initializeOpenCorvusRuntimeDirectories creates every owned runtime directory with private POSIX mode", async () => {
  const scratch = await createManagedTemporaryDirectory(os.tmpdir(), "opencorvus-runtime-perms-")
  try {
    const paths = resolveOpenCorvusRuntimePaths({
      env: {},
      platform: process.platform,
      home: scratch,
      root: path.join(scratch, "runtime-root"),
    })
    const initialized = await initializeOpenCorvusRuntimeDirectories(paths)
    expect(initialized).toEqual(paths)
    for (const dir of Object.values(paths)) {
      const stat = await fs.stat(dir)
      expect(stat.isDirectory()).toBe(true)
      if (process.platform !== "win32") {
        expect(stat.mode & 0o777).toBe(0o700)
      }
    }
  } finally {
    await removeManagedDirectoryTree(scratch)
  }
})
