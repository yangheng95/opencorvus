import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { Database } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding, insertTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const windowsTest = test.skipIf(process.platform !== "win32")
const literal = String.raw`中文路径 C:\\资料\\复核.json; "双引号" '单引号' $HOME * ? {a,b} ~` + "\n末行\\"
const quoteShell = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'"

async function nativeTask(directory: string) {
  const taskID = Identifier.ascending("task")
  const session = await Session.create({ kind: "assistant", title: "Exact shell arguments" })
  const now = Date.now()
  const payload = await prepareTaskProcessBinding({
    mode: "native",
    taskID,
    projectID: Instance.project.id,
    rootDirectory: directory,
    packageRevisionSHA256: "a".repeat(64),
    timeCreated: now,
  })
  Database.transaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: session.id,
        source: "test",
        product_pillar: "work",
        title: "Exact shell arguments",
        request: "Preserve complete argv",
        priority: "normal",
        time_created: now,
        time_updated: now,
      })
      .run()
    insertTaskProcessBinding({ db, payload })
  })
  return { taskID, cwd: directory }
}

async function collect(handle: ProcessSupervisor.Handle, input?: string) {
  const stdout: Buffer[] = [],
    stderr: Buffer[] = []
  handle.stdout?.on("data", (chunk) => stdout.push(Buffer.from(chunk)))
  handle.stderr?.on("data", (chunk) => stderr.push(Buffer.from(chunk)))
  if (input !== undefined) handle.stdin!.end(input)
  try {
    const exit = await handle.exited
    await handle.settled
    return {
      exit,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
      settled: true,
    }
  } finally {
    await ProcessSupervisor.disposeAndWaitForExit(handle, "exact shell argument contract complete")
  }
}

