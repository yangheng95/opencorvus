import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { Instance } from "@/project/instance"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const systemBash = path.join(process.env.SystemRoot ?? "C:/Windows", "System32/bash.exe")
const capability = process.platform === "win32"
  ? Bun.spawnSync([systemBash, "-c", "printf opencorvus-wsl-ready"], {
      env: sanitizeShellEnvironment(process.env), stdout: "pipe", stderr: "pipe", timeout: 30_000,
    })
  : undefined
const available = capability?.exitCode === 0 && capability.stdout.toString("utf8") === "opencorvus-wsl-ready"
if (process.platform === "win32") {
  console.log(JSON.stringify({ wslShellCapability: available ? "available" : "unavailable", exitCode: capability?.exitCode }))
}
const windowsTest = test.skipIf(!available)
const literal = String.raw`中文路径 C:\\资料\\复核.json; "双引号" '单引号' $HOME * ? {a,b} ~` + "\n末行\\"
const quoteShell = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'"

async function collect(handle: ProcessSupervisor.Handle, input?: string) {
  const stdout: Buffer[] = [],
    stderr: Buffer[] = []
  handle.stdout?.on("data", (chunk) => stdout.push(Buffer.from(chunk)))
  handle.stderr?.on("data", (chunk) => stderr.push(Buffer.from(chunk)))
  if (input !== undefined) handle.stdin!.end(input)
  try {
    const exit = await handle.exited
    await handle.settled
    return { exit, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), settled: true }
  } finally {
    await ProcessSupervisor.disposeAndWaitForExit(handle, "WSL source contract complete")
  }
}

for (const task of [false, true])
  for (const gated of [false, true])
    for (const size of ["short", "long", "empty"] as const) {
      windowsTest(
        `WSL ${task ? "Task" : "host"} ${gated ? "gated" : "direct"} preserves ${size} program scope`,
        async () => {
          await using project = await memoryProject()
          await Instance.provide({
            directory: project.path,
            fn: async () => {
              const identity = task
                ? {
                    taskID: await createEngineGitCheckpointTask({
                      projectPath: project.path,
                      title: "WSL program scope",
                    }),
                    cwd: project.path,
                  }
                : undefined
              const value = (size === "long" ? "x".repeat(12_000) : "") + literal
              const command =
                size === "empty"
                  ? ""
                  : `${gated ? "cat admission.txt; " : ""}value=${quoteShell(value)}; printf '%s\\n' "$BASH_EXECUTION_STRING"; printf '%s' "$value"`
              const options = {
                shell: systemBash,
                command,
                env: { ...process.env, WSL_UTF8: "1" },
                terminateChildrenOnRootExit: true,
                owner: "wsl-program-source",
              }
              let admissions = 0
              const admit = async (handle: ProcessSupervisor.Handle) => {
                expect(handle.pid).toBeGreaterThan(0)
                admissions++
                await fs.writeFile(path.join(project.path, "admission.txt"), "admitted\n")
              }
              const handle = identity
                ? gated
                  ? await ProcessSupervisor.spawnTaskShellGated(identity, options, admit)
                  : await ProcessSupervisor.spawnTaskShell(identity, options)
                : gated
                  ? await ProcessSupervisor.spawnHostShellGated({ ...options, cwd: project.path }, admit)
                  : await ProcessSupervisor.spawnHostShell({ ...options, cwd: project.path })
              const result = await collect(handle)
              expect({ exit: result.exit, stdout: result.stdout.toString("utf8"), settled: result.settled }).toEqual({
                exit: 0,
                stdout: size === "empty" ? "" : (gated ? "admitted\n" : "") + command + "\n" + value,
                settled: true,
              })
              expect(admissions).toBe(gated ? 1 : 0)
            },
          })
        },
        60_000,
      )
    }

windowsTest(
  "explicit WSL command argv preserves empty and quoted positional values",
  async () => {
    await using project = await memoryProject()
    const values = ["", "a b", "末尾\\", '"双引号"', "'单引号'", literal]
    const program = 'import json,sys; print(json.dumps(sys.argv[1:],ensure_ascii=False,separators=(",",":")),end="")'
    const handle = await ProcessSupervisor.spawnHostCommand({
      executable: systemBash,
      args: ["-c", `python3 -c ${quoteShell(program)} "$@"`, "positional-contract", ...values],
      cwd: project.path,
      env: sanitizeShellEnvironment(process.env),
      terminateChildrenOnRootExit: true,
      owner: "wsl-positional-contract",
    })
    const result = await collect(handle)
    expect({ exit: result.exit, stdout: result.stdout.toString("utf8"), settled: result.settled }).toEqual({
      exit: 0,
      stdout: JSON.stringify(values),
      settled: true,
    })
  },
  60_000,
)

