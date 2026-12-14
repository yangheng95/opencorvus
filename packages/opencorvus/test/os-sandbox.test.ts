import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, symlink } from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { Capability } from "../src/platform/capability"
import { Sandbox } from "../src/sandbox"

describe("OS Sandbox policy, backend detection, and fail-closed wrapping (B1)", () => {
  test("detects macOS seatbelt, Linux bubblewrap, and Windows restricted-token + low-integrity backend", () => {
    const mac = Sandbox.detectBackend({
      platform: "darwin",
      existsSync: (p) => p === "/usr/bin/sandbox-exec",
    })
    expect(mac).toMatchObject({
      backend: "seatbelt",
      executable: "/usr/bin/sandbox-exec",
      kernelFilesystemIsolation: true,
      kernelReadOnlyIsolation: true,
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
      kernelReadOnlyIsolation: true,
      networkIsolation: true,
    })

    const win = Sandbox.detectBackend({ platform: "win32" })
    expect(win).toMatchObject({
      backend: "windows-restricted-token",
      kernelFilesystemIsolation: false,
      kernelReadOnlyIsolation: true,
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

  test("Bubblewrap masks regular sensitive files with --ro-bind /dev/null and directories with --tmpfs", () => {
    const args = Sandbox.buildBubblewrapArgs(
      {
        mode: "workspace-write",
        workspaceRoot: "/work/project",
        cwd: "/work/project",
        allowNetwork: false,
      },
      ["/bin/sh", "-c", "true"],
      {
        homeDir: "/home/dev",
        existsSync: (p) =>
          p.endsWith(".ssh") || p.endsWith(".aws") || p.endsWith(".npmrc") || p.endsWith(".netrc"),
      },
    )
    const sshIdx = args.findIndex((arg, idx) => arg === "--tmpfs" && args[idx + 1]?.endsWith(".ssh"))
    const awsIdx = args.findIndex((arg, idx) => arg === "--tmpfs" && args[idx + 1]?.endsWith(".aws"))
    const npmrcIdx = args.findIndex(
      (arg, idx) => arg === "--ro-bind" && args[idx + 1] === "/dev/null" && args[idx + 2]?.endsWith(".npmrc"),
    )
    const netrcIdx = args.findIndex(
      (arg, idx) => arg === "--ro-bind" && args[idx + 1] === "/dev/null" && args[idx + 2]?.endsWith(".netrc"),
    )
    expect(sshIdx).toBeGreaterThan(-1)
    expect(awsIdx).toBeGreaterThan(-1)
    expect(npmrcIdx).toBeGreaterThan(-1)
    expect(netrcIdx).toBeGreaterThan(-1)

    // Custom non-directory sensitive paths honor injected isDirectory.
    const customArgs = Sandbox.buildBubblewrapArgs(
      {
        mode: "read-only",
        workspaceRoot: "/work/project",
        deniedSensitiveSubpaths: ["/home/dev/.git-credentials", "/home/dev/.secrets-dir"],
      },
      ["/bin/sh", "-c", "true"],
      {
        existsSync: () => true,
        isDirectory: (p) => p.endsWith(".secrets-dir"),
      },
    )
    expect(customArgs).toContain("/dev/null")
    expect(
      customArgs.findIndex(
        (arg, idx) => arg === "--ro-bind" && customArgs[idx + 1] === "/dev/null" && customArgs[idx + 2] === "/home/dev/.git-credentials",
      ),
    ).toBeGreaterThan(-1)
    expect(
      customArgs.findIndex((arg, idx) => arg === "--tmpfs" && customArgs[idx + 1] === "/home/dev/.secrets-dir"),
    ).toBeGreaterThan(-1)
  })

  test("Seatbelt fails closed on CR/LF/NUL path control characters and canonicalizes symlinked workspace roots", async () => {
    expect(() =>
      Sandbox.buildSeatbeltProfile({
        mode: "read-only",
        workspaceRoot: "/repo/app",
        deniedSensitiveSubpaths: ["/Users/alice/.ssh\")\n(allow file-write*)"],
      }),
    ).toThrow("CR, LF, or NUL control characters")

    const baseDir = await mkdtemp(path.join(os.tmpdir(), "oc-sandbox-canon-"))
    try {
      const realWorkspace = path.join(baseDir, "real-workspace")
      const linkWorkspace = path.join(baseDir, "link-workspace")
      const { mkdir } = await import("node:fs/promises")
      await mkdir(realWorkspace, { recursive: true })
      await symlink(realWorkspace, linkWorkspace, process.platform === "win32" ? "junction" : "dir")
      const canonical = Sandbox.resolveCanonicalPathSync(realWorkspace)

      const seatbelt = Sandbox.buildSeatbeltProfile(
        { mode: "workspace-write", workspaceRoot: linkWorkspace, allowNetwork: true },
        { homeDir: path.join(baseDir, "home"), tmpDir: path.join(baseDir, "tmp") },
      )
      expect(seatbelt).toContain(canonical.replace(/\\/g, "\\\\"))

      const bwrap = Sandbox.buildBubblewrapArgs(
        { mode: "workspace-write", workspaceRoot: linkWorkspace, allowNetwork: true },
        ["/bin/sh", "-c", "true"],
        { homeDir: path.join(baseDir, "home"), existsSync: () => false },
      )
      const bindIdx = bwrap.findIndex((arg, idx) => arg === "--bind" && bwrap[idx + 1] === canonical && bwrap[idx + 2] === canonical)
      expect(bindIdx).toBeGreaterThan(-1)
    } finally {
      await rm(baseDir, { recursive: true, force: true })
    }
  })

  test("aligns Windows explicit workspace-write with default restricted_token profile and fails closed with SANDBOX_UNAVAILABLE when kernel isolation is required or backend is none", () => {
    const winBackend = Sandbox.detectBackend({ platform: "win32" })
    const noneBackend = Sandbox.detectBackend({ platform: "linux", whichFn: () => null })

    // Explicit workspace-write on Windows aligns with default workspace-write (restricted_token) unless requireKernelIsolation=true.
    const winExplicitWorkspaceWrite = Sandbox.wrapShellCommand({
      shell: "/bin/sh",
      command: "ls",
      policy: Sandbox.SandboxPolicySchema.parse({ mode: "workspace-write", workspaceRoot: "/work/project" }),
      backend: winBackend,
    })
    expect(winExplicitWorkspaceWrite).toEqual({
      executable: "/bin/sh",
      args: ["-c", "ls"],
      sandboxed: false,
      backend: "windows-restricted-token",
      windowsSandboxProfile: "restricted_token",
    })

    // Opting into requireKernelIsolation=true fails closed on native Windows workspace-write.
    let caughtWinKernel: unknown
    try {
      Sandbox.wrapShellCommand({
        shell: "/bin/sh",
        command: "ls",
        policy: Sandbox.SandboxPolicySchema.parse({
          mode: "workspace-write",
          requireKernelIsolation: true,
          workspaceRoot: "/work/project",
        }),
        backend: winBackend,
      })
    } catch (error) {
      caughtWinKernel = error
    }
    expect(caughtWinKernel).toBeInstanceOf(Sandbox.SandboxUnavailableError)
    expect((caughtWinKernel as InstanceType<typeof Sandbox.SandboxUnavailableError>).code).toBe("SANDBOX_UNAVAILABLE")

    // Backend 'none' always fails closed for restrictive modes.
    expect(() =>
      Sandbox.wrapShellCommand({
        shell: "/bin/sh",
        command: "ls",
        policy: Sandbox.SandboxPolicySchema.parse({ mode: "workspace-write", workspaceRoot: "/work/project" }),
        backend: noneBackend,
      }),
    ).toThrow(Sandbox.SandboxUnavailableError)

    // Explicit read-only mode succeeds on Windows via Low-Integrity kernel isolation (even with requireKernelIsolation=true).
    const winReadOnly = Sandbox.wrapShellCommand({
      shell: "/bin/sh",
      command: "ls",
      policy: Sandbox.SandboxPolicySchema.parse({
        mode: "read-only",
        requireKernelIsolation: true,
        workspaceRoot: "/work/project",
      }),
      backend: winBackend,
    })
    expect(winReadOnly).toEqual({
      executable: "/bin/sh",
      args: ["-c", "ls"],
      sandboxed: true,
      backend: "windows-restricted-token",
      windowsSandboxProfile: "low_integrity_read_only",
    })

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

  test("network proxy blocks DNS-rebinding SSRF to loopback/private/IPv6 link-local addresses on both HTTP and CONNECT", async () => {
    expect(Sandbox.isPrivateOrLoopbackHost("fe80::1")).toBe(true)
    expect(Sandbox.isPrivateOrLoopbackHost("fe90::1")).toBe(true)
    expect(Sandbox.isPrivateOrLoopbackHost("febf::abcd")).toBe(true)
    expect(Sandbox.isPrivateOrLoopbackHost("fec0::1")).toBe(false)

    const proxy = await Sandbox.startSandboxNetworkProxy({
      allowedDomains: ["rebind.example.com", "ipv6rebind.example.com"],
      lookup: async (hostname) => {
        if (hostname === "rebind.example.com") return [{ address: "127.0.0.1", family: 4 }]
        if (hostname === "ipv6rebind.example.com") return [{ address: "fe90::1", family: 6 }]
        return [{ address: "93.184.216.34", family: 4 }]
      },
    })
    try {
      // HTTP proxy request to domain resolving to 127.0.0.1 must be denied with 403.
      const httpStatus = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: proxy.port,
            method: "GET",
            path: "http://rebind.example.com/secret",
            headers: { host: "rebind.example.com" },
          },
          (res) => {
            let body = ""
            res.setEncoding("utf8")
            res.on("data", (chunk) => (body += chunk))
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
          },
        )
        req.on("error", reject)
        req.end()
      })
      expect(httpStatus.status).toBe(403)
      expect(httpStatus.body).toContain("private address")

      // CONNECT tunnel to domain resolving to IPv6 link-local fe90::1 must be denied with 403.
      const connectResp = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(proxy.port, "127.0.0.1", () => {
          sock.write("CONNECT ipv6rebind.example.com:443 HTTP/1.1\r\nHost: ipv6rebind.example.com:443\r\n\r\n")
        })
        let data = ""
        sock.setEncoding("utf8")
        sock.on("data", (chunk) => (data += chunk))
        sock.on("end", () => resolve(data))
        sock.on("close", () => resolve(data))
        sock.on("error", reject)
      })
      expect(connectResp).toContain("403 Forbidden")
      expect(proxy.stats().blockedHosts).toContain("rebind.example.com")
      expect(proxy.stats().blockedHosts).toContain("ipv6rebind.example.com")
      expect(proxy.stats().allowedRequests).toBe(0)
    } finally {
      await proxy.close()
    }
  })

  test("Capability.collect reports os_sandbox diagnostic item for opencorvus doctor", async () => {
    const report = await Capability.collect(true)
    const item = report.items.find((entry) => entry.id === "os_sandbox")
    expect(item).toBeDefined()
    expect(item?.title).toBe("OS Sandbox backend")
    expect(["ok", "warn"]).toContain(item?.state)
  })
})
