import { cmd } from "./cmd"
import { ExitCode } from "../exit"
import { t } from "../interactive/i18n"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import { UI } from "../ui"
import type { Installation } from "../../installation"
import fs from "fs/promises"
import path from "path"
import os from "os"

interface UninstallArgs {
  keepConfig: boolean
  keepData: boolean
  dryRun: boolean
  force: boolean
}

interface RemovalTargets {
  directories: Array<{ path: string; label: string; keep: boolean }>
  shellConfig: string | null
  binary: string | null
}

export const UninstallCommand = cmd({
  ...commands.uninstall,
  builder: (yargs: Argv) =>
    yargs
      .option("keep-config", {
        alias: "c",
        type: "boolean",
        describe: t("keepConfig"),
        default: false,
      })
      .option("keep-data", {
        alias: "d",
        type: "boolean",
        describe: t("keepData"),
        default: false,
      })
      .option("dry-run", {
        type: "boolean",
        describe: t("dryRemove"),
        default: false,
      })
      .option("force", {
        alias: "f",
        type: "boolean",
        describe: t("skipConfirm"),
        default: false,
      }),

  handler: async (args) => {
    const prompts = await import("@clack/prompts")
    const { Installation } = await import("../../installation")
    UI.empty()
    UI.println(UI.logo("  "))
    UI.empty()
    prompts.intro(t("uninstallTitle"))

    const method = await Installation.method()
    prompts.log.info(t("installMethod", { method }))

    const targets = await collectRemovalTargets(args, method)

    await showRemovalSummary(targets, method)

    if (!args.force && !args.dryRun) {
      const confirm = await prompts.confirm({
        message: t("uninstallConfirm"),
        initialValue: false,
      })
      if (!confirm || prompts.isCancel(confirm)) {
        prompts.outro(t("cancel"))
        return
      }
    }

    if (args.dryRun) {
      prompts.log.warn(t("dryRun"))
      prompts.outro(t("done"))
      return
    }

    const removed = await executeUninstall(method, targets)
    prompts.outro(removed ? t("done") : t("uninstallFailed"))
  },
})

async function collectRemovalTargets(args: UninstallArgs, method: Installation.Method): Promise<RemovalTargets> {
  const { Global } = await import("../../global")
  const directories: RemovalTargets["directories"] = [
    { path: Global.Path.data, label: t("removeData"), keep: args.keepData },
    { path: Global.Path.cache, label: t("cacheDir"), keep: false },
    { path: Global.Path.config, label: t("removeConfig"), keep: args.keepConfig },
    { path: Global.Path.state, label: t("removeState"), keep: false },
    { path: Global.Path.log, label: t("removeLogs"), keep: false },
    { path: Global.Path.temporary, label: t("temporary"), keep: false },
    { path: Global.Path.overlay, label: t("overlay"), keep: false },
    { path: Global.Path.bin, label: t("binaries"), keep: false },
  ]

  const shellConfig = method === "native" ? await getShellConfigFile() : null
  const binary = method === "native" ? process.execPath : null

  return { directories, shellConfig, binary }
}

async function showRemovalSummary(targets: RemovalTargets, method: Installation.Method) {
  const prompts = await import("@clack/prompts")
  prompts.log.message(t("toRemove"))

  for (const dir of targets.directories) {
    const exists = await fs
      .access(dir.path)
      .then(() => true)
      .catch(() => false)
    if (!exists) continue

    const size = await getDirectorySize(dir.path)
    const sizeStr = formatSize(size)
    const status = dir.keep ? UI.Style.TEXT_DIM + t("kept") : ""
    const prefix = dir.keep ? "○" : "✓"

    prompts.log.info(`  ${prefix} ${dir.label}: ${shortenPath(dir.path)} ${UI.Style.TEXT_DIM}(${sizeStr})${status}`)
  }

  if (targets.binary) {
    prompts.log.info(t("binaryPath", { path: shortenPath(targets.binary) }))
  }

  if (targets.shellConfig) {
    prompts.log.info(t("shellPath", { path: shortenPath(targets.shellConfig) }))
  }
}

