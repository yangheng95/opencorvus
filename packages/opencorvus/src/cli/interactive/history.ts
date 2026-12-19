import { readFile, mkdir } from "node:fs/promises"
import path from "node:path"
import { Global } from "../../global"
import { saveResult } from "../output/result"

export class History {
  private position = -1
  private scratch = ""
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
    history.entries = (await history.read()).slice(0, limit)
    return history
  }
  private async read(): Promise<string[]> {
    const raw = await readFile(this.file, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "[]"
      throw error
    })
    return JSON.parse(raw)
  }
  add(text: string) {
    this.reset()
    if (!text.trim()) return this.pending
    this.pending = this.pending
      .catch(() => {})
      .then(async () => {
        this.entries = [...new Set([text, ...(await this.read())])].slice(0, this.limit)
        await saveResult(this.file, JSON.stringify(this.entries))
      })
    return this.pending
  }
  reset() {
    this.position = -1
  }
  flush() {
    return this.pending
  }
  recall(step: 1 | -1, draft: string) {
    if (this.position === -1) this.scratch = draft
    this.position = Math.max(-1, Math.min(this.entries.length - 1, this.position + step))
    return this.entries[this.position] ?? this.scratch
  }
  search(query: string) {
    const term = query.toLocaleLowerCase()
    return this.entries.filter((item) => item.toLocaleLowerCase().includes(term))
  }
}
