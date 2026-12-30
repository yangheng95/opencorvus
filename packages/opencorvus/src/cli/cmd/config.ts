import "@/application/composition"
import { LocalEnvironment } from "../../config/schema"
import type { Argv } from "yargs"
import { local } from "../interactive/i18n"
import { runErrorObject, writeRunError } from "../run-error"
import { commands } from "../command-info"
import { cmd } from "./cmd"
import {
  assertNoAmbiguousDottedKey,
  buildConfigPatch,
  hasConfigPath,
  parseConfigPath,
  readConfigPath,
  resolveConfigPathKey,
} from "../config-path"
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
      .check((args) => {
        if (args.global && args.project) {
          throw new Error(local("Arguments global and project are mutually exclusive", "参数 global 和 project 不能同时启用"))
        }
        if (args.global && args.dir !== undefined) {
          throw new Error(local("Arguments global and dir are mutually exclusive", "参数 global 和 dir 不能同时启用"))
        }
        const extra = args._.slice(1)
        if (extra.length > 0) {
          throw new Error(local(`Unexpected extra argument: ${String(extra[0])}`, `多余的参数：${String(extra[0])}`))
        }
        if (["path", "validate", "edit"].includes(args.action) && (args.key !== undefined || args.value !== undefined)) {
          throw new Error(local(`config ${args.action} does not accept positional arguments`, `config ${args.action} 不接受位置参数`))
        }
        if (["show", "get", "unset"].includes(args.action) && args.value !== undefined) {
          throw new Error(local(`config ${args.action} accepts at most one key argument`, `config ${args.action} 最多接受一个键参数`))
        }
        if (["get", "set", "unset"].includes(args.action) && !args.key)
          throw new Error(local("Supply a configuration key", "请提供配置键"))
        if (args.action === "set" && args.value === undefined) throw new Error(local("Supply a value", "请提供配置值"))
        if (args.key !== undefined) parseConfigPath(args.key)
        return true
      }),
  handler: async (args) => {
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    const { ProviderError } = await import("../../provider/error")
    const { configForDisplay } = await import("../config-display")
    const { resolve } = await import("node:path")
    const { sanitize } = await import("../terminal/markdown")
    const output = (value: unknown) => {
      process.stdout.write(
        (!args.json && typeof value === "string" ? sanitize(value) : JSON.stringify(value ?? null, null, 2)) + "\n",
      )
    }
    const scope = args.global ? "global" : args.project ? "project" : "effective"
    let configPath: string | null = null
    const runConfigAction = async () => {
      const file = args.global ? Config.globalConfigFile() : Config.projectConfigFile()
      configPath = args.global || args.project ? file : null
      if (args.action === "path") return output(file)
      const parsedPath = args.key !== undefined ? parseConfigPath(args.key) : undefined
      if (args.action === "edit") {
        const editor = process.env.VISUAL || process.env.EDITOR
        if (!editor)
          throw new Error(local("Set VISUAL or EDITOR to edit configuration", "请先设置 VISUAL 或 EDITOR"))
        const { mkdir } = await import("node:fs/promises")
        const { dirname } = await import("node:path")
        const { spawn } = await import("node:child_process")
        const { splitCommandArgs } = await import("../argv")
        const [exe, ...params] = splitCommandArgs(editor)
        await mkdir(dirname(file), { recursive: true })
        await new Promise<void>((done, fail) => {
          const child = spawn(exe!, [...params, file], {
            stdio: args.json ? ["inherit", 2, "inherit"] : "inherit",
          })
          child.once("error", fail)
          child.once("exit", (code) =>
            code === 0 ? done() : fail(new Error(local("Editor exited with code ", "编辑器退出码 ") + code)),
          )
        })
      }
      if (args.action === "set" || args.action === "unset") {
        const targetPath = parsedPath!
        let value: unknown = null
        if (args.action === "set") {
          try {
            value = JSON.parse(args.value!)
          } catch {
            value = args.value
          }
        }
        const isDeletion = args.action === "unset" || value === null
        const resolveMutationPatch = (source: Record<string, unknown>) => {
          assertNoAmbiguousDottedKey(source, targetPath)
          if (isDeletion && !hasConfigPath(source, targetPath)) {
            return {}
          }
          const effectivePath = isDeletion ? resolveConfigPathKey(source, targetPath) : targetPath
          return buildConfigPatch(effectivePath, value)
        }
        if (args.global) {
          const { assertGlobalConfigFile } = await import("../../config/global")
          const { loadSourceSnapshot, readSourceSnapshot } = await import("../../config/generation")
          const { updateGlobalConfigPatchAtomic } = await import("../../config/update-global")
          if (isDeletion) {
            const globalFile = await assertGlobalConfigFile()
            const snapshot = await loadSourceSnapshot(await readSourceSnapshot(globalFile), {
              persistMigrations: false,
            })
            const preview = resolveMutationPatch(snapshot.config as Record<string, unknown>)
            if (Object.keys(preview).length > 0) {
              await updateGlobalConfigPatchAtomic((_currentGlobal, currentWritable) =>
                resolveMutationPatch(currentWritable as Record<string, unknown>),
              )
            }
          } else {
            await updateGlobalConfigPatchAtomic((_currentGlobal, currentWritable) =>
              resolveMutationPatch(currentWritable as Record<string, unknown>),
            )
          }
        } else {
          Config.assertProjectConfigWritable()
          const firstKey = targetPath.segments[0]?.key
          if (firstKey === "local_environment") {
            const currentProject = await Config.getProject()
            const patch = resolveMutationPatch(currentProject as Record<string, unknown>)
            if (Object.keys(patch).length > 0) {
              const expectedLocalEnvironment =
                LocalEnvironment.optional().parse(currentProject.local_environment) ?? null
              await Config.updateProjectPatch(patch, undefined, expectedLocalEnvironment)
            }
          } else if (isDeletion) {
            const currentProject = await Config.getProject()
            const preview = resolveMutationPatch(currentProject as Record<string, unknown>)
            if (Object.keys(preview).length > 0) {
              await Config.updateProjectPatchAtomic((latestProject) =>
                resolveMutationPatch(latestProject as Record<string, unknown>),
              )
            }
          } else {
            await Config.updateProjectPatchAtomic((currentProject) =>
              resolveMutationPatch(currentProject as Record<string, unknown>),
            )
          }
        }
        return output({ path: file, key: args.key, action: args.action })
      }
      const config = args.global
        ? await Config.getGlobal()
        : args.project
          ? await Config.getProject()
          : await Config.get()
      if (args.action === "validate" || args.action === "edit") {
        const { validateConfigCandidate } = await import("../../config/candidate-validation")
        let candidate: ReturnType<typeof Config.Info.parse>
        if (args.project) {
          const { assertProjectOwnedConfigSource } = await import("../../config/schema")
          const { resolveProjectCandidate } = await import("../../config/read")
          assertProjectOwnedConfigSource(config, file, { projectOwnedSource: "project" })
          candidate = await resolveProjectCandidate(config)
        } else {
          candidate = Config.Info.parse(config)
        }
        await validateConfigCandidate({
          config: candidate,
          root: "config",
          ...(args.global ? {} : { projectDirectory: Instance.project.worktree }),
          projectOwnedCapabilities: !args.global,
          providerScope: args.global ? "global" : "project",
        })
        return output({ valid: true, scope, path: configPath })
      }
      const data = config
      // Redact the complete tree before selecting a leaf so get cannot expose
      // a secret by discarding its parent key.
      const safe = configForDisplay(data)
      if (!parsedPath) return output(safe)
      assertNoAmbiguousDottedKey(safe, parsedPath)
      output(readConfigPath(safe, parsedPath))
    }
    try {
      if (args.global) {
        const { Global } = await import("../../global")
        await Global.bootstrap()
        await runConfigAction()
      } else {
        await Instance.provideProjectIdentity({
          directory: resolve(args.dir ?? "."),
          persistRegistration: false,
          fn: runConfigAction,
        })
      }
    } catch (error) {
      const { FormatError } = await import("../error")
      const message = ProviderError.redactSensitiveProviderText(
        FormatError(error) ?? (error instanceof Error ? error.message : local("Configuration error", "配置错误")),
      )
      const { name, data } = runErrorObject(error)
      if (args.json && args.action === "validate") {
        const sourceIssues = error && typeof error === "object" && "issues" in error ? error.issues : data.issues
        const issues = Array.isArray(sourceIssues)
          ? sourceIssues.map(({ code, path, message }) => ({
              code,
              path,
              message: ProviderError.redactSensitiveProviderText(String(message)),
            }))
          : []
        output({
          valid: false,
          scope,
          path: typeof data.path === "string" ? data.path : configPath,
          name,
          error: message,
          issues,
        })
      } else if (args.json) {
        const redactedData = Object.fromEntries(
          Object.entries(data).map(([key, value]) => [
            key,
            typeof value === "string" ? ProviderError.redactSensitiveProviderText(value) : value,
          ]),
        )
        writeRunError({ name, data: { ...redactedData, message } })
      } else {
        process.stderr.write(sanitize(message) + "\n")
      }
      process.exitCode = 1
    }
  },
})
