import { randomUUID } from "node:crypto"
import path from "node:path"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { FileTime } from "@/file/time"
import { Patch } from "@/patch"
import type { Tool } from "./tool"

type Undo = { file: string; restore: () => Promise<void> }

async function rollback(error: unknown, actions: Undo[]): Promise<never> {
  const restored: string[] = []
  const failed: string[] = []
  const errors = [error]
  for (const action of actions.reverse()) {
    try {
      await action.restore()
      restored.push(action.file)
    } catch (cause) {
      failed.push(action.file)
      errors.push(cause)
    }
  }
  if (failed.length) {
    throw new AggregateError(errors,
      `${String(error)}. Rollback restored [${restored.join(", ")}], unrecovered [${failed.join(", ")}]`,
      { cause: error })
  }
  throw error
}

async function exclusive(files: ToolFiles, file: string, bytes: Uint8Array, mode?: number) {
  try {
    await files.writeFile(file, bytes, { flag: "wx", ...(mode === undefined ? {} : { mode }) })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "EEXIST" || code === "EACCES" || code === "EPERM" || code === "EISDIR") throw error
    return rollback(error, [{ file, restore: () => files.rm(file, { force: true }) }])
  }
}

// Stage and restore through the same execution authority as the tool.
async function replace(files: ToolFiles, file: string, bytes: Uint8Array, mode: number, verify?: () => Promise<void>) {
  const staged = path.join(path.dirname(file), `.oc-write-${randomUUID()}.tmp`)
  await exclusive(files, staged, bytes, mode & 0o777)
  try {
    await verify?.()
    await files.rename(staged, file)
  } catch (error) {
    return rollback(error, [{ file: staged, restore: () => files.rm(staged, { force: true }) }])
  }
}

export function fileMutations(files: ToolFiles, ctx: Pick<Tool.Context, "sessionID" | "messageID" | "abort">) {
  const undo: Undo[] = []
  return {
    async create(file: string, bytes: Uint8Array) {
      await exclusive(files, file, bytes)
      undo.push({ file, restore: async () => {
        await files.rm(file, { force: true })
        FileTime.forget(ctx.sessionID, file)
      } })
    },
    async update(file: string, before: Buffer, after: Uint8Array) {
      const target = await files.realpath(file)
      const { mode } = await files.stat(target)
      await replace(files, target, after, mode, async () => {
        await Patch.assertFileContentsUnchanged(file, before, files)
        ctx.abort.throwIfAborted()
      })
      undo.push({ file, restore: async () => {
        await replace(files, target, before, mode)
        FileTime.read(ctx.sessionID, file, before, ctx.messageID)
      } })
    },
    async remove(file: string, before: Buffer) {
      const { mode } = await files.stat(file)
      await files.rm(file)
      undo.push({ file, restore: async () => {
        await exclusive(files, file, before, mode & 0o777)
        FileTime.read(ctx.sessionID, file, before, ctx.messageID)
      } })
    },
    rollback: (error: unknown) => rollback(error, undo),
  }
}