for (const task of [false, true])
  for (const gated of [false, true])
    for (const large of [false, true]) {
      windowsTest(
        `real ${task ? "Task" : "host"} ${gated ? "gated" : "direct"} shell preserves ${large ? "large" : "mixed"} literal argv`,
        async () => {
          await using project = await memoryProject()
          await Instance.provide({
            directory: project.path,
            fn: async () => {
              const identity = task ? await nativeTask(project.path) : undefined
              const value = (large ? "x".repeat(12_000) : "") + literal
              const program = gated
                ? 'import pathlib,sys; sys.stdout.buffer.write(pathlib.Path("admission.txt").read_bytes()+sys.argv[1].encode("utf-8"))'
                : 'import sys; sys.stdout.buffer.write(sys.argv[1].encode("utf-8"))'
              const options = {
                shell: Shell.acceptable(),
                command: `python -c ${quoteShell(program)} ${quoteShell(value)}`,
                env: { ...process.env, PYTHONUTF8: "1" },
                terminateChildrenOnRootExit: true,
                owner: "exact-shell-argv",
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
              expect(await collect(handle)).toEqual({
                exit: 0,
                stdout: (gated ? "admitted\n" : "") + value,
                stderr: "",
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
  "the real shell expands its original variables and file globs",
  async () => {
    await using project = await memoryProject()
    await fs.writeFile(path.join(project.path, "a.txt"), "a")
    await fs.writeFile(path.join(project.path, "b.txt"), "b")
    const handle = await ProcessSupervisor.spawnHostShell({
      shell: Shell.acceptable(),
      cwd: project.path,
      env: { ...process.env, PROJECT_SOURCE: "项目原值" },
      command: 'printf "%s\\n" "$PROJECT_SOURCE"; printf "%s\\n" *.txt',
      terminateChildrenOnRootExit: true,
      owner: "shell-expansion-contract",
    })
    expect(await collect(handle)).toEqual({ exit: 0, stdout: "项目原值\na.txt\nb.txt\n", stderr: "", settled: true })
  },
  60_000,
)

windowsTest(
  "shell stdin retains exact independent UTF-8 input",
  async () => {
    await using project = await memoryProject()
    const value = literal + "\nstdin原文"
    const handle = await ProcessSupervisor.spawnHostShell({
      shell: Shell.acceptable(),
      cwd: project.path,
      stdin: "pipe",
      command: "python -c 'import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())'",
      terminateChildrenOnRootExit: true,
      owner: "shell-stdin-contract",
    })
    expect(await collect(handle, value)).toEqual({ exit: 0, stdout: value, stderr: "", settled: true })
  },
  60_000,
)

for (const gated of [false, true])
  for (const kind of ["cmd", "powershell"] as const) {
    windowsTest(
      `real ${kind} ${gated ? "gated" : "direct"} shell uses its own argument protocol`,
      async () => {
        await using project = await memoryProject()
        const value = String.raw`C:\\reports\\checked.json`
        const shell =
          kind === "cmd"
            ? path.join(process.env.SystemRoot!, "System32/cmd.exe")
            : path.join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe")
        const command = kind === "cmd" ? `echo ${value}` : `[Console]::Write('${value}')`
        const options = {
          command,
          shell,
          cwd: project.path,
          terminateChildrenOnRootExit: true,
          owner: "microsoft-shell-contract",
        }
        const handle = gated
          ? await ProcessSupervisor.spawnHostShellGated(options, async () => {})
          : await ProcessSupervisor.spawnHostShell(options)
        expect(await collect(handle)).toEqual({
          exit: 0,
          stdout: value + (kind === "cmd" ? "\r\n" : ""),
          stderr: "",
          settled: true,
        })
      },
      60_000,
    )
  }

windowsTest(
  "native command argv retains the exact Microsoft-runtime value",
  async () => {
    await using project = await memoryProject()
    const handle = await ProcessSupervisor.spawnHostCommand({
      executable: process.execPath,
      args: ["-e", "process.stdout.write(process.argv[1])", literal],
      cwd: project.path,
      terminateChildrenOnRootExit: true,
      owner: "native-command-argv-contract",
    })
    expect(await collect(handle)).toEqual({ exit: 0, stdout: literal, stderr: "", settled: true })
  },
  60_000,
)

windowsTest(
  "an explicit MSYS shell command retains literal executable argv",
  async () => {
    await using project = await memoryProject()
    const program = 'import sys; sys.stdout.buffer.write(sys.argv[1].encode("utf-8"))'
    const handle = await ProcessSupervisor.spawnHostCommand({
      executable: Shell.acceptable(),
      args: ["-c", `python -c ${quoteShell(program)} ${quoteShell(literal)}`],
      cwd: project.path,
      terminateChildrenOnRootExit: true,
      owner: "msys-command-argv-contract",
    })
    expect(await collect(handle)).toEqual({ exit: 0, stdout: literal, stderr: "", settled: true })
  },
  60_000,
)

windowsTest(
  "a PATH-selected MSYS bash uses the same literal argument boundary",
  async () => {
    await using project = await memoryProject()
    const environment = sanitizeShellEnvironment(process.env, {
      Path: path.dirname(Shell.acceptable()) + path.delimiter + (process.env.Path ?? process.env.PATH ?? ""),
    })
    const handle = await ProcessSupervisor.spawnHostShell({
      shell: "bash",
      cwd: project.path,
      env: environment,
      command: `printf '%s' ${quoteShell(literal)}`,
      terminateChildrenOnRootExit: true,
      owner: "path-shell-contract",
    })
    expect(await collect(handle)).toEqual({ exit: 0, stdout: literal, stderr: "", settled: true })
  },
  60_000,
)

windowsTest(
  "parallel native Tasks retain each project's original command and admission",
  async () => {
    await using first = await memoryProject()
    await using second = await memoryProject()
    const projects = [first, second]
    const results = await Promise.all(
      projects.map((project, index) =>
        Instance.provide({
          directory: project.path,
          fn: async () => {
            const identity = await nativeTask(project.path)
            const owner = `project-${index}\n`
            await fs.writeFile(path.join(project.path, "owner.txt"), owner)
            const program =
              'import pathlib,sys; sys.stdout.buffer.write(pathlib.Path("owner.txt").read_bytes()+sys.argv[1].encode("utf-8"))'
            const options = {
              shell: Shell.acceptable(),
              command: `python -c ${quoteShell(program)} ${quoteShell(literal)}`,
              env: { ...process.env, PYTHONUTF8: "1" },
              terminateChildrenOnRootExit: true,
              owner: `parallel-project-${index}`,
            }
            const handle =
              index === 0
                ? await ProcessSupervisor.spawnTaskShell(identity, options)
                : await ProcessSupervisor.spawnTaskShellGated(identity, options, async () => {
                    await fs.writeFile(path.join(project.path, "owner.txt"), owner + "admitted\n")
                  })
            return { taskID: identity.taskID, projectID: Instance.project.id, output: await collect(handle) }
          },
        }),
      ),
    )
    expect(results.map((result) => result.output)).toEqual([
      { exit: 0, stdout: "project-0\n" + literal, stderr: "", settled: true },
      { exit: 0, stdout: "project-1\nadmitted\n" + literal, stderr: "", settled: true },
    ])
    expect(new Set(results.map((result) => result.taskID)).size).toBe(2)
    expect(new Set(results.map((result) => result.projectID)).size).toBe(2)
  },
  60_000,
)

windowsTest(
  "explicit MSYS shell argv preserves empty and quoted positional values",
  async () => {
    await using project = await memoryProject()
    const values = ["", "a b", "末尾\\", '"双引号"', "'单引号'"]
    const program =
      'import json,sys; sys.stdout.buffer.write(json.dumps(sys.argv[1:],ensure_ascii=False,separators=(",",":")).encode("utf-8"))'
    const handle = await ProcessSupervisor.spawnHostCommand({
      executable: Shell.acceptable(),
      args: ["-c", `python -c ${quoteShell(program)} "$@"`, "positional-contract", ...values],
      cwd: project.path,
      terminateChildrenOnRootExit: true,
      owner: "msys-positional-contract",
    })
    expect(await collect(handle)).toEqual({ exit: 0, stdout: JSON.stringify(values), stderr: "", settled: true })
  },
  60_000,
)

windowsTest(
  "current and fresh runtimes retain a real admitted gated shell until its original completion",
  async () => {
    await using project = await memoryProject()
    const release = path.join(project.path, "release.flag")
    const program =
      'import pathlib,time,sys; pathlib.Path("started.txt").write_text("running",encoding="utf-8");\nwhile not pathlib.Path("release.flag").exists(): time.sleep(0.01)\nsys.stdout.buffer.write(sys.argv[1].encode("utf-8"))'
    const handle = await ProcessSupervisor.spawnHostShellGated(
      {
        shell: Shell.acceptable(),
        cwd: project.path,
        command: `python -c ${quoteShell(program)} ${quoteShell(literal)}`,
        terminateChildrenOnRootExit: true,
        owner: "durable-gated-shell-contract",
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
        if (Date.now() >= deadline) throw new Error("Admitted real shell did not publish its started receipt")
        await Bun.sleep(10)
      }
      const occurrence = currentRuntimeProcessOccurrence()
      expect(
        await ProcessSupervisor.recoverOrphanedWindowsRequests({ currentOccurrenceID: occurrence.occurrenceID }),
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
        owner: "fresh-recovery-inspector",
      })
      expect(await collect(worker)).toEqual({ exit: 0, stdout: "recovery-complete", stderr: "", settled: true })
      const observed = JSON.parse(await fs.readFile(report, "utf8"))
      expect(observed.result).toMatchObject({ inspected: 2, retainedLive: 2 })
      expect(observed.pid).toBe(worker.pid)
      await fs.writeFile(release, "release")
      expect(await completion).toEqual({ exit: 0, stdout: literal, stderr: "", settled: true })
    } finally {
      await fs.writeFile(release, "release")
      await ProcessSupervisor.disposeAndWaitForExit(handle, "durable gated request review complete")
      await completion.catch(() => undefined)
    }
  },
  60_000,
)

for (const task of [false, true])
  for (const gated of [false, true]) {
    windowsTest(
      `real ${task ? "Task" : "host"} ${gated ? "gated" : "direct"} shell executes oversized (>32KB) heredoc command cleanly`,
      async () => {
        await using project = await memoryProject()
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            const identity = task ? await nativeTask(project.path) : undefined
            const payload =
              Array.from({ length: 520 }, (_, index) => `line-${String(index).padStart(4, "0")}: ${"数据payload_".repeat(6)}`).join(
                "\n",
              ) + `\n${literal}`
            const command = [
              ...(gated ? ["cat admission.txt"] : []),
              "mkdir -p out",
              "cat > out/manuscript.txt <<'OPENCORVUS_EOF'",
              payload,
              "OPENCORVUS_EOF",
              "printf 'written:%s\\n' \"$(wc -c < out/manuscript.txt | tr -d ' ')\"",
            ].join("\n")
            expect(command.length).toBeGreaterThan(35_000)
            const options = {
              shell: Shell.acceptable(),
              command,
              env: { ...process.env, PYTHONUTF8: "1" },
              terminateChildrenOnRootExit: true,
              owner: "oversized-shell-heredoc-contract",
            }
            const admit = async () => {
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
            const expectedBytes = Buffer.byteLength(`${payload}\n`, "utf8")
            expect(result).toEqual({
              exit: 0,
              stdout: `${gated ? "admitted\n" : ""}written:${expectedBytes}\n`,
              stderr: "",
              settled: true,
            })
            expect(await fs.readFile(path.join(project.path, "out/manuscript.txt"), "utf8")).toBe(`${payload}\n`)
          },
        })
      },
      60_000,
    )
  }

windowsTest(
  "oversized (>32KB) shell command preserves independent UTF-8 stdin and nonzero exit code",
  async () => {
    await using project = await memoryProject()
    const padding = Array.from({ length: 450 }, (_, index) => `# comment-${index}-${"x".repeat(80)}`).join("\n")
    const command = `${padding}\npython -c 'import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())'\nexit 7`
    expect(command.length).toBeGreaterThan(35_000)
    const handle = await ProcessSupervisor.spawnHostShell({
      shell: Shell.acceptable(),
      cwd: project.path,
      stdin: "pipe",
      command,
      terminateChildrenOnRootExit: true,
      owner: "oversized-shell-stdin-contract",
    })
    expect(await collect(handle, literal)).toEqual({
      exit: 7,
      stdout: literal,
      stderr: "",
      settled: true,
    })
  },
  60_000,
)

for (const sandboxProfile of [undefined, "low_integrity_read_only"] as const) {
  windowsTest(
    `oversized (>32KB) PowerShell command executes exact UTF-8 output (${sandboxProfile ?? "unsandboxed"})`,
    async () => {
      await using project = await memoryProject()
      const padding = Array.from({ length: 450 }, (_, index) => `# pwsh-${index}-${"y".repeat(80)}`).join("\n")
      const expected = "中文PowerShell输出-OK"
      const command = `${padding}\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n[Console]::Write('${expected}')`
      expect(command.length).toBeGreaterThan(35_000)
      const handle = await ProcessSupervisor.spawnHostShell({
        shell: path.join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe"),
        cwd: project.path,
        command,
        terminateChildrenOnRootExit: true,
        ...(sandboxProfile ? { windowsSandboxProfile: sandboxProfile } : {}),
        owner: "oversized-powershell-contract",
      })
      expect(await collect(handle)).toEqual({
        exit: 0,
        stdout: expected,
        stderr: "",
        settled: true,
      })
    },
    60_000,
  )
}

windowsTest(
  "oversized (>32KB) cmd.exe multiline script executes cleanly",
  async () => {
    await using project = await memoryProject()
    const padding = Array.from({ length: 450 }, (_, index) => `rem line-${index}-${"z".repeat(80)}`).join("\n")
    const command = `${padding}\necho cmd-oversized-ok`
    expect(command.length).toBeGreaterThan(35_000)
    const handle = await ProcessSupervisor.spawnHostShell({
      shell: path.join(process.env.SystemRoot!, "System32/cmd.exe"),
      cwd: project.path,
      command,
      terminateChildrenOnRootExit: true,
      owner: "oversized-cmd-contract",
    })
    expect(await collect(handle)).toEqual({
      exit: 0,
      stdout: "cmd-oversized-ok\r\n",
      stderr: "",
      settled: true,
    })
  },
  60_000,
)

test("summarizeCommandForDiagnostic preserves short commands and compacts long multiline commands", () => {
  expect(ProcessSupervisor.summarizeCommandForDiagnostic("echo hello")).toBe("echo hello")
  const huge = `mkdir -p artifacts\ncat > out.txt <<'EOF'\n${"a".repeat(35_000)}\nEOF`
  const summary = ProcessSupervisor.summarizeCommandForDiagnostic(huge)
  expect(summary.startsWith("mkdir -p artifacts cat > out.txt <<'EOF' aaaa")).toBe(true)
  expect(summary.endsWith(`... (${huge.length} chars)`)).toBe(true)
  expect(summary.length).toBeLessThan(260)
})