windowsTest(
  "WSL shell stdin retains independent UTF-8 bytes",
  async () => {
    await using project = await memoryProject()
    const handle = await ProcessSupervisor.spawnHostShell({
      shell: systemBash,
      command: "cat",
      stdin: "pipe",
      cwd: project.path,
      env: sanitizeShellEnvironment(process.env),
      terminateChildrenOnRootExit: true,
      owner: "wsl-stdin-contract",
    })
    const result = await collect(handle, literal)
    expect({ exit: result.exit, stdout: result.stdout, settled: result.settled }).toEqual({
      exit: 0,
      stdout: Buffer.from(literal),
      settled: true,
    })
  },
  60_000,
)

for (const task of [false, true])
  windowsTest(
    `WSL ${task ? "Task gated" : "host direct"} retains the original nonzero exit and both streams`,
    async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const options = {
            shell: systemBash,
            command: "printf '正常输出'; printf '错误原文' >&2; exit 7",
            env: sanitizeShellEnvironment(process.env),
            terminateChildrenOnRootExit: true,
            owner: "wsl-exit-contract",
          }
          const handle = task
            ? await ProcessSupervisor.spawnTaskShellGated(
                {
                  taskID: await createEngineGitCheckpointTask({
                    projectPath: project.path,
                    title: "WSL exit contract",
                  }),
                  cwd: project.path,
                },
                options,
                async () => {},
              )
            : await ProcessSupervisor.spawnHostShell({ ...options, cwd: project.path })
          const result = await collect(handle)
          expect({
            exit: result.exit,
            stdout: result.stdout.toString("utf8"),
            stderrSuffix: result.stderr.toString("utf8").slice(-4),
            settled: result.settled,
          }).toEqual({ exit: 7, stdout: "正常输出", stderrSuffix: "错误原文", settled: true })
        },
      })
    },
    60_000,
  )

windowsTest(
  "text-shell UTF-8 defaults and explicit WSL UTF-16 diagnostics retain the same original content",
  async () => {
    await using project = await memoryProject()
    const results: Awaited<ReturnType<typeof collect>>[] = []
    for (const env of [
    sanitizeShellEnvironment({ ...process.env, WSL_UTF8: undefined }),
      sanitizeShellEnvironment(process.env, { WSL_UTF8: "0" }),
    ]) {
      results.push(
        await collect(
          await ProcessSupervisor.spawnHostShell({
            shell: systemBash,
            command: "printf 'body\\n'",
            cwd: project.path,
            env,
            terminateChildrenOnRootExit: true,
            owner: "wsl-diagnostic-contract",
          }),
        ),
      )
    }
    expect(results.map(({ exit, stdout, settled }) => ({ exit, stdout: stdout.toString("utf8"), settled }))).toEqual([
      { exit: 0, stdout: "body\n", settled: true },
      { exit: 0, stdout: "body\n", settled: true },
    ])
    expect(results[0].stderr.toString("utf8")).toBe(results[1].stderr.toString("utf16le"))
    expect(Buffer.from(results[0].stderr.toString("utf8"))).toEqual(results[0].stderr)
  },
  60_000,
)

