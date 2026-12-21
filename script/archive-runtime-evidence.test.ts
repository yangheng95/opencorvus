import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import { createServer } from "node:net"
import { once } from "node:events"
import path from "node:path"
import { spawnSync } from "node:child_process"

const script = path.join(import.meta.dir, "archive-runtime-evidence.ts")
const bytes = Buffer.from([0, 255, 13, 10, 195, 169, 0, 128])
let qualificationRoot: string | undefined

async function retainQualification(output: string, name: string) {
  const parent = process.env.ARCHIVE_QUALIFICATION_PARENT
  if (!parent) return
  if (
    !process.env.GITHUB_OUTPUT ||
    !process.env.RUNNER_TEMP ||
    (await fs.realpath(parent)) !== (await fs.realpath(process.env.RUNNER_TEMP))
  )
    throw new Error("Archive qualification requires the current runner's explicit temporary parent and step output")
  qualificationRoot ??= await fs.mkdtemp(path.join(parent, "opencorvus-ci-archive-qualification-"))
  await fs.cp(output, path.join(qualificationRoot, name), { recursive: true })
  await fs.appendFile(process.env.GITHUB_OUTPUT, `path=${qualificationRoot.split(path.sep).join("/")}\n`)
}

async function fixture() {
  const temporary = await fs.realpath(os.tmpdir())
  const root = await fs.realpath(await fs.mkdtemp(path.join(temporary, "opencorvus-workflow-archive-")))
  return {
    root,
    async close() {
      if (path.dirname(root) !== temporary || !path.basename(root).startsWith("opencorvus-workflow-archive-"))
        throw new Error("Unexpected archive fixture cleanup target")
      await fs.rm(root, { recursive: true, force: true })
    },
  }
}

async function archive(root: string, source: string, prefixes: string[]) {
  const outputFile = path.join(root, "github-output.txt")
  await fs.writeFile(outputFile, "")
  const result = spawnSync(process.execPath, [script, source, ...prefixes], {
    env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root, GITHUB_OUTPUT: outputFile },
    timeout: 30_000,
    windowsHide: true,
  })
  const output = (await fs.readFile(outputFile, "utf8")).trim().slice("path=".length)
  const report = JSON.parse(await fs.readFile(path.join(output, "archive-report.json"), "utf8"))
  return { result, output, report }
}

function tar(output: string, args: string[]) {
  const result = spawnSync("tar", args, { cwd: output, timeout: 30_000, windowsHide: true })
  expect({ status: result.status, error: result.error?.message, stderr: result.stderr?.toString() }).toEqual({
    status: 0,
    error: undefined,
    stderr: "",
  })
  return result.stdout
}

