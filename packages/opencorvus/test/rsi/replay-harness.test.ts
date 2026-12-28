import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { execFile } from "node:child_process"
import { createServer } from "node:net"
import { promisify } from "node:util"
import { Sandbox, type SandboxBackendInfo } from "../../src/sandbox"
import { memoryDirectory } from "../fixture/memory"
import { Instance } from "../../src/project/instance"
import { Snapshot } from "../../src/snapshot"
import { ReplayHarness } from "../../src/rsi/replay-harness"
import { verifyWorkspace } from "../../src/rsi/verifiers/workspace"
import { runFixtureGit } from "../fixture/fixture"
import { rsiProject } from "./project"

const seatbelt = Sandbox.detectBackend({ platform: "darwin", existsSync: () => true })
const bubblewrap = Sandbox.detectBackend({ platform: "linux", whichFn: () => "/usr/bin/bwrap" })
const windows = Sandbox.detectBackend({ platform: "win32" })

test("replay requires an executable kernel workspace and network boundary on the matching platform", () => {
  const cases: [SandboxBackendInfo, boolean][] = [
    [seatbelt, true],
    [bubblewrap, true],
    [windows, false],
    [Sandbox.detectBackend({ platform: "darwin", existsSync: () => false }), false],
    [{ ...seatbelt, executable: undefined }, false],
    [{ ...seatbelt, kernelFilesystemIsolation: false }, false],
    [{ ...bubblewrap, networkIsolation: false }, false],
    [{ ...seatbelt, platform: "win32" }, false],
    [{ ...seatbelt, backend: "execution-capsule" }, false],
  ]
  for (const [backend, available] of cases) {
    const root = "/replay/arm"
    const capability = Sandbox.describeReplayIsolation(root, backend)
    expect(capability.available).toBe(available)
    const wrap = () => Sandbox.wrapShellCommand({
      backend, policy: Sandbox.replayPolicy(root), shell: "/bin/sh", command: "pwd", executionCapsuleActive: true,
    })
    if (available) {
      expect(wrap()).toMatchObject({ executable: backend.executable, backend: backend.backend, sandboxed: true })
    } else {
      expect(wrap).toThrow(Sandbox.SandboxUnavailableError)
    }
  }
  expect(Sandbox.describeReplayIsolation("/replay/invalid\nroot", seatbelt)).toMatchObject({
    available: false, report: { shellFilesystemEnforcement: "kernel-workspace-write", networkEnforcement: "kernel-isolated" },
  })
})

test("Seatbelt replay grants writes only to its arm and denies protected paths and all network access", () => {
  const root = "/private/tmp/replay-arm"
  const wrapped = Sandbox.wrapShellCommand({
    backend: seatbelt, policy: Sandbox.replayPolicy(root), shell: "/bin/sh", command: "pwd",
    tmpDir: "/private/tmp", homeDir: "/Users/example", proxyPort: 8080,
  })
  const [flag, profile, ...command] = wrapped.args
  expect([flag, ...command]).toEqual(["-p", "/usr/bin/env", "-i", "PATH=/usr/bin:/bin", "/bin/sh", "-c", "pwd"])
  const rules = profile!.split("\n")
  const protectedPaths = [".git", ".opencorvus", ".husky", ".env"].map(name => `${root}/${name}`)
  expect(rules.filter(rule => rule.startsWith("(allow file-write"))).toEqual([
    '(allow file-write* (literal "/dev/null"))',
    `(allow file-write* (require-all (subpath "${root}") ${protectedPaths.map(p => `(require-not (subpath "${p}"))`).join(" ")}))`,
  ])
  expect(rules).toEqual(expect.arrayContaining([
    "(deny file-read*)", "(deny file-write*)", ...protectedPaths.map(p => `(deny file-write* (subpath "${p}"))`),
  ]))
  expect(rules.filter(rule => rule.includes("network"))).toEqual(["(deny network*)"])
})

test("Bubblewrap replay mounts the arm and protects its metadata in a separate network namespace", () => {
  const root = "/replay/arm"
  const wrapped = Sandbox.wrapShellCommand({
    backend: bubblewrap, policy: Sandbox.replayPolicy(root), shell: "/bin/sh", command: "pwd",
    existsSync: target => target === "/bin" || target === root + "/.git",
  })
  expect(wrapped.args).toEqual([
    "--die-with-parent", "--unshare-all", "--clearenv", "--setenv", "PATH", "/usr/bin:/bin",
    "--ro-bind", "/bin", "/bin", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
    "--unshare-net", "--bind", root, root, "--ro-bind", root + "/.git", root + "/.git",
    "--chdir", root, "--", "/bin/sh", "-c", "pwd",
  ])
})

