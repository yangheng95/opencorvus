import { channelRuntimePaths } from "./runtime-paths"
import path from "node:path"
import { realpathSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { mkdir, open, readFile, rename, rm } from "node:fs/promises"
import lockfile from "proper-lockfile"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import type { ChannelRuntimeOptions } from "./contracts"
import { isRecord } from "./adapters/http"

export function canonicalDirectory(directory: string) {
  const resolved = path.resolve(directory)
  let canonical: string
  try {
    canonical = realpathSync.native(resolved)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    canonical = resolved
  }
  return process.platform === "win32" ? canonical.toLowerCase() : canonical
}

function serverIdentity(options: ChannelRuntimeOptions) {
  const base = options.baseUrl?.trim()
  if (!base) return "local:" + canonicalDirectory(channelRuntimePaths().data)
  const url = new URL(base)
  return url.origin + url.pathname.replace(/\/+$/, "")
}

export class SharedSession {
  id?: string
  private readonly file: string
  private readonly project: string
  private readonly server: string

  constructor(
    options: ChannelRuntimeOptions,
    private signal: AbortSignal,
  ) {
    if (!options.directory?.trim()) throw new Error("Shared session needs a project directory")
    this.project = canonicalDirectory(options.directory.trim())
    this.server = serverIdentity(options)
    this.file =
      options.sharedFile?.trim() ||
      process.env.OPENCORVUS_SHARED_SESSION_FILE?.trim() ||
      path.join(this.project, ".opencorvus", "shared-session.json")
  }

  async load() {
    return this.claim()
  }

  async ensure(client: OpenCorvusClient, platform: string) {
    if (this.id) return this.id
    try {
      return await this.claim(async () => {
        const created = await client.session.create(
          { kind: "assistant", title: platform + " shared session" },
          { signal: this.signal },
        )
        if (created.error || !created.data) throw new Error("Could not create shared session")
        return created.data.id
      })
    } catch (error) {
      if (!this.signal.aborted) console.error("[ChannelRuntime] shared session claim failed:", error)
      return undefined
    }
  }

  private async claim(create?: () => Promise<string>) {
    const sharedFile = this.file
    await mkdir(path.dirname(sharedFile), { recursive: true })
    let compromised: unknown
    const release = await lockfile.lock(sharedFile, {
      realpath: false,
      stale: 30_000,
      update: 5_000,
      retries: {
        retries: 200,
        factor: 1,
        minTimeout: 10,
        maxTimeout: 25,
      },
      onCompromised(error) {
        compromised ??= error
      },
    })
    try {
      this.signal.throwIfAborted()
      const record = await this.read()
      if (!record && !create) return
      const id = record ? record.id : await create!()
      this.signal.throwIfAborted()
      if (compromised) throw new Error("Shared session lock was compromised", { cause: compromised })
      if (!record || record.raw.version !== 2) await this.publish(id, record?.raw)
      if (compromised) throw new Error("Shared session lock was compromised", { cause: compromised })
      this.id = id
      return id
    } finally {
      await release().catch((error) => {
        if (!compromised) throw error
      })
    }
  }

  private async read() {
    const file = this.file
    const text = await readFile(file, "utf8").catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined
      throw new Error(`Failed to read shared session file ${file}: ${String(error)}`)
    })
    if (text === undefined) return undefined

    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (error) {
      throw new Error(`Invalid shared session file JSON ${file}: ${String(error)}`)
    }
    const sessionId =
      raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { session_id?: unknown }).session_id : undefined
    if (typeof sessionId !== "string") {
      throw new Error(`Invalid shared session file shape ${file}: expected non-empty session_id`)
    }
    const id = sessionId.trim()
    if (!id) {
      throw new Error(`Invalid shared session file shape ${file}: expected non-empty session_id`)
    }

    if (!isRecord(raw)) throw new Error("Invalid shared session record")
    if (raw.version !== undefined && raw.version !== 1 && raw.version !== 2)
      throw new Error("Unsupported shared session version")
    if (
      (raw.version === 2 || "project" in raw || "server" in raw) &&
      (raw.project !== this.project || raw.server !== this.server)
    ) {
      throw new Error("Shared session belongs to a different project or server")
    }
    return { id, raw }
  }

  private async publishSharedSessionFile(temporary: string, file: string) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await rename(temporary, file)
        return
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined
        const retryable = process.platform === "win32" && ["EACCES", "EBUSY", "EPERM"].includes(String(code))
        if (!retryable || attempt >= 100) throw error
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(25, attempt)))
      }
    }
  }

  async publish(sessionId: string, original?: Record<string, unknown>) {
    const file = this.file
    const payload = {
      ...original,
      version: 2,
      project: this.project,
      server: this.server,
      session_id: sessionId,
      updated_at: original?.updated_at ?? Date.now(),
    }
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`)
    let handle: Awaited<ReturnType<typeof open>> | undefined
    try {
      handle = await open(temporary, "wx", 0o600)
      await handle.writeFile(JSON.stringify(payload, null, 2) + "\n")
      await handle.sync()
      await handle.close()
      handle = undefined
      await this.publishSharedSessionFile(temporary, file)
      if (process.platform !== "win32") {
        const directory = await open(path.dirname(file), "r")
        try {
          await directory.sync()
        } finally {
          await directory.close()
        }
      }
    } finally {
      await handle?.close().catch(() => undefined)
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }
}
