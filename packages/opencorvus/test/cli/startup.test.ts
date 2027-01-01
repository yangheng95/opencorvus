import {local,language} from "../../src/cli/interactive/i18n"
import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { VERSION } from "../../src/installation/version"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"

const packageRoot = path.resolve(import.meta.dir, "../..")

function isolatedCli() {
  const base = currentTestChildEnvironment({ NO_COLOR: "1" })
  const root = mkdtempSync(path.join(base.OPENCORVUS_TEST_PROCESS_ROOT!, "cli-"))
  const dbPath = path.join(root, "data", "opencorvus.db")
  const env = { ...base, OPENCORVUS_HOME: root }
  function run(args: string[], cwd = packageRoot) {
    const entry =
      cwd === packageRoot
        ? ["./src/index.ts"]
        : ["--tsconfig-override=" + path.join(packageRoot, "tsconfig.json"), path.join(packageRoot, "src/index.ts")]
    const start = performance.now()
    const child = Bun.spawnSync([process.execPath, ...entry, ...args], {
      cwd,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    })
    const elapsed = performance.now() - start
    return { exit: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString(), elapsed }
  }
  return { root, dbPath, run }
}

function databaseSnapshot(dbPath: string) {
  const db = new Database(dbPath, { readonly: true })
  try {
    return {
      bytes: readFileSync(dbPath),
      modified: statSync(dbPath, { bigint: true }).mtimeNs,
      schema: db.query("SELECT type, name, sql FROM sqlite_schema ORDER BY name").all(),
      records: db.query("SELECT value FROM startup_probe").all(),
    }
  } finally {
    db.close()
  }
}

for (const state of ["empty", "populated"]) {
  test(
    "parser preserves the " + state + " runtime and produces only the requested output",
    () => {
      const { root, dbPath, run } = isolatedCli()
      if (state === "populated") {
        mkdirSync(path.dirname(dbPath))
        const db = new Database(dbPath, { create: true })
        try {
          db.exec("CREATE TABLE startup_probe (value TEXT); INSERT INTO startup_probe VALUES ('preserve me')")
        } finally {
          db.close()
        }
      }
      const snapshot = () => ({
        files: readdirSync(root, { recursive: true }).sort(),
        database: state === "populated" ? databaseSnapshot(dbPath) : undefined,
      })
      const initial = snapshot()
      function invoke(args: string[], exit = 0, stderr = "") {
        const result = run(args)
        expect({ exit: result.exit, stderr: result.stderr.trim() }, args.join(" ")).toEqual({ exit, stderr })
        expect(snapshot()).toEqual(initial)
        return result
      }
      for (const arg of ["--help", "--version"]) {
        const cold = invoke([arg])
        const warm = invoke([arg])
        console.info(`CLI ${state} ${arg} cold=${cold.elapsed.toFixed(1)}ms warm=${warm.elapsed.toFixed(1)}ms`)
        expect(warm.stdout).toBe(cold.stdout)
        if (arg === "--version") expect(cold.stdout.trim()).toBe(VERSION)
        else
          expect(cold.stdout).toMatch(language()==="zh-CN"? /^OpenCorvus\r?\n\r?\n用法：opencorvus / :
            /^OpenCorvus\r?\n\r?\nUsage: opencorvus \[prompt\.\.\] \[options\]\r?\n +opencorvus <command> \[options\]/,
          )
      }
      expect(invoke(["run", "--help"]).stdout).toContain("opencorvus run [message..]")
      expect(invoke(["completion"]).stdout).toContain("--get-yargs-completions")
      expect(invoke(["--invalid"], 1, local("Unknown argument: invalid", "无法识别的选项：invalid")).stdout).toBe("")
      expect(invoke(["ask", "--model="], 1, local("--model requires one non-empty value", "--model 需要一个非空值")).stdout).toBe("")
      expect(JSON.parse(invoke(["ask", "--file=", "--format=json"], 1).stdout)).toMatchObject({
        type: "error",
        error: { data: { message: local("--file requires a path", "--file 需要路径") } },
      })
      const bad = invoke(["run", "Review.", "--file=", "--format", "json"], 1)
      expect(JSON.parse(bad.stdout)).toMatchObject({
        type: "error",
        error: { data: { message: local("--file requires a path", "--file 需要路径") } },
      })
      const session = invoke(["run", "--format=json", "--session="], 1)
      expect(JSON.parse(session.stdout)).toMatchObject({
        type: "error",
        error: { name: "TypeError", data: { message: local("Invalid --session: Invalid canonical session identifier", "无效的 --session：会话标识格式无效") } },
      })
    },
    60_000,
  )
}

test("sandbox delegates its help and JSON policy inspection to the external command", () => {
  const { run, root } = isolatedCli()
  const workspace = mkdtempSync(path.join(path.dirname(root), "sandbox-"))
  const help = run(["sandbox", "--help"], workspace)
  expect(help.exit, help.stderr).toBe(0)
  expect(help.stdout).toContain("opencorvus sandbox check")
  const check = run(["sandbox", "check", "--json"], workspace)
  expect(check.exit, check.stderr).toBe(0)
  expect(JSON.parse(check.stdout)).toMatchObject({
    platform: process.platform,
    backend: expect.any(String),
    policy: { workspaceRoot: workspace },
  })
}, 60_000)

test("CLI compilation preserves ESM and embeds the launcher and workers as bytecode", async () => {
  const { artifactBundleOptions } = await import("../../script/build-artifact")
  const bundle = artifactBundleOptions("cli")
  expect(bundle).toMatchObject({ format: "esm", bytecode: true })
  expect(bundle.entrypoints).toEqual([
    "./src/launcher.ts",
    "./src/tool/run-script-worker.ts",
    "./src/util/which-worker.ts",
    "./src/browser-preview/visual/compare-worker.ts",
    "./src/task-artifact/digest-worker.ts",
  ])
})

test("activation logs only the selected command and flag names", () => {
  const { run, root, dbPath } = isolatedCli()
  const result = run(["--print-logs", "run", "private prompt", "--format=json", "--dir", path.join(root, "missing")])
  expect(result.exit, result.stderr).toBe(1)
  expect(statSync(path.dirname(dbPath)).isDirectory()).toBe(true)
  const records = result.stderr
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
  const startup = records.find((record) => record.message === "opencorvus")
  expect(startup.data).toEqual({ version: VERSION, command: "run", flags: ["print-logs", "format", "dir"] })
}, 45_000)

test("models reports an unknown provider as a command failure", () => {
  const { run, root } = isolatedCli()
  const workspace = mkdtempSync(path.join(path.dirname(root), "models-"))
  const result = run(["models", "cli-missing-test-provider"], workspace)
  expect(result.exit, result.stderr).toBe(1)
  expect(result.stderr).toContain("Provider not found: cli-missing-test-provider")
}, 45_000)