export async function executeUninstall(method: Installation.Method, targets: RemovalTargets) {
  const prompts = await import("@clack/prompts")
  const { Global } = await import("../../global")
  const spinner = prompts.spinner()
  const errors: string[] = []

  for (const dir of targets.directories) {
    if (dir.keep) {
      prompts.log.step(t("skipRemove", { name: dir.label }))
      continue
    }

    spinner.start(t("removing", { name: dir.label }))
    const err = await fs.rm(dir.path, { recursive: true, force: true }).catch((e) => e)
    if (err) {
      spinner.stop(t("removeError", { name: dir.label }), 1)
      errors.push(`${dir.label}: ${err.message}`)
      continue
    }
    spinner.stop(t("removed", { name: dir.label }))
  }

  if (targets.shellConfig) {
    spinner.start(t("cleaning"))
    const err = await cleanShellConfig(targets.shellConfig).catch((e) => e)
    if (err) {
      spinner.stop(t("cleanError"), 1)
      errors.push(t("cleanError") + " · " + err.message)
    } else {
      spinner.stop(t("cleaned"))
    }
  }

  if (method === "native" && targets.binary) {
    UI.empty()
    prompts.log.message(t("binaryHint"))
    prompts.log.info(`  rm "${targets.binary}"`)

    const binDir = path.dirname(targets.binary)
    if (path.resolve(binDir) === path.resolve(Global.Path.bin)) {
      prompts.log.info(`  rmdir "${binDir}" 2>/dev/null`)
    }
  }

  if (errors.length > 0) {
    UI.empty()
    process.exitCode = ExitCode.FAILURE
    prompts.log.warn(t("uninstallFailed"))
    for (const err of errors) {
      prompts.log.error(`  ${err}`)
    }
    return false
  }

  UI.empty()
  prompts.log.success(t("uninstalled"))
  return true
}

async function getShellConfigFile(): Promise<string | null> {
  const { Global } = await import("../../global")
  const { Filesystem } = await import("../../util/filesystem")
  const shell = path.basename(process.env.SHELL || "bash")
  const home = os.homedir()
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, ".config")

  const configFiles: Record<string, string[]> = {
    fish: [path.join(xdgConfig, "fish", "config.fish")],
    zsh: [
      path.join(home, ".zshrc"),
      path.join(home, ".zshenv"),
      path.join(xdgConfig, "zsh", ".zshrc"),
      path.join(xdgConfig, "zsh", ".zshenv"),
    ],
    bash: [
      path.join(home, ".bashrc"),
      path.join(home, ".bash_profile"),
      path.join(home, ".profile"),
      path.join(xdgConfig, "bash", ".bashrc"),
      path.join(xdgConfig, "bash", ".bash_profile"),
    ],
    ash: [path.join(home, ".ashrc"), path.join(home, ".profile")],
    sh: [path.join(home, ".profile")],
  }

  const candidates = configFiles[shell] || configFiles.bash

  for (const file of candidates) {
    const exists = await fs
      .access(file)
      .then(() => true)
      .catch(() => false)
    if (!exists) continue

    const content = await Filesystem.readText(file).catch(() => "")
    if (content.includes("# opencorvus") || content.includes(Global.Path.bin)) {
      return file
    }
  }

  return null
}

async function cleanShellConfig(file: string) {
  const { Global } = await import("../../global")
  const { Filesystem } = await import("../../util/filesystem")
  const content = await Filesystem.readText(file)
  const lines = content.split("\n")

  const filtered: string[] = []
  let skip = false

  for (const line of lines) {
    const trimmed = line.trim()

    if (trimmed === "# opencorvus") {
      skip = true
      continue
    }

    if (skip) {
      skip = false
      if (trimmed.includes(Global.Path.bin) || trimmed.includes("fish_add_path")) {
        continue
      }
    }

    if (
      (trimmed.startsWith("export PATH=") && trimmed.includes(Global.Path.bin)) ||
      (trimmed.startsWith("fish_add_path") && trimmed.includes(Global.Path.bin))
    ) {
      continue
    }

    filtered.push(line)
  }

  while (filtered.length > 0 && filtered[filtered.length - 1].trim() === "") {
    filtered.pop()
  }

  const output = filtered.join("\n") + "\n"
  await Filesystem.write(file, output)
}

async function getDirectorySize(dir: string): Promise<number> {
  let total = 0

  const walk = async (current: string) => {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])

    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      if (entry.isFile()) {
        const stat = await fs.stat(full).catch(() => null)
        if (stat) total += stat.size
      }
    }
  }

  await walk(dir)
  return total
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function shortenPath(p: string): string {
  const home = os.homedir()
  if (p.startsWith(home)) {
    return p.replace(home, "~")
  }
  return p
}
