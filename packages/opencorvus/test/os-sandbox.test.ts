import { describe, expect, test } from "bun:test"
import { Capability } from "../src/platform/capability"
import { Sandbox } from "../src/sandbox"

describe("OS Sandbox policy, backend detection, and fail-closed wrapping (B1)", () => {
  test("detects macOS seatbelt, Linux bubblewrap, and honest Windows process-tree-only status", () => {
    const mac = Sandbox.detectBackend({
      platform: "darwin",
      existsSync: (p) => p === "/usr/bin/sandbox-exec",
    })
    expect(mac).toMatchObject({
      backend: "seatbelt",
      executable: "/usr/bin/sandbox-exec",
      kernelFilesystemIsolation: true,
      networkIsolation: true,
    })

    const linux = Sandbox.detectBackend({
      platform: "linux",
      whichFn: (bin) => (bin === "bwrap" ? "/usr/bin/bwrap" : null),
    })
    expect(linux).toMatchObject({
      backend: "bubblewrap",
      executable: "/usr/bin/bwrap",
      kernelFilesystemIsolation: true,
      networkIsolation: true,
    })

    const win = Sandbox.detectBackend({ platform: "win32" })
    expect(win).toMatchObject({
      backend: "windows-process-tree-only",
      kernelFilesystemIsolation: false,
      networkIsolation: false,
    })
  })

  test("generates Seatbelt profiles with workspace-write isolation, sensitive home denials, and network blocking", () => {
    const profile = Sandbox.buildSeatbeltProfile(
      {
        mode: "workspace-write",
        workspaceRoot: "/repo/my-app",
        allowNetwork: false,
      },
      { homeDir: "/Users/alice", tmpDir: "/tmp" },
    )
    expect(profile).toContain("(deny file-write*)")
    expect(profile).toContain('(allow file-write* (subpath "')
    expect(profile).toContain("my-app")
    expect(profile).toContain(".ssh")
    expect(profile).toContain(".aws")
    expect(profile).toContain("(deny network*)")

    const readOnly = Sandbox.buildSeatbeltProfile(
      {
        mode: "read-only",
        workspaceRoot: "/repo/my-app",
        allowNetwork: true,
        deniedSensitiveSubpaths: ["/Users/alice/.ssh"],
      },
      { homeDir: "/Users/alice", tmpDir: "/tmp" },
    )
    expect(readOnly.split("\n")).toEqual([
      "(version 1)",
      "(allow default)",
      "(deny file-write*)",
      '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/zero"))',
      '(deny file-read* (subpath "/Users/alice/.ssh"))',
      '(deny file-write* (subpath "/Users/alice/.ssh"))',
    ])
  })

  test("generates Bubblewrap argv with ro-bind root, workspace bind, unshare-net, and tmpfs masking", () => {
    const args = Sandbox.buildBubblewrapArgs(
      {
        mode: "workspace-write",
        workspaceRoot: "/work/project",
        cwd: "/work/project",
        allowNetwork: false,
      },
      ["/bin/bash", "-c", "echo hi"],
      {
        homeDir: "/home/dev",
        existsSync: (p) => p.endsWith(".ssh") || p.endsWith(".aws"),
      },
    )
    expect(args).toContain("--die-with-parent")
    expect(args).toContain("--ro-bind")
    expect(args).toContain("--unshare-net")
    expect(args).toContain("--bind")
    expect(args).toContain("--tmpfs")
    expect(args.slice(-3)).toEqual(["/bin/bash", "-c", "echo hi"])
  })

  test("fails closed with SANDBOX_UNAVAILABLE when isolation is requested on a host without kernel sandbox", () => {
    const winBackend = Sandbox.detectBackend({ platform: "win32" })
    let caught: unknown
    try {
      Sandbox.wrapShellCommand({
        shell: "/bin/sh",
        command: "ls",
        policy: Sandbox.SandboxPolicySchema.parse({ mode: "workspace-write", workspaceRoot: "/work/project" }),
        backend: winBackend,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Sandbox.SandboxUnavailableError)
    expect((caught as InstanceType<typeof Sandbox.SandboxUnavailableError>).code).toBe("SANDBOX_UNAVAILABLE")

    // full-access passes through unmodified.
    const passthrough = Sandbox.wrapShellCommand({
      shell: "/bin/sh",
      command: "echo 'ok'",
      policy: Sandbox.SandboxPolicySchema.parse({ mode: "full-access", workspaceRoot: "/work/project" }),
      backend: winBackend,
    })
    expect(passthrough).toEqual({
      executable: "/bin/sh",
      args: ["-c", "echo 'ok'"],
      sandboxed: false,
      backend: "none",
    })
  })

  test("escapes single quotes safely in POSIX exec wrapper and resolves environment policy", () => {
    const linuxBackend = Sandbox.detectBackend({
      platform: "linux",
      whichFn: (bin) => (bin === "bwrap" ? "/usr/bin/bwrap" : null),
    })
    const wrapped = Sandbox.wrapShellCommand({
      shell: "/bin/sh",
      command: "printf 'it\\'s ok'",
      policy: Sandbox.resolveEnvPolicy("/work/app", {
        OPENCORVUS_SANDBOX_MODE: "read-only",
        OPENCORVUS_SANDBOX_NETWORK: "false",
      }),
      backend: linuxBackend,
      existsSync: () => false,
    })
    expect(wrapped.sandboxed).toBe(true)
    expect(wrapped.backend).toBe("bubblewrap")
    const script = Sandbox.toPosixShellCommand(wrapped)
    expect(script.startsWith("exec '/usr/bin/bwrap' ")).toBe(true)
    expect(script).toContain("'--unshare-net'")
  })

  test("Capability.collect reports os_sandbox diagnostic item for opencorvus doctor", async () => {
    const report = await Capability.collect(true)
    const item = report.items.find((entry) => entry.id === "os_sandbox")
    expect(item).toBeDefined()
    expect(item?.title).toBe("OS Sandbox backend")
    expect(["ok", "warn"]).toContain(item?.state)
  })
})