windowsTest(
  "WSL admitted program remains owned across current and fresh runtime recovery",
  async () => {
    await using project = await memoryProject()
    const release = path.join(project.path, "release.flag")
    const program =
      'import pathlib,time; pathlib.Path("started.txt").write_text("running",encoding="utf-8");\nwhile not pathlib.Path("release.flag").exists(): time.sleep(0.01)\nprint("原程序完成",end="")'
    const handle = await ProcessSupervisor.spawnHostShellGated(
      {
        shell: systemBash,
        command: `python3 -c ${quoteShell(program)}`,
        cwd: project.path,
        env: sanitizeShellEnvironment(process.env),
        terminateChildrenOnRootExit: true,
        owner: "wsl-durable-contract",
      },
      async () => {},
    )
    const completion = collect(handle)
    void completion.catch(() => undefined)
    try {
      const deadline = Date.now() + 10_000
      for (;;) {
        try {
          if ((await fs.readFile(path.join(project.path, "started.txt"), "utf8")) === "running") break
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        }
        if (Date.now() >= deadline) throw new Error("WSL program did not publish its actual started receipt")
        await Bun.sleep(10)
      }
      expect(
        await ProcessSupervisor.recoverOrphanedWindowsRequests({
          currentOccurrenceID: currentRuntimeProcessOccurrence().occurrenceID,
        }),
      ).toMatchObject({ inspected: 1, retainedCurrent: 1 })
      const report = path.join(project.path, "fresh-runtime.json")
      const worker = await ProcessSupervisor.spawnHostCommand({
        executable: process.execPath,
        args: [
          "run",
          "--no-env-file",
          path.join(import.meta.dir, "fixture/windows-shell-recovery-worker.ts"),
          report,
        ],
        cwd: path.resolve(import.meta.dir, ".."),
        env: process.env,
        terminateChildrenOnRootExit: true,
        owner: "wsl-fresh-recovery-inspector",
      })
      const observed = await collect(worker)
      expect({ exit: observed.exit, stdout: observed.stdout.toString("utf8"), settled: observed.settled }).toEqual({
        exit: 0,
        stdout: "recovery-complete",
        settled: true,
      })
      const fresh = JSON.parse(await fs.readFile(report, "utf8"))
      expect(fresh.result).toMatchObject({ inspected: 2, retainedLive: 2 })
      expect(fresh.pid).toBe(worker.pid)
      await fs.writeFile(release, "release")
      const result = await completion
      expect({ exit: result.exit, stdout: result.stdout.toString("utf8"), settled: result.settled }).toEqual({
        exit: 0,
        stdout: "原程序完成",
        settled: true,
      })
    } finally {
      await fs.writeFile(release, "release")
      await ProcessSupervisor.disposeAndWaitForExit(handle, "WSL recovery review complete")
      await completion.catch(() => undefined)
    }
  },
  60_000,
)

windowsTest(
  "parallel WSL Tasks preserve each project's scope and admission",
  async () => {
    await using first = await memoryProject()
    await using second = await memoryProject()
    const results = await Promise.all(
      [first, second].map((project, index) =>
        Instance.provide({
          directory: project.path,
          fn: async () => {
            const taskID = await createEngineGitCheckpointTask({
              projectPath: project.path,
              title: `WSL project ${index}`,
            })
            const owner = `项目${index}\n`
            await fs.writeFile(path.join(project.path, "owner.txt"), owner)
            const command = `cat owner.txt; printf '%s\\n' "$BASH_EXECUTION_STRING"; printf '%s' ${quoteShell(literal)}`
            const options = {
              shell: systemBash,
              command,
              env: sanitizeShellEnvironment(process.env),
              terminateChildrenOnRootExit: true,
              owner: `wsl-project-${index}`,
            }
            const identity = { taskID, cwd: project.path }
            const handle =
              index === 0
                ? await ProcessSupervisor.spawnTaskShell(identity, options)
                : await ProcessSupervisor.spawnTaskShellGated(identity, options, async () => {
                    expect(await fs.readFile(path.join(project.path, "owner.txt"), "utf8")).toBe(owner)
                  })
            const result = await collect(handle)
            expect({ exit: result.exit, stdout: result.stdout.toString("utf8"), settled: result.settled }).toEqual({
              exit: 0,
              stdout: owner + command + "\n" + literal,
              settled: true,
            })
            return { taskID, projectID: Instance.project.id }
          },
        }),
      ),
    )
    expect(new Set(results.map((result) => result.taskID)).size).toBe(2)
    expect(new Set(results.map((result) => result.projectID)).size).toBe(2)
  },
  60_000,
)

windowsTest(
  "WSL shell executes oversized (>32KB) heredoc command with independent UTF-8 stdin",
  async () => {
    await using project = await memoryProject()
    const payload =
      Array.from({ length: 480 }, (_, index) => `wsl-${String(index).padStart(4, "0")}-${"z".repeat(72)}`).join("\n") +
      `\n${literal}`
    const command = [
      "cat > wsl-out.txt <<'OPENCORVUS_WSL_EOF'",
      payload,
      "OPENCORVUS_WSL_EOF",
      "cat",
    ].join("\n")
    expect(command.length).toBeGreaterThan(35_000)
    const handle = await ProcessSupervisor.spawnHostShell({
      shell: systemBash,
      command,
      stdin: "pipe",
      cwd: project.path,
      env: sanitizeShellEnvironment(process.env),
      terminateChildrenOnRootExit: true,
      owner: "wsl-oversized-shell-contract",
    })
    const result = await collect(handle, literal)
    expect({ exit: result.exit, stdout: result.stdout.toString("utf8"), settled: result.settled }).toEqual({
      exit: 0,
      stdout: literal,
      settled: true,
    })
    expect(await fs.readFile(path.join(project.path, "wsl-out.txt"), "utf8")).toBe(`${payload}\n`)
  },
  60_000,
)