test("replay file writes remain scoped to the selected arm even beneath a writable host temp root", async () => {
  await using project = await memoryDirectory()
  const root = path.join(project.path, "arm")
  const policy = Sandbox.replayPolicy(root)
  const check = (target: string) => Sandbox.assertFileWriteAllowed(policy, target, { tmpDir: project.path })
  check(path.join(root, "result.txt"))
  expect(() => check(path.join(project.path, "sibling.txt"))).toThrow(Sandbox.SandboxWriteDeniedError)
  expect(() => check(path.join(root, ".git", "index"))).toThrow(Sandbox.SandboxWriteDeniedError)
})

if (process.platform === "darwin") {
  test("native Seatbelt replay writes a result while confining sibling files, Git metadata and loopback", async () => {
    await using project = await memoryDirectory()
    const root = path.join(project.path, "arm")
    await fs.mkdir(path.join(root, ".git"), { recursive: true })
    await fs.writeFile(path.join(project.path, "sibling"), "sibling")
    const server = createServer(socket => socket.end())
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", resolve)
    })
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Missing local test endpoint")
      const connect = ["-z", "-w", "1", "127.0.0.1", String(address.port)]
      await promisify(execFile)("/usr/bin/nc", connect)
      ReplayHarness.assertIsolation(root)
      await Sandbox.withReplayIsolation(root, "native", async () => {
        const policy = Sandbox.resolvePolicy(project.path)
        const wrapped = Sandbox.wrapShellCommand({
          policy, shell: "/bin/sh",
          command: [
            "echo delivered > result || exit 1",
            "if /bin/cat ../sibling; then exit 2; fi",
            "if /usr/bin/touch ../escape; then exit 3; fi",
            "if /usr/bin/touch .git/escape; then exit 4; fi",
            `if /usr/bin/nc ${connect.join(" ")}; then exit 5; fi`,
            "/bin/cat result",
          ].join("\n"),
        })
        const result = await promisify(execFile)(wrapped.executable, wrapped.args, { cwd: root, timeout: 5000 })
        expect(result.stdout.trim()).toBe("delivered")
      })
    } finally {
      server.close()
    }
  })
}

test("two isolated indexes materialize one durable tree and check the edited artifact", async () => {
  await using project = await rsiProject("materialize")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const content = path.join(project.path, "result.json")
      await fs.writeFile(content, "{}")
      const mixed = "one\r\n$Id: frozen $\ntwo\r\n"
      await fs.appendFile(path.join(project.path, ".gitattributes"), "\n*.txt text ident eol=lf\n")
      await fs.writeFile(path.join(project.path, "mixed.txt"), mixed)
      const frozen = await Snapshot.captureRequired("source")
      await fs.writeFile(content, '{"value":"later"}')
      await Snapshot.captureRequired("later")
      const signal = new AbortController().signal
      const runs = await Promise.allSettled([
        Snapshot.materialize(frozen, "base", signal),
        Snapshot.materialize(frozen, "candidate", signal),
      ])
      try {
        const [base, candidate] = runs
        if (base.status === "rejected") throw base.reason
        if (candidate.status === "rejected") throw candidate.reason
        for (const { root } of [base.value, candidate.value]) {
          expect(await fs.readFile(path.join(root, "mixed.txt"), "utf8")).toBe(mixed)
          expect(await runFixtureGit(root, ["show", "HEAD:result.json"])).toBe("{}")
          expect(await runFixtureGit(root, ["ls-files", "--", "result.json"])).toBe("result.json")
          expect(await runFixtureGit(root, ["log", "--all", "--format=%T"])).toBe(frozen.snapshotTreeOID)
        }
        await fs.writeFile(path.join(candidate.value.root, "result.json"), '{"value":42}')
        expect(await runFixtureGit(candidate.value.root, ["diff", "--name-status", "HEAD"])).toBe("M\tresult.json")
        const receipt = await verifyWorkspace(candidate.value.root, {
          kind: "workspace",
          checkerID: "artifact-content",
          checkerRevision: "1",
          failureRef: "before",
          successRef: "after",
          expectedArtifactRefs: [JSON.stringify({ path: "result.json", format: "json", content: { value: 42 } })],
        })
        expect(receipt.checks).toEqual([{ path: "result.json", pass: true }])
        const result = await candidate.value.finish()
        expect(result.diff).toBe("M\tresult.json")
        expect((await base.value.finish()).finalWorkspaceTreeOID).toBe(frozen.snapshotTreeOID)
        expect(await fs.readFile(content, "utf8")).toBe('{"value":"later"}')
      } finally {
        await Promise.all(runs.map((run) => run.status === "fulfilled" && run.value.dispose()))
      }
    },
  })
}, 30000)
if (process.platform === "win32")
  test("native enforcement reports sandbox_unavailable", () => {
    expect(() => ReplayHarness.assertIsolation(process.cwd())).toThrow("sandbox_unavailable")
  })
