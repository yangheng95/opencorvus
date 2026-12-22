import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { Global } from "@/global"
import { DeclarativeHooks } from "@/hooks"
import { PermissionAuthority } from "@/permission/authority"
import { permissionDescriptor } from "@/permission/invocation"
import { PermissionPolicyRules } from "@/permission/policy-rules"
import { shellCommandAnalysis } from "@/permission/shell-scope"
import { Instance } from "@/project/instance"
import { Sandbox } from "@/sandbox"
import { Shell } from "@/shell/shell"
import { resolveThroughExistingAncestor } from "@/tool/external-directory"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

function toGitBashDrivePath(winPath: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(winPath)
  if (!match) throw new Error(`Expected Windows drive path: ${winPath}`)
  return `/${match[1]!.toLowerCase()}/${match[2]!.replaceAll("\\", "/")}`
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Multi-OS permission configuration contracts", () => {
  test("workspace_auto admits standard shell only when kernel shell filesystem isolation is active across macOS, Linux, and Windows", async () => {
    await using project = await memoryProject("multi-os-workspace-auto")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const standardBash = (await permissionDescriptor({
          providerKind: "builtin",
          providerID: "opencorvus.builtin",
          toolName: "bash",
          args: { command: "mkdir output-dir", description: "Create output directory" },
        }))!
        const readOnlyBash = (await permissionDescriptor({
          providerKind: "builtin",
          providerID: "opencorvus.builtin",
          toolName: "bash",
          args: { command: "git status", description: "Inspect git status" },
        }))!

        const macBackend = Sandbox.detectBackend({
          platform: "darwin",
          existsSync: (p) => p === "/usr/bin/sandbox-exec",
        })
        const linuxBwrapBackend = Sandbox.detectBackend({
          platform: "linux",
          whichFn: (bin) => (bin === "bwrap" ? "/usr/bin/bwrap" : null),
        })
        const linuxNoBwrapBackend = Sandbox.detectBackend({
          platform: "linux",
          whichFn: () => null,
        })
        const winBackend = Sandbox.detectBackend({ platform: "win32" })

        const defaultWorkspaceAutoCfg = Config.Info.parse({ permission_mode: "workspace_auto" })
        const readOnlyCfg = Config.Info.parse({
          permission_mode: "workspace_auto",
          sandbox: { mode: "read-only" },
        })
        const fullAccessSandboxCfg = Config.Info.parse({
          permission_mode: "workspace_auto",
          sandbox: { mode: "full-access" },
        })

        const check = (
          desc: typeof standardBash,
          config: Config.Info,
          backend: ReturnType<typeof Sandbox.detectBackend>,
        ) =>
          PermissionAuthority.isWorkspaceAutoAdmitted(
            {
              mode: "workspace_auto",
              providerKind: desc.providerKind,
              toolName: desc.toolName,
              effectClass: desc.effectClass,
              scope: desc.scope,
            },
            { config, backend },
          )

        // Kernel workspace-write backends admit standard workspace shell
        expect(check(standardBash, defaultWorkspaceAutoCfg, macBackend)).toBe(true)
        expect(check(standardBash, defaultWorkspaceAutoCfg, linuxBwrapBackend)).toBe(true)

        // Linux without bwrap falls back to unconfined full-access sandbox -> must pause for operator approval
        expect(check(standardBash, defaultWorkspaceAutoCfg, linuxNoBwrapBackend)).toBe(false)
        expect(check(readOnlyBash, defaultWorkspaceAutoCfg, linuxNoBwrapBackend)).toBe(true)

        // Windows workspace-write is unconfined for shell FS -> pauses; Windows read-only uses kernel Low-Integrity MIC -> admits
        expect(check(standardBash, defaultWorkspaceAutoCfg, winBackend)).toBe(false)
        expect(check(standardBash, readOnlyCfg, winBackend)).toBe(true)

        // Explicit full-access sandbox disables kernel FS isolation on every OS -> pauses for operator approval
        expect(check(standardBash, fullAccessSandboxCfg, macBackend)).toBe(false)
        expect(check(standardBash, fullAccessSandboxCfg, linuxBwrapBackend)).toBe(false)
        expect(check(standardBash, fullAccessSandboxCfg, winBackend)).toBe(false)
      },
    })
  }, 60_000)

  test("Sandbox resolves ~, ~/, ~\\, workspace-relative paths, and symlinked non-existent ancestors consistently across Seatbelt, Bubblewrap, assertFileWriteAllowed, and policyFingerprint", async () => {
    // 1. Cross-OS Seatbelt (macOS) & Bubblewrap (Linux) profile generation with ~/, ~\, and workspace-relative paths
    const seatbelt = Sandbox.buildSeatbeltProfile(
      {
        mode: "workspace-write",
        workspaceRoot: "/repo/my-app",
        extraWritablePaths: ["~/shared", "~\\win-shared", "../sibling-out"],
        deniedSensitiveSubpaths: ["~/.secrets", "~\\.vault"],
        allowNetwork: false,
      },
      { homeDir: "/Users/alice", tmpDir: "/tmp" },
    )
    expect(seatbelt).toContain('(allow file-write* (subpath "/Users/alice/shared"))')
    expect(seatbelt).toContain('(allow file-write* (subpath "/Users/alice/win-shared"))')
    expect(seatbelt).toContain('(allow file-write* (subpath "/repo/sibling-out"))')
    expect(seatbelt).toContain('(deny file-read* (subpath "/Users/alice/.secrets"))')
    expect(seatbelt).toContain('(deny file-write* (subpath "/Users/alice/.secrets"))')
    expect(seatbelt).toContain('(deny file-read* (subpath "/Users/alice/.vault"))')
    expect(seatbelt).toContain('(deny file-write* (subpath "/Users/alice/.vault"))')

    const bwrap = Sandbox.buildBubblewrapArgs(
      {
        mode: "workspace-write",
        workspaceRoot: "/work/project",
        extraWritablePaths: ["~/shared", "../sibling-out"],
        deniedSensitiveSubpaths: ["~/.secrets", "~\\.npmrc"],
        allowNetwork: false,
      },
      ["/bin/sh", "-c", "true"],
      {
        homeDir: "/home/dev",
        existsSync: (p) => p === "/home/dev/.secrets" || p === "/home/dev/.npmrc",
      },
    )
    expect(
      bwrap.findIndex((arg, idx) => arg === "--bind" && bwrap[idx + 1] === "/home/dev/shared" && bwrap[idx + 2] === "/home/dev/shared"),
    ).toBeGreaterThan(-1)
    expect(
      bwrap.findIndex((arg, idx) => arg === "--bind" && bwrap[idx + 1] === "/work/sibling-out" && bwrap[idx + 2] === "/work/sibling-out"),
    ).toBeGreaterThan(-1)
    expect(
      bwrap.findIndex((arg, idx) => arg === "--tmpfs" && bwrap[idx + 1] === "/home/dev/.secrets"),
    ).toBeGreaterThan(-1)
    expect(
      bwrap.findIndex((arg, idx) => arg === "--ro-bind" && bwrap[idx + 1] === "/dev/null" && bwrap[idx + 2] === "/home/dev/.npmrc"),
    ).toBeGreaterThan(-1)

    // 2. Real filesystem check with symlinked home, non-existent leaf, and workspaceRoot !== process.cwd()
    const baseDir = await mkdtemp(path.join(os.tmpdir(), "oc-multi-os-sandbox-"))
    try {
      const workspace = path.join(baseDir, "workspace")
      const siblingOut = path.join(baseDir, "sibling-out")
      const realHome = path.join(baseDir, "real-home")
      const linkHome = path.join(baseDir, "link-home")
      const sharedInHome = path.join(realHome, "shared")
      await mkdir(workspace, { recursive: true })
      await mkdir(siblingOut, { recursive: true })
      await mkdir(sharedInHome, { recursive: true })
      await symlink(realHome, linkHome, process.platform === "win32" ? "junction" : "dir")

      const policy = {
        mode: "workspace-write" as const,
        workspaceRoot: workspace,
        extraWritablePaths: ["~/shared", "../sibling-out"],
        deniedSensitiveSubpaths: ["~/.not-created-yet", ".workspace-secrets"],
      }

      // Allowed writes via expanded ~/shared and workspace-relative ../sibling-out
      Sandbox.assertFileWriteAllowed(policy, path.join(sharedInHome, "ok.txt"), { homeDir: linkHome })
      Sandbox.assertFileWriteAllowed(policy, path.join(siblingOut, "artifact.txt"), { homeDir: linkHome })

      // Denied writes to symlinked non-existent sensitive path (via realHome) and workspace-relative sensitive path
      expect(() =>
        Sandbox.assertFileWriteAllowed(policy, path.join(realHome, ".not-created-yet", "token"), { homeDir: linkHome }),
      ).toThrow(Sandbox.SandboxWriteDeniedError)
      expect(() =>
        Sandbox.assertFileWriteAllowed(policy, path.join(workspace, ".workspace-secrets", "key.pem"), { homeDir: linkHome }),
      ).toThrow(Sandbox.SandboxWriteDeniedError)

      // Seatbelt profile resolves non-existent leaf through symlinked ancestor so both link and canonical paths are denied
      const canonicalMissing = Sandbox.resolveCanonicalPathSync(path.join(realHome, ".not-created-yet"))
      const linkMissing = path.join(linkHome, ".not-created-yet")
      const symlinkProfile = Sandbox.buildSeatbeltProfile(policy, { homeDir: linkHome, tmpDir: path.join(baseDir, "tmp") })
      expect(symlinkProfile).toContain(linkMissing.replace(/\\/g, "\\\\"))
      expect(symlinkProfile).toContain(canonicalMissing.replace(/\\/g, "\\\\"))

      // policyFingerprint matches equivalent tilde/relative vs canonical declarations
      const fpRelative = Sandbox.policyFingerprint(policy, { homeDir: linkHome })
      const fpCanonical = Sandbox.policyFingerprint(
        {
          mode: "workspace-write",
          workspaceRoot: workspace,
          extraWritablePaths: [sharedInHome, siblingOut],
          deniedSensitiveSubpaths: [path.join(realHome, ".not-created-yet"), path.join(workspace, ".workspace-secrets")],
        },
        { homeDir: linkHome },
      )
      expect(fpRelative).toBe(fpCanonical)

      // Windows-specific Git Bash mount and \\?\ extended path normalization
      if (process.platform === "win32") {
        const insideFile = path.join(workspace, "src", "app.ts")
        const gitBashInside = toGitBashDrivePath(insideFile)
        const extendedInside = `\\\\?\\${insideFile}`
        expect(Sandbox.resolveCanonicalPathSync(gitBashInside)).toBe(Sandbox.resolveCanonicalPathSync(insideFile))
        expect(Sandbox.resolveCanonicalPathSync(extendedInside)).toBe(Sandbox.resolveCanonicalPathSync(insideFile))
        Sandbox.assertFileWriteAllowed(policy, gitBashInside, { homeDir: linkHome })
        Sandbox.assertFileWriteAllowed(policy, extendedInside, { homeDir: linkHome })
      }
    } finally {
      await rm(baseDir, { recursive: true, force: true })
    }
  })

  test("PermissionPolicyRules enforces ~ and ~\\ home rules, symlinked home targets, Windows mount paths, and normalized Bash executables across OSes", async () => {
    const baseDir = await mkdtemp(path.join(os.tmpdir(), "oc-multi-os-rules-"))
    const previousTestHome = process.env.OPENCORVUS_TEST_HOME
    try {
      const realHome = path.join(baseDir, "real-home")
      const linkHome = path.join(baseDir, "link-home")
      const workspace = path.join(baseDir, "workspace")
      await mkdir(path.join(realHome, ".secrets"), { recursive: true })
      await mkdir(path.join(workspace, "secrets"), { recursive: true })
      await symlink(realHome, linkHome, process.platform === "win32" ? "junction" : "dir")
      process.env.OPENCORVUS_TEST_HOME = linkHome

      const secretFile = path.join(realHome, ".secrets", "token.txt")
      await writeFile(secretFile, "secret\n", "utf8")

      // Both POSIX ~/ and Windows ~\ patterns match under Global.Path.home (including through symlinked home)
      for (const rule of ["Read(~/.secrets/**)", "Read(~\\.secrets\\**)"]) {
        const outcome = await PermissionPolicyRules.evaluatePermissionRules(
          { deny: [rule] },
          { toolName: "read", args: { filePath: secretFile }, workspaceRoot: workspace },
        )
        expect(outcome.decision).toBe("deny")
      }

      // Windows Git Bash mount and extended-length targets match workspace-relative deny rules
      if (process.platform === "win32") {
        const workspaceSecret = path.join(workspace, "secrets", "api.key")
        await writeFile(workspaceSecret, "key\n", "utf8")
        for (const target of [toGitBashDrivePath(workspaceSecret), `\\\\?\\${workspaceSecret}`]) {
          const outcome = await PermissionPolicyRules.evaluatePermissionRules(
            { deny: ["Read(secrets/**)"] },
            { toolName: "read", args: { filePath: target }, workspaceRoot: workspace },
          )
          expect(outcome.decision).toBe("deny")
        }
      }

      // Bash deny/ask rules cannot be bypassed by full paths, .exe suffix, or /usr/bin/env wrappers
      const bashRules = {
        deny: ["Bash(git push:*)", "Bash(rm -rf:*)"],
        ask: ["Bash(curl:*)"],
        allow: ["Bash(git status:*)"],
      }
      for (const cmd of [
        "git.exe push --force",
        '"C:\\Program Files\\Git\\bin\\git.exe" push origin main',
        "C:/ProgramFiles/Git/bin/git.exe push origin main",
        "/usr/bin/git push origin main",
        "/bin/rm -rf /tmp/x",
        "/usr/bin/env rm -rf /tmp/x",
        "env.exe rm.exe -rf /tmp/x",
      ]) {
        const outcome = await PermissionPolicyRules.evaluatePermissionRules(bashRules, {
          toolName: "bash",
          args: { command: cmd },
        })
        expect(outcome.decision).toBe("deny")
      }

      // PowerShell call operator with quoted Windows path also normalizes against Bash deny rules
      const psDenied = await PermissionPolicyRules.evaluatePermissionRules(bashRules, {
        toolName: "bash",
        args: { command: '& "C:\\Program Files\\Git\\bin\\git.exe" push origin main' },
        scope: { resource: { shell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" } },
      })
      expect(psDenied.decision).toBe("deny")

      const askCurl = await PermissionPolicyRules.evaluatePermissionRules(bashRules, {
        toolName: "bash",
        args: { command: "/usr/bin/curl https://example.com" },
      })
      expect(askCurl.decision).toBe("ask")

      // Bare Windows extension matches allow rule, while an arbitrary directory-prefixed binary does not
      const allowBareExe = await PermissionPolicyRules.evaluatePermissionRules(bashRules, {
        toolName: "bash",
        args: { command: "git.exe status --short" },
      })
      expect(allowBareExe.decision).toBe("allow")

      const unallowedPathBinary = await PermissionPolicyRules.evaluatePermissionRules(bashRules, {
        toolName: "bash",
        args: { command: "/tmp/untrusted/git status" },
      })
      expect(unallowedPathBinary.decision).toBe("none")

      // Windows NUL redirect device is not treated as a file write target
      if (process.platform === "win32") {
        const analysis = await shellCommandAnalysis("echo hello > NUL && echo hi > out.txt")
        expect(analysis.fileWriteRedirectTargets).toEqual(["out.txt"])
      }
    } finally {
      if (previousTestHome === undefined) delete process.env.OPENCORVUS_TEST_HOME
      else process.env.OPENCORVUS_TEST_HOME = previousTestHome
      await rm(baseDir, { recursive: true, force: true })
    }
  })

  test.skipIf(process.platform !== "win32")(
    "permissionDescriptor and resolveThroughExistingAncestor normalize Windows Git Bash mount and extended-length paths",
    async () => {
      await using project = await memoryProject("multi-os-win-invocation")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const insideFile = path.join(project.path, "src", "entry.ts")
          const canonicalInside = Sandbox.resolveCanonicalPathSync(insideFile)
          const gitBashPath = toGitBashDrivePath(insideFile)
          const extendedPath = `\\\\?\\${insideFile}`

          // In-workspace read via Git Bash mount stays observation-only (no external-read descriptor)
          expect(
            await permissionDescriptor({
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "read",
              args: { filePath: gitBashPath },
            }),
          ).toBeUndefined()

          // In-workspace write via Git Bash mount and \\?\ resolves to the exact canonical workspace path
          for (const candidate of [gitBashPath, extendedPath]) {
            const desc = (await permissionDescriptor({
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "write",
              args: { filePath: candidate, content: "export const ok = true\n" },
            }))!
            expect(desc.scope.resource).toMatchObject({
              scope_type: "filesystem",
              operation: "write",
              paths: [canonicalInside],
            })
            expect(desc.scope.grant_pattern).toMatchObject({
              kind: "filesystem_workspace",
              operation: "write",
            })
            expect(
              PermissionAuthority.isWorkspaceAutoAdmitted({
                mode: "workspace_auto",
                providerKind: desc.providerKind,
                toolName: desc.toolName,
                effectClass: desc.effectClass,
                scope: desc.scope,
              }),
            ).toBe(true)
            expect(await resolveThroughExistingAncestor(candidate)).toBe(canonicalInside)
          }
        },
      })
    },
    60_000,
  )

  test("managedConfigDir, dynamic managed reload, {file:~\\...}, trusted_hook_projects, and Shell.fromEnv work across OSes", async () => {
    // 1. OS-specific system managed config directories
    expect(Config.managedConfigDir({ platform: "darwin", env: {} })).toBe("/Library/Application Support/opencorvus")
    expect(Config.managedConfigDir({ platform: "linux", env: {} })).toBe("/etc/opencorvus")
    expect(Config.managedConfigDir({ platform: "win32", env: {} })).toBe("C:\\ProgramData\\opencorvus")
    expect(Config.managedConfigDir({ platform: "win32", env: { ProgramData: "D:\\ProgramData" } })).toBe(
      "D:\\ProgramData\\opencorvus",
    )
    expect(Config.managedConfigDir({ platform: "win32", env: { PROGRAMDATA: "E:\\ProgramData" } })).toBe(
      "E:\\ProgramData\\opencorvus",
    )
    expect(
      Config.managedConfigDir({
        platform: "linux",
        env: { OPENCORVUS_TEST_MANAGED_CONFIG_DIR: "/custom/managed" },
      }),
    ).toBe("/custom/managed")

    // 2. Shell.fromEnv filters Windows native shells with or without .exe while preserving POSIX shells
    for (const filtered of [
      "powershell",
      "powershell.exe",
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "pwsh",
      "pwsh.exe",
      "cmd",
      "cmd.exe",
    ]) {
      expect(Shell.fromEnv(filtered, "win32")).toBeUndefined()
    }
    expect(Shell.fromEnv("C:\\Program Files\\Git\\bin\\bash.exe", "win32")).toBe(
      "C:\\Program Files\\Git\\bin\\bash.exe",
    )
    expect(Shell.fromEnv("/bin/zsh", "darwin")).toBe("/bin/zsh")

    // 3. Dynamic managed config directory reload, {file:~\...}, Windows case-equivalent canonical project check, and ~/ trusted_hook_projects
    const baseDir = await mkdtemp(path.join(os.tmpdir(), "oc-multi-os-config-"))
    const previousManagedDir = process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR
    const previousTestHome = process.env.OPENCORVUS_TEST_HOME
    try {
      const homeDir = path.join(baseDir, "home")
      const projectInHome = path.join(homeDir, "work", "demo-app")
      const managedA = path.join(baseDir, "managed-a")
      const managedB = path.join(baseDir, "managed-b")
      await mkdir(projectInHome, { recursive: true })
      await mkdir(managedA, { recursive: true })
      await mkdir(managedB, { recursive: true })
      await writeFile(path.join(homeDir, "token.txt"), "home-secret-value\n", "utf8")
      await writeFile(path.join(managedA, "opencorvus.jsonc"), JSON.stringify({ permission_mode: "ask" }), "utf8")
      await writeFile(path.join(managedB, "opencorvus.jsonc"), JSON.stringify({ permission_mode: "workspace_auto" }), "utf8")

      process.env.OPENCORVUS_TEST_HOME = homeDir

      // {file:~/...} and {file:~\...} both expand against Global.Path.home
      const substitutedPosix = await ConfigPaths.substitute(
        '{"username": "{file:~/token.txt}"}',
        path.join(projectInHome, ".opencorvus", "opencorvus.jsonc"),
      )
      const substitutedWindows = await ConfigPaths.substitute(
        '{"username": "{file:~\\token.txt}"}',
        path.join(projectInHome, ".opencorvus", "opencorvus.jsonc"),
      )
      expect(JSON.parse(substitutedPosix.text)).toEqual({ username: "home-secret-value" })
      expect(JSON.parse(substitutedWindows.text)).toEqual({ username: "home-secret-value" })

      // DeclarativeHooks.isProjectTrusted matches both ~/ and ~\ entries
      expect(DeclarativeHooks.isProjectTrusted(projectInHome, ["~/work/demo-app"])).toBe(true)
      expect(DeclarativeHooks.isProjectTrusted(projectInHome, ["~\\work\\demo-app"])).toBe(true)

      // Windows case-equivalent canonical project file check
      if (process.platform === "win32") {
        const projectConfigDir = path.join(projectInHome, ".opencorvus")
        await mkdir(projectConfigDir, { recursive: true })
        await writeFile(path.join(projectConfigDir, "opencorvus.jsonc"), "{}\n", "utf8")
        const upperCaseProject = projectInHome.toUpperCase()
        const canonical = await ConfigPaths.assertCanonicalProject(upperCaseProject, projectInHome)
        expect(canonical.toLowerCase()).toBe(path.join(projectConfigDir, "opencorvus.jsonc").toLowerCase())
      }

      // Dynamic managed directory reload reflects runtime changes without module reload
      await Instance.provide({
        directory: projectInHome,
        fn: async () => {
          process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR = managedA
          expect((await Config.get()).permission_mode).toBe("ask")

          process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR = managedB
          expect((await Config.get()).permission_mode).toBe("workspace_auto")
        },
      })
    } finally {
      if (previousManagedDir === undefined) delete process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR
      else process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR = previousManagedDir
      if (previousTestHome === undefined) delete process.env.OPENCORVUS_TEST_HOME
      else process.env.OPENCORVUS_TEST_HOME = previousTestHome
      await rm(baseDir, { recursive: true, force: true })
    }
  }, 60_000)
})