test("the archive CLI preserves retained native bytes, hidden evidence and directory-link identity", async () => {
  const owned = await fixture()
  try {
    const source = path.join(owned.root, "source")
    const first = "opencorvus-first-run-cedar"
    const work = "work-artifact-cedar"
    const home = path.join(source, first, "home")
    const outside = path.join(owned.root, "link-target")
    await Promise.all([
      fs.mkdir(home, { recursive: true }),
      fs.mkdir(path.join(source, work), { recursive: true }),
      fs.mkdir(outside),
    ])
    await fs.writeFile(path.join(source, first, ".retained.txt"), "original first-run evidence")
    await fs.writeFile(path.join(source, work, "effect.bin"), bytes)
    await fs.writeFile(path.join(outside, "target.txt"), "original linked directory")
    await fs.symlink(outside, path.join(home, "linked"), process.platform === "win32" ? "junction" : "dir")
    const { result, output, report } = await archive(owned.root, source, ["opencorvus-first-run-", "work-artifact-"])
    expect({
      exit: result.status,
      stderr: result.stderr?.toString(),
      status: report.status,
      roots: report.roots,
    }).toEqual({ exit: 0, stderr: "", status: "complete", roots: [first, work] })
    const members = tar(output, ["-tzf", report.archive])
      .toString()
      .trim()
      .split(/\r?\n/)
      .map((name) => name.replace(/\/$/, ""))
      .sort()
    expect(members).toEqual(
      [first, `${first}/.retained.txt`, `${first}/home`, `${first}/home/linked`, work, `${work}/effect.bin`].sort(),
    )
    expect(tar(output, ["-xOzf", report.archive, `${work}/effect.bin`])).toEqual(bytes)
    expect(tar(output, ["-xOzf", report.archive, `${first}/.retained.txt`]).toString()).toBe(
      "original first-run evidence",
    )
    const link = tar(output, ["-tvzf", report.archive])
      .toString()
      .split(/\r?\n/)
      .find((line) => line.includes(`${first}/home/linked`))!
    expect(link[0]).toBe("l")
    expect(await fs.readFile(path.join(source, work, "effect.bin"))).toEqual(bytes)
    expect((await fs.lstat(path.join(home, "linked"))).isSymbolicLink()).toBe(true)
    expect(
      (await fs.readdir(output, { withFileTypes: true }))
        .map((entry) => ({ name: entry.name, file: entry.isFile() }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    ).toEqual(
      ["archive-report.json", "runtime-evidence.tar.gz"].map((name) => ({
        name,
        file: true,
      })),
    )
    await retainQualification(output, "complete")
  } finally {
    await owned.close()
  }
}, 60_000)

test.skipIf(process.platform === "win32")(
  "the archive records live local endpoints and preserves ordinary file bytes beside them",
  async () => {
    const owned = await fixture()
    const server = createServer()
    // Keep the socket path within the macOS local socket address limit, including in a deep test home.
    const source = await fs.mkdtemp("/tmp/oc-archive-")
    const socketDir = path.join(source, "run-endpoints")
    try {
      await fs.mkdir(socketDir)
      const name = path.basename(socketDir)
      const socket = path.join(socketDir, "control")
      const fifo = path.join(socketDir, "events")
      const ready = once(server, "listening")
      server.listen(socket)
      await ready
      expect(spawnSync("mkfifo", [fifo], { timeout: 5000 }).status).toBe(0)
      await fs.writeFile(path.join(socketDir, "data.bin"), bytes)
      const { result, output, report } = await archive(owned.root, source, ["run-"])
      expect({ exit: result.status, status: report.status }).toEqual({ exit: 0, status: "complete" })
      expect(report.endpoints).toEqual([
        { path: `${name}/control`, kind: "socket", mode: expect.any(Number), mtimeMs: expect.any(Number) },
        { path: `${name}/events`, kind: "fifo", mode: expect.any(Number), mtimeMs: expect.any(Number) },
      ])
      expect(tar(output, ["-xOzf", report.archive, `${name}/data.bin`])).toEqual(bytes)
    } finally {
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
      await fs.rm(source, { recursive: true, force: true })
      await owned.close()
    }
  },
  60_000,
)

test.skipIf(process.platform !== "win32")(
  "Windows directory permissions map the actual reader result to the complete archive or explicit error",
  async () => {
    const owned = await fixture()
    const source = path.join(owned.root, "source")
    const name = "opencorvus-test-run-cedar"
    const denied = path.join(source, name, "home", "protected-directory")
    let sid = ""
    let changed = false
    const system = path.join(process.env.SystemRoot!, "System32")
    try {
      await fs.mkdir(denied, { recursive: true })
      await fs.writeFile(path.join(denied, "fixture-only.txt"), "owned permission fixture")
      await fs.writeFile(path.join(source, name, "effect.bin"), bytes)
      const baseline = await archive(owned.root, source, ["opencorvus-test-run-"])
      expect({ exit: baseline.result.status, status: baseline.report.status, errors: baseline.report.errors }).toEqual({
        exit: 0,
        status: "complete",
        errors: [],
      })
      expect(
        tar(baseline.output, [
          "-xOzf",
          baseline.report.archive,
          `${name}/home/protected-directory/fixture-only.txt`,
        ]).toString(),
      ).toBe("owned permission fixture")
      const identity = spawnSync(path.join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
        encoding: "utf8",
        windowsHide: true,
      })
      expect(identity.status).toBe(0)
      sid = identity.stdout.match(/S-1-5-\d+(?:-\d+)+/)![0]
      const permission = spawnSync(path.join(system, "icacls.exe"), [denied, "/deny", `*${sid}:(RD)`], {
        windowsHide: true,
      })
      expect(permission.status).toBe(0)
      changed = true
      const read = await fs.readdir(denied).then(
        () => ({ status: "readable" as const }),
        (error) => ({ status: "denied" as const, code: error.code }),
      )
      const { result, output, report } = await archive(owned.root, source, ["opencorvus-test-run-"])
      if (read.status === "denied") {
        expect(read.code).toMatch(/^(?:EPERM|EACCES)$/)
        expect({ exit: result.status, status: report.status, roots: report.roots }).toEqual({
          exit: 1,
          status: "archive_failed",
          roots: [name],
        })
        expect(report.errors).toEqual([
          {
            path: `${name}/home/protected-directory`,
            code: expect.stringMatching(/^(?:EPERM|EACCES)$/),
            message: expect.stringContaining("protected-directory"),
          },
        ])
      } else {
        expect({ exit: result.status, status: report.status, roots: report.roots, errors: report.errors }).toEqual({
          exit: 0,
          status: "complete",
          roots: [name],
          errors: [],
        })
        expect(
          tar(output, ["-xOzf", report.archive, `${name}/home/protected-directory/fixture-only.txt`]).toString(),
        ).toBe("owned permission fixture")
      }
      expect(tar(output, ["-xOzf", report.archive, `${name}/effect.bin`])).toEqual(bytes)
      expect(await fs.readFile(path.join(source, name, "effect.bin"))).toEqual(bytes)
      await fs.writeFile(
        path.join(output, "permission-observation.json"),
        JSON.stringify({ ...read, baseline: "complete" }) + "\n",
      )
      await retainQualification(output, "directory-permissions")
    } finally {
      if (changed) {
        const restored = spawnSync(path.join(system, "icacls.exe"), [denied, "/remove:d", `*${sid}`], {
          windowsHide: true,
        })
        if (restored.status !== 0) throw new Error(`Failed to restore the exact owned fixture ACL: ${denied}`)
      }
      await owned.close()
    }
  },
  60_000,
)
