import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import yargs from "yargs"
import { SandboxCommand } from "@/cli/cmd/sandbox"
import { ConfigPaths } from "@/config/paths"
import { Sandbox } from "@/sandbox"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("an unconfigured host without a sandbox reports full-access and an isolation warning", () => {
  const backend = Sandbox.detectBackend({ platform: "linux", whichFn: () => null })
  const policy = Sandbox.resolvePolicy(process.cwd(), { backend, env: {} })
  expect(Sandbox.describeEnforcement(policy, backend)).toMatchObject({
    backend: "none", requestedMode: "full-access", modeSource: "default",
    fileWriteEnforcement: "unconfined", shellFilesystemEnforcement: "unconfined",
    warning: "No local OS sandbox backend detected. Running in full-access mode without operating system isolation.",
  })
  const auto = Sandbox.resolvePolicy(process.cwd(), { backend, env: {}, securityPreset: "auto" })
  expect(Sandbox.describeEnforcement(auto, backend)).toMatchObject({
    requestedMode: "workspace-write", warning: expect.stringContaining("workspace-write"),
  })
})

test("sandbox check reads the target workspace and resolves explicit network, preset and mode flags", async () => {
  await using project = await memoryDirectory()
  const file = ConfigPaths.projectFile(project.path)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({
    security_preset: "full-access",
    sandbox: { require_kernel_isolation: true, protected_workspace_subpaths: ["fixtures"] },
  }))
  async function check(...options: string[]) {
    let json = ""
    using capture = spyOn(process.stdout, "write").mockImplementation(chunk => { json += String(chunk); return true })
    await yargs([]).command(SandboxCommand).exitProcess(false).parseAsync([
      "sandbox", "check", "--workspace", project.path, "--json", ...options,
    ])
    return JSON.parse(json)
  }
  expect(await check()).toMatchObject({
    securityPreset: "full-access", presetPermissionMode: "full_access",
    policy: { mode: "full-access", allowNetwork: true, networkSource: "explicit", requireKernelIsolation: true,
      protectedWorkspaceSubpaths: ["fixtures"] },
  })
  expect((await check("--no-network")).policy).toMatchObject({ allowNetwork: false, networkSource: "explicit" })
  expect(await check("--preset", "auto", "--mode", "read-only", "--network")).toMatchObject({
    securityPreset: "auto", presetPermissionMode: "workspace_auto",
    policy: { mode: "read-only", modeSource: "explicit", allowNetwork: true, networkSource: "explicit" },
  })
})
