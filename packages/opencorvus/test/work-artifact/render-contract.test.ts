import fs from "node:fs/promises"
import path from "node:path"
import { spyOn } from "bun:test"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { withOfficeWorkspace, workArtifactWorkspaceRoot } from "@/work-artifact/office-runtime-base"
import { expect, test } from "bun:test"
import { PNG } from "pngjs"
import {
  assertWorkArtifactRenderPng,
  officeOperationSignal,
  officeRendererIdentity,
  readBoundedFile,
} from "@/work-artifact/office-runtime-base"

test("Office render verification decodes the complete frame and enforces profile dimensions", async () => {
  const image = PNG.sync.write(new PNG({ width: 32, height: 16, fill: true }))
  await assertWorkArtifactRenderPng(image, "Sheet", { width: 32, height: 16 })
  await expect(assertWorkArtifactRenderPng(image, "Slide")).rejects.toThrow("must be exactly 1280x720")
  const render = { version: "Chrome 130", playwright_version: "1.50", node_version: "22" }
  expect(officeRendererIdentity(render)).toEqual({ id: "officecli-html-browser@1", ...render })
})

test("file reads observe both the office budget and the owner cancellation reason", async () => {
  const owner = new AbortController()
  const signal = officeOperationSignal(owner.signal, performance.now() + 10000, 10000)
  owner.abort(new Error("cancelled read"))
  await expect(readBoundedFile(import.meta.path, 10000, "receipt", signal)).rejects.toThrow("cancelled read")
  const deadline = officeOperationSignal(new AbortController().signal, performance.now() + 20, 20)
  await Bun.sleep(35)
  await expect(readBoundedFile(import.meta.path, 10000, "receipt", deadline)).rejects.toMatchObject({
    name: "TimeoutError",
  })
})

test("private Office setup cancellation and completion both retire their own workspace", async () => {
  await using project = await memoryDirectory()
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Office" })
        const projectID = Instance.project.id
        const executionAuthority = {
          kind: "conversation" as const,
          projectID,
          sessionID: session.id,
          directory: project.path,
        }
        const owner = new AbortController()
        const root = workArtifactWorkspaceRoot({ projectRoot: Instance.project.worktree, executionAuthority })
        const create = fs.mkdtemp.bind(fs)
        const created: string[] = []
        const setup = spyOn(fs, "mkdtemp").mockImplementation(new Proxy(create, {
          async apply(target, receiver, args) {
            const directory = await Reflect.apply(target, receiver, args)
            if (typeof directory === "string" && path.dirname(directory) === root) {
              created.push(directory)
              owner.abort(new Error("workspace setup retired"))
            }
            return directory
          },
        }))
        try {
          await expect(
            withOfficeWorkspace({ executionAuthority, projectID, signal: owner.signal }, async () => 1),
          ).rejects.toThrow("workspace setup retired")
        } finally {
          setup.mockRestore()
        }
        const result = await withOfficeWorkspace({ executionAuthority, projectID }, async (directory) => {
          created.push(directory)
          const file = path.join(directory, "report.txt")
          await fs.writeFile(file, "report")
          return fs.readFile(file, "utf8")
        })
        expect(result).toBe("report")
        const outcomes = await Promise.all(created.map((directory) => fs.stat(directory).catch((error) => error.code)))
        expect(outcomes).toEqual(["ENOENT", "ENOENT"])
      },
    })
  } finally {
    await resetMemoryDatabase()
  }
}, 60000)
