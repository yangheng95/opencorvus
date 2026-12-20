import type { Composer } from "./composer"
import { setTimeout as delay } from "node:timers/promises"
import { t } from "./i18n"
import { readFile, mkdir, open, rename, stat, unlink } from "node:fs/promises"
import path from "node:path"
import { Global } from "../../global"
import { saveResult } from "../output/result"

export class History {
  private position = -1
  private scratch: string | ReturnType<Composer["snapshot"]> = ""
  private entries: string[] = []
  private pending = Promise.resolve()
  private constructor(
    private file: string,
    private limit: number,
  ) {}

  static async open(project: string, limit = 300) {
    const dir = path.join(Global.Path.state, "cli-history")
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const history = new History(path.join(dir, Buffer.from(project).toString("base64url") + ".json"), limit)
    history.entries = await history.locked(async () => (await history.read()).slice(0, limit))
    return history
  }
  private async locked<T>(work: () => Promise<T>): Promise<T> {
    const lock = this.file + ".lock"
    const deadline = Date.now() + 5000
    while (true) {
      const handle = await open(lock, "wx", 0o600).catch((error) => {
        if (error.code !== "EEXIST") throw error
      })
      if (handle) {
        try {
          return await work()
        } finally {
          await handle.close()
          await unlink(lock)
        }
      }
      if (Date.now() >= deadline) throw new Error(t("historyBusy"))
      const info = await stat(lock).catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
      if (info && Date.now() - info.mtimeMs > 30000) {
        await unlink(lock).catch((error) => {
          if (error.code !== "ENOENT") throw error
        })
      }
      await delay(10 + Math.random() * 25)
    }
  }
  private async read(): Promise<string[]> {
    const raw = await readFile(this.file, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "[]"
      throw error
    })
    try {
      const entries: unknown = JSON.parse(raw)
      if (Array.isArray(entries) && entries.every((item) => typeof item === "string")) return entries
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    await rename(this.file, this.file + ".corrupt-" + Date.now())
    return []
  }
  add(text: string) {
    this.reset()
    if (!text.trim()) return this.pending
    this.pending = this.pending
      .catch(() => {})
      .then(() =>
        this.locked(async () => {
          const entries = [...new Set([text, ...(await this.read())])].slice(0, this.limit)
          await saveResult(this.file, JSON.stringify(entries))
          this.entries = entries
        }),
      )
    return this.pending
  }
  reset() {
    this.position = -1
  }
  flush() {
    return this.pending
  }
  recall(step: 1 | -1, draft: typeof this.scratch) {
    if (this.position === -1) this.scratch = draft
    this.position = Math.max(-1, Math.min(this.entries.length - 1, this.position + step))
    return this.entries[this.position] ?? this.scratch
  }
  search(query: string) {
    const term = query.toLocaleLowerCase()
    return this.entries.filter((item) => item.toLocaleLowerCase().includes(term))
  }
}
