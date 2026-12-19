import { spawn } from "node:child_process"
import { mkdtemp, readFile, writeFile, unlink, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { splitMcpCommand } from "../cmd/mcp"
import { t } from "./i18n"

function execute(exe: string, args: string[], text?: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(exe, args, { stdio: text === undefined ? "inherit" : ["pipe", "ignore", "ignore"] })
    child.once("error", reject)
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(t("exitCode", { exe, code: String(code) }))),
    )
    if (text !== undefined) {
      child.stdin!.on("error", reject)
      child.stdin!.end(text, "utf8")
    }
  })
}

export async function editDraft(
  draft: string,
  terminal: { suspend(): void; resume(): void },
  command = process.env.VISUAL || process.env.EDITOR,
) {
  if (!command) throw new Error(t("editorMissing"))
  let argv: string[]
  try {
    argv = splitMcpCommand(command)
  } catch {
    throw new Error(t("noEditor"))
  }
  const [exe, ...args] = argv
  const dir = await mkdtemp(path.join(tmpdir(), "opencorvus-edit-"))
  const file = path.join(dir, "draft.md")
  try {
    await writeFile(file, draft, { mode: 0o600, flag: "wx" })
    terminal.suspend()
    try {
      await execute(exe!, [...args, file])
      return await readFile(file, "utf8")
    } finally {
      terminal.resume()
    }
  } finally {
    await unlink(file).catch(() => {})
    await rmdir(dir).catch(() => {})
  }
}

export function copy(text: string) {
  if (process.platform === "win32")
    return execute(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())",
      ],
      text,
    )
  if (process.platform === "darwin") return execute("pbcopy", [], text)
  return process.env.WAYLAND_DISPLAY
    ? execute("wl-copy", [], text)
    : execute("xclip", ["-selection", "clipboard"], text)
}
