import type { Argv } from "yargs"
import { commands } from "../command-info"
import { cmd } from "./cmd"
import { targetOptions } from "./run"

export const ConfigCommand = cmd({
  ...commands.config,
  builder: (parser: Argv) =>
    parser
      .positional("action", {
        type: "string",
        choices: ["show", "get", "set", "unset", "path", "edit", "validate"] as const,
        default: "show",
      })
      .positional("key", { type: "string" })
      .positional("value", { type: "string" })
      .options({
        global: { type: "boolean" },
        project: { type: "boolean" },
        json: { type: "boolean" },
        dir: targetOptions.dir,
      })
      .conflicts("global", "project")
      .check((args) => {
        if (["get", "set", "unset"].includes(args.action) && !args.key) throw new Error("Supply a configuration key")
        if (args.action === "set" && args.value === undefined) throw new Error("Supply a value")
        if (args.key?.split(".").some((s) => !s || ["__proto__", "prototype", "constructor"].includes(s)))
          throw new Error("Invalid configuration path")
        return true
      }),
  handler: async (args) => {
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    const { ProviderError } = await import("../../provider/error")
    const { resolve } = await import("node:path")
    const { sanitize } = await import("../terminal/markdown")
    const output = (value: unknown) => {
      process.stdout.write(
        (!args.json && typeof value === "string" ? sanitize(value) : JSON.stringify(value ?? null, null, 2)) + "\n",
      )
    }
    try {
      await Instance.provideProjectIdentity({
        directory: resolve(args.dir ?? "."),
        fn: async () => {
          const file = args.global ? Config.globalConfigFile() : Config.projectConfigFile()
          if (args.action === "path") return output(file)
          const keys = args.key?.split(".") ?? []
          if (args.action === "edit") {
            const editor = process.env.VISUAL || process.env.EDITOR
            if (!editor) throw new Error("Set VISUAL or EDITOR to edit configuration")
            const { mkdir } = await import("node:fs/promises")
            const { dirname } = await import("node:path")
            const { spawn } = await import("node:child_process")
            const { splitMcpCommand } = await import("./mcp")
            const [exe, ...params] = splitMcpCommand(editor)
            await mkdir(dirname(file), { recursive: true })
            await new Promise<void>((done, fail) => {
              const child = spawn(exe!, [...params, file], { stdio: "inherit" })
              child.once("error", fail)
              child.once("exit", (code) => (code === 0 ? done() : fail(new Error("Editor exited with code " + code))))
            })
          }
          if (args.action === "set" || args.action === "unset") {
            let value: unknown = null
            if (args.action === "set") {
              try {
                value = JSON.parse(args.value!)
              } catch {
                value = args.value
              }
            }
            const patch = keys.reduceRight<unknown>((child, key) => ({ [key]: child }), value) as Record<
              string,
              unknown
            >
            if (args.global) await (await import("../../config/update-global")).updateGlobalConfigPatch(patch)
            else await Config.updateProjectPatch(patch)
            return output({ path: file, key: args.key, action: args.action })
          }
          const config = args.global ? await Config.getGlobal() : await Config.get()
          if (args.action === "validate" || args.action === "edit") {
            const { validateConfigCandidate } = await import("../../config/candidate-validation")
            await validateConfigCandidate({
              config,
              root: "config",
              projectDirectory: Instance.project.worktree,
              projectOwnedCapabilities: !args.global,
              providerScope: args.global ? "global" : "project",
            })
            return output({ valid: true, path: file })
          }
          const data = args.project ? await Config.getProject() : config
          // Redact the complete tree before selecting a leaf so get cannot expose
          // a secret by discarding its parent key.
          const safe = JSON.parse(
            JSON.stringify(ProviderError.redactSensitiveProviderValue(data), (key, value) =>
              /secret|token|password|key$|authorization|credential|cookie/i.test(key) ? "<redacted>" : value,
            ),
          )
          output(keys.reduce((value, key) => (value && Object.hasOwn(value, key) ? value[key] : null), safe))
        },
      })
    } catch (error) {
      const { FormatError } = await import("../error")
      const message = ProviderError.redactSensitiveProviderText(
        FormatError(error) ?? (error instanceof Error ? error.message : "Configuration error"),
      )
      process.stderr.write((args.json ? JSON.stringify({ valid: false, error: message }) : sanitize(message)) + "\n")
      process.exitCode = 1
    }
  },
})
