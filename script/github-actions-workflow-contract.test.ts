import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { nativeReleasePlatforms } from "./release-platform-contract"
import { localBundleTargets, localTauriBundleConfig } from "./package-local"
import { overlayServerDistName } from "../packages/overlay/script/artifact-names"
import { cleanBuildDist } from "../packages/opencorvus/script/build-clean"
import { classifyCIPaths } from "./ci-scope"
import { chromiumProfile } from "./ci-chromium-sandbox"
import { selectBackendTestFiles } from "../packages/opencorvus/script/test-shard"
import { RELEASE_BUDGET_MINUTES } from "./release-automation"
import { NodeProcess } from "../packages/util/src/process-node"
import type { ProcessSpawnRequest } from "../packages/util/src/process"

async function workflowCommand(
  [executable, ...args]: string[],
  options: Pick<ProcessSpawnRequest, "cwd" | "env" | "stdout" | "stderr"> = {},
) {
  if (!executable) throw new Error("Workflow command is empty")
  const result = await NodeProcess.run({
    ...options,
    command: { executable, args },
    nothrow: true,
    windowsHide: true,
    deadlineAt: Date.now() + 30_000,
    maxOutputBytes: 16 * 1024 * 1024,
  })
  return { exitCode: result.receipt.exitCode, stdout: Buffer.from(result.stdout), stderr: Buffer.from(result.stderr) }
}

let resolvedBash: Promise<string> | undefined
function gitBash() {
  return (resolvedBash ??= resolveGitBash())
}

async function resolveGitBash(override = process.env.OPENCORVUS_GIT_BASH_PATH || process.env.GIT_BASH) {
  if (process.platform !== "win32") return "bash"
  async function checked(candidate: string) {
    if (!path.isAbsolute(candidate)) return
    const file = await fs.realpath(candidate).catch(() => undefined)
    if (
      !file ||
      path.basename(file).toLowerCase() !== "bash.exe" ||
      /[\\/](?:system32|sysnative|syswow64)[\\/]bash\.exe$/i.test(file)
    )
      return
    if ((await fs.stat(file)).isFile()) return file
  }
  if (override) {
    const file = await checked(override)
    if (!file) throw new Error("Invalid Git Bash override")
    return file
  }
  const exec = await workflowCommand(["git", "--exec-path"])
  const roots = new Set<string>()
  if (exec.exitCode === 0) roots.add(path.resolve(exec.stdout.toString().trim(), "../../.."))
  const installed = await workflowCommand(["where.exe", "git"])
  for (const file of installed.stdout.toString().split(/\r?\n/).filter(Boolean))
    roots.add(path.resolve(path.dirname(file), ".."))
  for (const root of roots) {
    for (const suffix of ["usr/bin/bash.exe", "bin/bash.exe"]) {
      const file = await checked(path.join(root, suffix))
      if (file) return file
    }
  }
  throw new Error("Git Bash not found. Set OPENCORVUS_GIT_BASH_PATH to a Git Bash executable.")
}

if (process.platform === "win32") {
  test("Git Bash accepts the installed override and reports a Windows subsystem launcher as invalid", async () => {
    const executable = await resolveGitBash(await gitBash())
    const probe = await workflowCommand([executable, "-c", "printf '%s' 'verified shell'"])
    expect([probe.exitCode, probe.stdout.toString()]).toEqual([0, "verified shell"])
    const launcher = path.join(process.env.SystemRoot!, "System32", "bash.exe")
    await expect(resolveGitBash(launcher)).rejects.toThrow("Invalid Git Bash override")
  })
}

type WorkflowStep = {
  id?: string
  if?: string
  name?: string
  shell?: string
  "working-directory"?: string
  "continue-on-error"?: boolean
  uses?: string
  run?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}

type WorkflowJob = {
  name?: string
  "timeout-minutes"?: number | string
  permissions?: Record<string, string>
  uses?: string
  with?: Record<string, unknown>
  secrets?: Record<string, string>
  concurrency?: Record<string, unknown>
  if?: string
  needs?: string | string[]
  outputs?: Record<string, string>
  strategy?: {
    "fail-fast"?: boolean
    matrix?: string | {
      include?: Array<{ runner: string; platform: string }>
      kind?: string[]
      shard?: string
      settings?: Array<{ name: string; host: string; timeoutMinutes?: number }>
    }
  }
  steps?: WorkflowStep[]
}

type Workflow = {
  on?: Record<string, unknown>
  env?: Record<string, string>
  permissions?: Record<string, string>
  concurrency?: Record<string, unknown>
  jobs?: Record<string, WorkflowJob>
}

const workflowRoot = path.join(import.meta.dir, "..", ".github", "workflows")

async function readWorkflow(file: string): Promise<Workflow> {
  return Bun.YAML.parse(await Bun.file(path.join(workflowRoot, file)).text()) as Workflow
}

describe("GitHub Actions workflow contract", () => {
  test("prepares the pinned Office browser before isolated backend checks in one job-owned directory", async () => {
    const workflow = await readWorkflow("test.yml")
    const steps = workflow.jobs?.unit?.steps ?? []
    const preparation = steps.findIndex(({ name }) => name === "Install pinned Office rendering browser")
    expect(preparation).toBeGreaterThan(steps.findIndex(({ name }) => name === "Select backend evidence root"))
    expect(preparation).toBeLessThan(steps.findIndex(({ name }) => name === "Run unit tests"))
    expect(steps[preparation]).toMatchObject({ "working-directory": "packages/opencorvus", "timeout-minutes": 10 })
    expect(steps[preparation]?.run).toContain("require('node:path').join(process.env.RUNNER_TEMP, 'opencorvus-office-browsers')")
    expect(steps[preparation]?.run).toContain('echo "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" >> "$GITHUB_ENV"')
    expect(steps[preparation]?.run).toContain('node "$playwright_cli" install chromium')
    expect(steps[preparation]?.run).toContain('require("playwright").chromium.executablePath()')
  })

  test("the backend test task receives the job's pinned Office browser directory", async () => {
    const cwd = path.resolve(import.meta.dir, "..")
    const plan = await workflowCommand(
      [process.execPath, "x", "--no-install", "turbo", "run", "test", "--filter=opencorvus", "--dry=json"],
      { cwd, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: path.join(os.tmpdir(), "opencorvus-office-browsers") } },
    )
    expect(plan.exitCode, plan.stderr.toString()).toBe(0)
    const tasks: Array<{ taskId: string; environmentVariables: { passthrough: string[] } }> = JSON.parse(plan.stdout.toString()).tasks
    const task = tasks.find(item => item.taskId === "opencorvus#test")!
    expect(task.environmentVariables.passthrough.map(entry => entry.split("=")[0])).toContain("PLAYWRIGHT_BROWSERS_PATH")
  }, 30_000)

  test("Office validation and release prepare the same scoped Linux browser sandbox", async () => {
    const temp = "/home/runner/work/_temp"
    const browser = temp + "/opencorvus-office-browsers/chromium-1255/chrome-linux64/chrome"
    expect(chromiumProfile(browser, temp)).toEqual(
      `abi <abi/4.0>,
include <tunables/global>

profile opencorvus-ci-chromium "${browser}" flags=(unconfined) {
  userns,
}
`,
    )
    for (const invalid of ["/usr/bin/chrome", browser.replace("1255", "*"), browser.replace("/_temp/", "/other/")]) {
      expect(() => chromiumProfile(invalid, temp)).toThrow("Expected the pinned Chromium executable")
    }
    for (const [file, name] of [
      ["test.yml", "Install pinned Office rendering browser"],
      ["build.yml", "Install Office preview renderer browser"],
    ] as const) {
      const workflow = await readWorkflow(file)
      const steps = Object.values(workflow.jobs ?? {}).flatMap(job => job.steps ?? [])
      const installer = steps.find(step => step.name === name)!
      expect(installer.run).toContain('bun "$GITHUB_WORKSPACE/script/ci-chromium-sandbox.ts"')
    }
  })

  test("local installer assembly retains the Docker payloads and delegates the macOS disk image", async () => {
    const dist = await fs.mkdtemp(path.join(os.tmpdir(), "overlay-targets-"))
    const payloads = nativeReleasePlatforms
      .filter(({ hostPlatform }) => hostPlatform === "linux")
      .map(({ architecture }) => path.join(dist, overlayServerDistName("linux", architecture), "opencorvus"))
    try {
      for (const payload of payloads) {
        await fs.mkdir(path.dirname(payload))
        await fs.writeFile(payload, path.basename(path.dirname(payload)))
      }
      await cleanBuildDist(dist)
      expect(await Promise.all(payloads.map(file => fs.readFile(file, "utf8")))).toEqual([
        "opencorvus-overlay-server-linux-x64", "opencorvus-overlay-server-linux-arm64",
      ])
      expect(localBundleTargets("darwin")).toEqual(["app"])
      expect(localTauriBundleConfig().bundle.createUpdaterArtifacts).toBe(false)
    } finally {
      await fs.rm(dist, { recursive: true, force: true })
    }
  })

  test("the native shards run the entire backend workspace inventory exactly once on each host", async () => {
    const repository = path.resolve(import.meta.dir, "..")
    const backend = "packages/opencorvus"
    const cwd = path.join(repository, backend)
    // The runner also discovers new, untracked tests during local development.
    const inventory = await workflowCommand([
      "git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", `${backend}/test/*.test.ts`,
    ], { cwd: repository })
    expect(inventory.exitCode).toBe(0)
    const files = inventory.stdout.toString().split("\0")
      .filter(file => file && file !== `${backend}/test/isolated-test-entry.test.ts`)
      .map(file => path.resolve(repository, file)).sort()
    const groups = ["1/4", "2/4", "3/4", "4/4"].map(shard => selectBackendTestFiles(cwd, [], shard))
    expect(groups.flat().sort()).toEqual(files)
    expect(groups.map(files => files.length)).toEqual([0, 1, 2, 3].map(i => Math.ceil((files.length - i) / 4)))
    const selection = [files.at(-1)!, files[0]!]
    expect(selectBackendTestFiles(cwd, selection, "1/1")).toEqual(selection)
    expect(() => selectBackendTestFiles(cwd, [], "5/4")).toThrow("Expected --shard=<part>/<total>")
    expect(() => selectBackendTestFiles(cwd, selection, "2/4")).toThrow("Selected backend files require a single shard")
  })

  test("budgets each native test matrix row for its measured host workload", async () => {
    const workflow = await readWorkflow("test.yml")
    const unit = workflow.jobs?.unit
    expect(unit?.["timeout-minutes"]).toBe("${{ matrix.settings.timeoutMinutes }}")
    expect(unit?.strategy).toMatchObject({
      matrix: {
        settings: [
          { name: "linux", host: "ubuntu-24.04", timeoutMinutes: 180 },
          { name: "macos", host: "macos-latest", timeoutMinutes: 180 },
          { name: "windows", host: "windows-latest", timeoutMinutes: 240 },
        ],
      },
    })
  })

  test("selects qualified installer files through the shared native transfer owner", async () => {
    const overlay = await readWorkflow("package-overlay.yml")
    for (const job of [overlay.jobs?.build, overlay.jobs?.["assemble-linux"]]) {
      const selection = job?.steps?.find(({ id }) => id === "transfer")
      expect(selection?.run).toBe('bun script/select-overlay-transfer.ts >> "$GITHUB_OUTPUT"')
      expect(selection?.env).toEqual({
        OVERLAY_TRANSFER_PLATFORM: "${{ inputs.platform }}",
        RELEASE_RUN_ID: "${{ inputs.release-run-id }}",
      })
      expect(job?.steps?.find(({ name }) => name === "Upload overlay artifact")?.with?.path).toBe(
        "${{ steps.transfer.outputs.paths }}",
      )
    }
    expect(overlay.jobs?.build?.steps?.find(({ id }) => id === "transfer")?.if).toBe("${{ !startsWith(inputs.platform, 'linux-') }}")
  })

  test("keeps complete release code in metadata checkouts while limiting evidence transfer", async () => {
    const native = await readWorkflow("build.yml")
    const website = await readWorkflow("deploy-opencorvus-com.yml")
    for (const job of [native.jobs?.["publish-release-assets"], native.jobs?.["publish-release"], website.jobs?.["resolve-source"]]) {
      expect(job?.steps?.find(({ uses }) => uses?.startsWith("actions/checkout@"))?.with).toEqual({
        "persist-credentials": false,
        "sparse-checkout": "/*\n!/specs/\n",
        "sparse-checkout-cone-mode": false,
      })
    }
  })

  test("lets native preflight establish the dependency cache used by canonical Intel builds", async () => {
    const workflow = await readWorkflow("package-overlay.yml")
    expect(workflow.jobs?.build?.steps?.find(({ uses }) => uses === "Swatinem/rust-cache@v2")?.with).toEqual({
      workspaces: "packages/overlay/src-tauri -> target",
      "save-if": "${{ inputs.platform != 'darwin-x64' || inputs.release-run-id == '' }}",
    })
  })

  test("passes the CI policy marker across every Ubuntu installer privilege boundary", async () => {
    const calls: string[] = []
    for (const file of (await fs.readdir(workflowRoot)).filter((file) => file.endsWith(".yml"))) {
      const workflow = await readWorkflow(file)
      for (const job of Object.values(workflow.jobs ?? {})) {
        for (const step of job.steps ?? []) if (step.run?.includes("install-ubuntu-packages.sh")) calls.push(step.run)
      }
    }
    const setup = Bun.YAML.parse(await Bun.file(path.join(workflowRoot, "../actions/setup-overlay-runtime/action.yml")).text()) as {
      runs: { steps: WorkflowStep[] }
    }
    for (const step of setup.runs.steps) if (step.run?.includes("install-ubuntu-packages.sh")) calls.push(step.run)
    expect(calls).toHaveLength(6)
    for (const call of calls) expect(call).toContain("sudo --preserve-env=GITHUB_ACTIONS bash ")
    const native = await readWorkflow("build.yml")
    expect(native.jobs?.prepare?.steps?.find(({ name }) => name === "Verify Ubuntu policy through sudo")).toEqual({
      name: "Verify Ubuntu policy through sudo", run: "bun test ./script/install-ubuntu-packages.test.ts",
    })
  })

  test("retains product inputs in native helpers and current documentation in release preparation", async () => {
    const native = await readWorkflow("build.yml")
    const overlay = await readWorkflow("package-overlay.yml")
    const debug = await readWorkflow("build-overlays.yml")
    const jobs = [
      native.jobs?.deadline,
      native.jobs?.["package-cli"],
      overlay.jobs?.build,
      overlay.jobs?.["bundle-linux"],
      overlay.jobs?.["assemble-linux"],
      debug.jobs?.["select-platforms"],
    ]
    for (const job of jobs) {
      expect(job?.steps?.find(({ uses }) => uses?.startsWith("actions/checkout@"))?.with).toEqual({
        "persist-credentials": false,
        "sparse-checkout": "/*\n!/specs/\n",
        "sparse-checkout-cone-mode": false,
      })
    }
    expect(native.jobs?.prepare?.steps?.find(({ uses }) => uses?.startsWith("actions/checkout@"))?.with).toEqual({
      "persist-credentials": false,
      "sparse-checkout": "/*\n!/specs/artifacts/\n",
      "sparse-checkout-cone-mode": false,
    })
  })

  test("keeps complete production inputs in website auxiliary jobs within the shared release budget", async () => {
    const workflow = await readWorkflow("deploy-opencorvus-com.yml")
    for (const id of ["deadline", "archive-determinism", "sign-and-deploy"]) {
      const checkout = workflow.jobs?.[id]?.steps?.find(({ uses }) => uses?.startsWith("actions/checkout@"))
      expect(checkout?.with).toEqual({
        "persist-credentials": false,
        ...(id === "deadline" ? {} : { ref: "${{ needs.resolve-source.outputs.source-sha }}" }),
        "sparse-checkout": "/*\n!/specs/\n",
        "sparse-checkout-cone-mode": false,
      })
    }
  })

  test("qualifies website archives through the prepared isolated backend runner", async () => {
    const workflow = await readWorkflow("deploy-opencorvus-com.yml")
    expect(
      workflow.jobs?.["archive-determinism"]?.steps?.filter(({ run }) => run).map(({ name, run }) => ({ name, run })),
    ).toEqual([
      { name: "Install frozen dependencies", run: "bun install --frozen-lockfile --no-progress --ignore-scripts" },
      { name: "Build SDK dependency", run: "bun run --cwd packages/sdk/js build" },
      {
        name: "Verify fixed canonical archive bytes",
        run: "bun packages/opencorvus/script/run-tests.ts test/expert-squad/static-distribution-archive.test.ts",
      },
    ])
  })

  test("passes every packaged profile and bundle to the qualification checker", async () => {
    const workflow = await readWorkflow("build.yml")
    const run = workflow.jobs?.["package-cli"]?.steps?.find(
      ({ name }) => name === "Verify packaged Work Artifact lifecycle",
    )?.run
    if (!run) throw new Error("Packaged Work Artifact qualification step is missing")
    const temporary = path.resolve(os.tmpdir())
    const root = await fs.mkdtemp(path.join(temporary, "opencorvus-workflow-profiles-"))
    const bundles = ["opencorvus-linux-x64", "opencorvus-linux-x64-baseline"]
    const profiles = ["office.presentation@1", "office.document@1", "office.spreadsheet@1"]
    try {
      for (const bundle of bundles) await fs.mkdir(path.join(root, "packages/opencorvus/dist", bundle), { recursive: true })
      const capture = String.raw`bun() {
        printf '%s\0' "$@" >> "$OPENCORVUS_WORKFLOW_CALLS"
        printf '%s\n' '{"workflow_fixture":true}'
      }`
      const bash = await gitBash()
      const result = await workflowCommand([bash, "-e", "-o", "pipefail", "-c",
        `${capture}\n${run.replaceAll("${{ matrix.platform }}", "linux-x64")}`,
      ], {
        cwd: root,
        env: {
          ...process.env,
          PATH: process.platform === "win32"
            ? `${path.dirname(bash)}${path.delimiter}${process.env.PATH ?? ""}`
            : process.env.PATH,
          OPENCORVUS_WORKFLOW_CALLS: "calls.bin",
          GITHUB_STEP_SUMMARY: "summary.md",
        },
        stdout: "pipe",
        stderr: "pipe",
      })
      expect({ exit: result.exitCode, stderr: result.stderr.toString() }).toEqual({ exit: 0, stderr: "" })
      const args = (await fs.readFile(path.join(root, "calls.bin"), "utf8")).split("\0").slice(0, -1)
      expect(args).toHaveLength(bundles.length * profiles.length * 5)
      const calls = Array.from({ length: args.length / 5 }, (_, index) => args.slice(index * 5, index * 5 + 5))
      expect(calls).toEqual(bundles.flatMap((bundle) => profiles.map((profile) => [
        "packages/opencorvus/script/check-work-artifact-profile.ts", "--profile", profile,
        "--package-root", `packages/opencorvus/dist/${bundle}`,
      ])))
      const evidence = await Promise.all(bundles.flatMap((bundle) => profiles.map(async (profile) =>
        JSON.parse(await fs.readFile(path.join(root, "packages/opencorvus/dist",
          `work-artifact-qualification-${bundle}-${profile}.json`), "utf8")),
      )))
      expect(evidence).toEqual(Array.from({ length: 6 }, () => ({ workflow_fixture: true })))
    } finally {
      if (path.dirname(root) !== temporary || !path.basename(root).startsWith("opencorvus-workflow-profiles-")) {
        throw new Error(`Unexpected workflow fixture root: ${root}`)
      }
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  for (const { name, input, files } of [
    { name: "an empty selection", input: "", files: [] },
    { name: "blank LF and CRLF lines", input: "\r\n\n\r\n", files: [] },
    { name: "LF paths with spaces", input: "test/one.test.ts\ntest/case with spaces.test.ts", files: ["test/one.test.ts", "test/case with spaces.test.ts"] },
    { name: "CRLF paths with blank lines", input: "test/one.test.ts\r\n\r\ntest/case with spaces.test.ts\r\n", files: ["test/one.test.ts", "test/case with spaces.test.ts"] },
  ]) {
    test(`passes ${name} to the exact selected-test runner argv`, async () => {
      const workflow = await readWorkflow("test.yml")
      const step = workflow.jobs?.unit?.steps?.find(({ name }) => name === "Run unit tests")
      if (!step?.run) throw new Error("CI unit runner step is missing")
      const bash = await gitBash()
      const result = await workflowCommand([bash, "-e", "-o", "pipefail", "-c", `bunx() { printf '%s\\0' "$@"; }\n${step.run}`], {
        env: { ...process.env, SELECTED_TEST_FILES: input, TEST_SHARD: input ? "1/1" : "3/4" }, stdout: "pipe", stderr: "pipe",
      })
      expect(result.exitCode, result.stderr.toString()).toBe(0)
      expect(result.stdout.toString().split("\0").slice(0, -1)).toEqual([
        "turbo", "run", "test", "--filter=opencorvus", "--log-order=stream", "--", input ? "--shard=1/1" : "--shard=3/4", ...files,
      ])
    })
  }

  test("release automation and identity checks run after frozen dependency preparation in every job", async () => {
    for (const file of ["build.yml", "deploy-opencorvus-com.yml"]) {
      const workflow = await readWorkflow(file)
      for (const [job, definition] of Object.entries(workflow.jobs ?? {})) {
        const steps = definition.steps ?? []
        const firstConsumer = steps.findIndex(({ run }) =>
          /script\/(?:release-automation|verify-release-identity|check-release-notes|sync-version)\.ts/.test(run ?? ""),
        )
        if (firstConsumer < 0) continue
        const prepared = steps.slice(0, firstConsumer).some(({ uses, run, with: inputs, if: condition }) =>
          !condition && (
            (uses === "./.github/actions/setup-bun" && (inputs?.install_dependencies ?? "true") === "true") ||
            run === "bun install --frozen-lockfile --no-progress --ignore-scripts"
          ),
        )
        expect(prepared, `${file} / ${job}`).toBe(true)
      }
    }
  })

  test("shared Bun setup installs the frozen graph and manages the Unix cache before native work", async () => {
    const setup = Bun.YAML.parse(
      await Bun.file(path.join(workflowRoot, "../actions/setup-bun/action.yml")).text(),
    ) as { inputs: Record<string, { default: string }>; runs: { steps: WorkflowStep[] } }
    expect(setup.inputs.install_dependencies?.default).toBe("true")
    expect(setup.runs.steps.find(({ name }) => name === "Install dependencies")).toEqual({
      name: "Install dependencies",
      if: "${{ inputs.install_dependencies == 'true' }}",
      run: "bun install --frozen-lockfile --no-progress --ignore-scripts",
      shell: "bash",
      env: { HUSKY: "0" },
    })
    expect(setup.runs.steps.find(({ name }) => name === "Restore Bun dependencies")).toMatchObject({
      if: "runner.os == 'Linux' || runner.os == 'macOS'",
      uses: "actions/cache/restore@v6",
      with: { path: "~/.bun/install/cache", key: "${{ runner.os }}-bun-${{ hashFiles('bun.lock') }}" },
    })
    expect(setup.runs.steps.find(({ name }) => name === "Save Bun dependencies")).toMatchObject({
      if: "${{ inputs.install_dependencies == 'true' && (runner.os == 'Linux' || (runner.os == 'macOS' && runner.arch != 'X64')) && steps.bun-cache.outputs.cache-hit != 'true' }}",
      uses: "actions/cache/save@v6",
      with: { path: "~/.bun/install/cache", key: "${{ steps.bun-cache.outputs.cache-primary-key }}" },
    })
    const names = setup.runs.steps.map(({ name }) => name)
    expect(names.indexOf("Save Bun dependencies")).toBeGreaterThan(names.indexOf("Install dependencies"))
  })

  test("every native packaging caller grants the reusable workflow's required permissions", async () => {
    const callee = await readWorkflow("package-overlay.yml")
    const callers: string[] = []
    for (const file of (await fs.readdir(workflowRoot)).filter((file) => file.endsWith(".yml"))) {
      const workflow = await readWorkflow(file)
      for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
        if (job.uses !== "./.github/workflows/package-overlay.yml") continue
        callers.push(`${file}:${id}`)
        expect(job.permissions ?? workflow.permissions, `${file}:${id}`).toEqual(callee.permissions)
      }
    }
    expect(callers.sort()).toEqual(["build-overlays.yml:build-overlay", "build.yml:package-overlay"])
  })

  test("executes complete native and website outcome contracts under the shared deadline owners", async () => {
    const release = await readWorkflow("build.yml")
    const website = await readWorkflow("deploy-opencorvus-com.yml")
    expect(release.jobs?.deadline?.["timeout-minutes"]).toBe(RELEASE_BUDGET_MINUTES + 1)
    expect(website.jobs?.deadline?.["timeout-minutes"]).toBe(RELEASE_BUDGET_MINUTES + 1)
    expect(release.jobs?.["publish-release"]?.["timeout-minutes"]).toBe(RELEASE_BUDGET_MINUTES)
    expect(release.jobs?.deadline?.steps?.at(-1)?.run).toBe("bun script/release-automation.ts watch-release")
    expect(website.jobs?.deadline?.steps?.at(-1)).toMatchObject({
      env: { RELEASE_RUN_ID: "${{ inputs.release_run_id || github.run_id }}" },
      run: "bun script/release-automation.ts watch-website",
    })
    const bash = await gitBash()
    for (const scenario of [
      { workflow: release, env: { PREPARE: "success", OVERLAY: "success", CLI: "success", ASSETS: "success", PUBLICATION: "success" }, exit: 0 },
      { workflow: release, env: { PREPARE: "success", OVERLAY: "failure", CLI: "success", ASSETS: "success", PUBLICATION: "skipped" }, exit: 1 },
      { workflow: release, env: { PREPARE: "success", OVERLAY: "success", CLI: "success", ASSETS: "success", PUBLICATION: "failure" }, exit: 1 },
      { workflow: website, env: { SOURCE: "success", ARCHIVES: "success", BUILD: "success", DEPLOY: "success", DEPLOY_REQUIRED: "true" }, exit: 0 },
      { workflow: website, env: { SOURCE: "success", ARCHIVES: "success", BUILD: "success", DEPLOY: "failure", DEPLOY_REQUIRED: "true" }, exit: 1 },
      { workflow: website, env: { SOURCE: "success", ARCHIVES: "success", BUILD: "success", DEPLOY: "skipped", DEPLOY_REQUIRED: "false" }, exit: 0 },
    ]) {
      const resultJob = scenario.workflow.jobs?.result
      expect(resultJob?.if).toBe("${{ !cancelled() }}")
      const result = await workflowCommand([bash, "-e", "-o", "pipefail", "-c", resultJob!.steps![0]!.run!], {
        env: { ...process.env, ...scenario.env }, stdout: "pipe", stderr: "pipe",
      })
      expect(result.exitCode, result.stderr.toString()).toBe(scenario.exit)
    }
  })

  test("native packaging retains the shared deadline owner's full window through artifact upload", async () => {
    const release = await readWorkflow("build.yml")
    const overlay = await readWorkflow("package-overlay.yml")
    for (const job of [release.jobs?.["package-cli"], overlay.jobs?.build, overlay.jobs?.["bundle-linux"]]) {
      expect(job?.["timeout-minutes"]).toBe(RELEASE_BUDGET_MINUTES + 1)
    }
    expect(overlay.jobs?.build?.steps?.find(({ name }) => name === "Upload overlay artifact")?.with).toMatchObject({
      name: "overlay-${{ inputs.platform }}",
      "if-no-files-found": "error",
      "compression-level": 0,
      overwrite: true,
    })
    expect(overlay.jobs?.build?.steps?.find(({ name }) => name === "Verify remaining release budget")).toMatchObject({
      if: "${{ inputs.release-run-id != '' }}",
      env: { RELEASE_RUN_ID: "${{ inputs.release-run-id }}" },
      run: "bun script/release-automation.ts check",
    })
  })

  test("executes the required CI checker for full, documentation, failed and cancelled outcomes", async () => {
    const workflow = await readWorkflow("test.yml")
    const checker = workflow.jobs?.required?.steps?.find(({ name }) => name === "Verify applicable checks passed")?.run
    expect(typeof checker).toBe("string")
    const bash = await gitBash()
    for (const input of [
      {
        scope: classifyCIPaths(["CHANGELOG.md"]),
        unit: "success",
        services: "failure",
        verify: "success",
        event: "push",
        review: "skipped",
        exit: 1,
      },
      {
        scope: "code",
        unit: "success",
        services: "success",
        verify: "success",
        event: "push",
        review: "skipped",
        exit: 0,
      },
      {
        scope: "docs",
        unit: "skipped",
        services: "skipped",
        verify: "success",
        event: "pull_request",
        review: "success",
        exit: 0,
      },
      {
        scope: "code",
        unit: "failure",
        services: "success",
        verify: "success",
        event: "push",
        review: "skipped",
        exit: 1,
      },
      {
        scope: "code",
        unit: "cancelled",
        services: "success",
        verify: "success",
        event: "push",
        review: "skipped",
        exit: 1,
      },
      {
        scope: "docs",
        unit: "skipped",
        services: "skipped",
        verify: "failure",
        event: "push",
        review: "skipped",
        exit: 1,
      },
      {
        scope: "docs",
        unit: "skipped",
        services: "skipped",
        verify: "success",
        event: "pull_request",
        review: "failure",
        exit: 1,
      },
    ]) {
      for (const audit of ["success", "failure", "cancelled", "skipped"]) {
        const result = await workflowCommand([bash, "-e", "-c", checker!], {
          env: {
            ...process.env,
            AUDIT: audit,
            VERIFY: input.verify,
            SCOPE: input.scope,
            UNIT: input.unit,
            SERVICES: input.services,
            GITHUB_EVENT_NAME: input.event,
            DEPENDENCY_REVIEW: input.review,
          },
        })
        expect(result.exitCode).toBe(audit === "success" ? input.exit : 1)
      }
    }
  }, 30_000)

  test("retains every ordinary verification once and limits CodeQL by source and ref", async () => {
    const ci = await readWorkflow("test.yml")
    const verify = ci.jobs?.verify?.steps ?? []
    const services = ci.jobs?.services?.steps ?? []
    const unit = ci.jobs?.unit?.steps ?? []
    // Check mandatory invocations independently of step grouping and unrelated additions.
    function requiredRun(steps: WorkflowStep[], command: string, condition?: string, cwd?: string) {
      const calls = steps.flatMap((step) => (step.run ?? "").split("\n")
        .filter((line) => line.trim() === command).map(() => step))
      expect(calls, command).toHaveLength(1)
      const step = calls[0]!
      expect([step.if, step["working-directory"], step["continue-on-error"] ?? false], command)
        .toEqual([condition, cwd, false])
      return steps.indexOf(step)
    }
    const code = "needs.changes.outputs.scope == 'code'"
    for (const script of ["script/secret-scan.ts", "docs:check", "check:architecture-index"]) {
      requiredRun(verify, `bun run ${script}`)
    }
    for (const script of [
      "typecheck", "check:dead-code", "check:package-topology", "check:module-topology",
      "check:release-mutation-topology", "check:process-package-publication", "api:routes-check",
      "check:control-lease-owners", "check:control-state-redundancy", "--cwd packages/opencorvus build --single",
    ]) requiredRun(verify, `bun run ${script}`, code)
    for (const script of ["sync-version.ts --check", "generate.ts", "generated-artifacts.ts --check-clean-worktree"]) {
      requiredRun(verify, `bun ./script/${script}`, code)
    }
    const workflowTests = verify.find(({ name }) => name === "Verify CI and release workflow contracts")
    expect(workflowTests?.if).toBe(code)
    expect(workflowTests?.run?.split(/\s+/)).toEqual(expect.arrayContaining([
      "bun", "test", "./script/ci-scope.test.ts", "./script/github-actions-workflow-contract.test.ts",
      "./script/install-ubuntu-packages.test.ts", "./script/i18next-resource-contract.test.ts",
      "./packages/web/test/dependency-security.test.ts",
    ]))
    const windows = "runner.os == 'Windows'"
    const manifest = "packages/opencorvus/native/process-supervisor/Cargo.toml"
    const native = requiredRun(unit, `cargo test --locked --offline --manifest-path ${manifest}`, `${windows} && startsWith(matrix.shard, '1/')`)
    requiredRun(unit, `cargo clippy --locked --offline --manifest-path ${manifest} --all-targets -- -D warnings`, `${windows} && startsWith(matrix.shard, '1/')`)
    expect(native).toBeGreaterThan(requiredRun(unit, "bun packages/opencorvus/script/prepare-test-process-supervisor.ts", windows))
    expect(unit[native]?.run?.trim().split("\n")[0]).toBe(`cargo fetch --locked --manifest-path ${manifest}`)
    const firstWindows = `${windows} && startsWith(matrix.shard, '1/')`
    expect(requiredRun(unit, "bun run check:process-package-publication", firstWindows)).toBeGreaterThan(native)
    const firstDesktop = "(runner.os == 'Windows' || runner.os == 'macOS') && startsWith(matrix.shard, '1/')"
    const overlay = requiredRun(unit, "bun run --cwd packages/opencorvus build --overlay-server --single", firstDesktop)
    requiredRun(unit, "cargo clippy --locked --manifest-path packages/opencorvus/native/project-index/Cargo.toml --all-targets -- -D warnings", firstDesktop)
    requiredRun(unit, "cargo test --locked --manifest-path packages/opencorvus/native/project-index/Cargo.toml", firstDesktop)
    expect(requiredRun(unit,
      "cargo test --locked --manifest-path packages/overlay/src-tauri/Cargo.toml --features tauri/custom-protocol macos_webview_keyboard",
      "runner.os == 'macOS' && startsWith(matrix.shard, '1/')",
    )).toBeGreaterThan(overlay)
    expect(requiredRun(unit,
      "cargo test --locked --manifest-path packages/overlay/src-tauri/Cargo.toml --features tauri/custom-protocol -- platform::tests:: supervisor::tests::shutdown:: supervisor::tests::readiness:: occurrence::tests:: recover",
      "runner.os == 'macOS' && startsWith(matrix.shard, '1/')",
    )).toBeGreaterThan(overlay)
    expect(overlay).toBeGreaterThan(native)
    for (const flags of ["--features tauri/custom-protocol", "--no-default-features"]) {
      const check = `cargo clippy --locked --manifest-path packages/overlay/src-tauri/Cargo.toml ${flags} --all-targets -- -D warnings`
      expect(requiredRun(unit, check, firstDesktop)).toBeGreaterThan(overlay)
      expect(requiredRun(services, check)).toBeGreaterThan(requiredRun(services, "bun run --cwd packages/opencorvus build --overlay-server --single"))
    }
    requiredRun(services, "cargo clippy --locked --manifest-path packages/opencorvus/native/project-index/Cargo.toml --all-targets -- -D warnings")
    expect(requiredRun(unit, "cargo test --locked --manifest-path packages/overlay/src-tauri/Cargo.toml --features tauri/custom-protocol", firstWindows))
      .toBeGreaterThan(overlay)
    expect(native).toBeLessThan(unit.findIndex(({ name }) => name === "Run unit tests"))
    const inventory = unit.find(({ name }) => name === "Run non-UI release and package contract inventory")
    expect(inventory?.if).toBe("runner.os == 'Linux' && startsWith(matrix.shard, '1/')")
    expect(inventory?.run?.split(/\s+/)).toEqual(expect.arrayContaining([
      "bun", "test", "./packages/opencorvus/test/wave58-module-topology-guard.test.ts",
      "./script/release-asset-contract.test.ts",
      "./script/release-dispatch.test.ts",
      "./script/release-mutation-topology.test.ts",
      "./script/sync-version.test.ts",
      "./script/artifact-read-contract.test.ts",
      "./script/racknerd-recovery.test.ts",
    ]))
    expect(ci.jobs?.audit?.steps).toEqual([
      {
        name: "Checkout repository",
        uses: "actions/checkout@v6",
        with: { "persist-credentials": false },
      },
      {
        name: "Setup Bun",
        uses: "./.github/actions/setup-bun",
        with: { install_dependencies: "false" },
      },
      { name: "Audit locked dependencies", run: "bun audit" },
    ])
    expect(ci.jobs?.required?.steps?.find(({ name }) => name === "Verify applicable checks passed")?.env?.AUDIT).toBe(
      "${{ needs.audit.result }}",
    )
    expect(ci.jobs?.unit?.steps?.find(({ name }) => name === "Run utility filesystem tests")?.run).toBe(
      "bun run --cwd packages/util test",
    )
    expect(ci.jobs?.unit?.steps?.find(({ uses }) => uses === "./.github/actions/setup-bun")?.with).toEqual({
      prepare_sdk: "true",
    })
    expect(ci.jobs?.services?.if).toBe("needs.verify.outputs.scope == 'code'")
    requiredRun(services, "bun test ./test", undefined, "packages/transport-protocol")
    requiredRun(services, "bun run test", undefined, "packages/overlay")
    for (const script of ["check:i18n", "check:css-tokens", "check:renderer-surface", "build:vite"]) {
      requiredRun(services, `bun run --cwd packages/overlay ${script}`)
    }
    requiredRun(services, "bun run --cwd packages/sdk/js test")
    requiredRun(services, "bun run --cwd packages/channel-runtime test")
    for (const suite of [
      "webhook-defaults",
      "round8-endpoint-validation",
      "round13-18292-channel-config-remediation",
      "round19-webhook-path",
    ]) requiredRun(services, `bun test --cwd packages/channel-config ./test/${suite}.test.ts`)
    requiredRun(services, "bun test ./script/desktop-update-manifest.test.ts ./script/settle-desktop-update-channel.test.ts ./packages/script/test/version.test.ts")
    requiredRun(services, "bun test ./script/generate-website-download-manifest.test.ts ./script/website-download-manifest.test.ts ./script/release-automation.test.ts ./packages/web/test/landing-downloads.test.ts")
    const build = requiredRun(services, "bun run --cwd packages/opencorvus build --overlay-server --single")
    for (const flags of ["", " --no-default-features"]) {
      expect(requiredRun(services, `cargo test --locked --manifest-path packages/overlay/src-tauri/Cargo.toml${flags}`))
        .toBeGreaterThan(build)
    }
    const codeql = await readWorkflow("codeql.yml")
    expect(codeql.on).toEqual({
      push: { branches: ["main"], "paths-ignore": ["docs/**/*.md", "specs/**/*.md", "*.md"] },
      pull_request: { "paths-ignore": ["docs/**/*.md", "specs/**/*.md", "*.md"] },
      schedule: [{ cron: "17 2 * * 2" }],
      workflow_dispatch: null,
    })
    expect(codeql.concurrency).toEqual({
      group: "codeql-${{ github.event_name == 'workflow_dispatch' && github.run_id || github.ref }}",
      "cancel-in-progress": true,
    })
  })

  test("shares one native overlay workflow with independent Linux format jobs and complete assembly", async () => {
    const release = await readWorkflow("build.yml")
    const debug = await readWorkflow("build-overlays.yml")
    const overlay = await readWorkflow("package-overlay.yml")
    expect([release.jobs?.["package-overlay"]?.uses, debug.jobs?.["build-overlay"]?.uses]).toEqual([
      "./.github/workflows/package-overlay.yml",
      "./.github/workflows/package-overlay.yml",
    ])
    expect(debug.jobs?.["build-overlay"]?.needs).toBe("select-platforms")
    expect(debug.jobs?.["build-overlay"]?.strategy?.matrix).toBe("${{ fromJSON(needs.select-platforms.outputs.matrix) }}")
    expect(debug.jobs?.["select-platforms"]?.steps?.find(({ id }) => id === "selection")).toMatchObject({
      env: { OVERLAY_BUILD_PLATFORM: "${{ inputs.platform }}" },
      run: 'bun script/overlay-build-selection.ts >> "$GITHUB_OUTPUT"',
    })
    const jobs = overlay.jobs!
    expect(jobs.build?.steps?.find(({ name }) => name === "Package GUI installers")?.run).toContain(
      "tee .scratch/installer-diagnostics/package.log",
    )
    expect(jobs.build?.steps?.find(({ name }) => name === "Retain failed installer diagnostics")?.with).toMatchObject({
      name: "installer-diagnostics-${{ inputs.platform }}",
      "retention-days": "${{ inputs.retention-days }}",
    })
    expect(jobs["bundle-linux"]?.needs).toBe("build")
    expect(jobs["bundle-linux"]?.strategy).toEqual({ "fail-fast": false, matrix: { kind: ["deb", "rpm", "appimage"] } })
    expect(jobs.build?.outputs).toEqual({ "input-artifact-id": "${{ steps.input-upload.outputs.artifact-id }}" })
    expect(jobs.build?.steps?.find(({ name }) => name === "Compile Linux installer input")?.run).toContain(
      "package:gui-installer-matrix --build-only",
    )
    for (const job of ["bundle-linux", "assemble-linux"]) {
      expect(jobs[job]?.steps?.find(({ uses }) => uses === "actions/download-artifact@v8")?.with).toEqual({
        "artifact-ids": "${{ needs.build.outputs.input-artifact-id }}",
        path: ".scratch/gui-input",
        "merge-multiple": true,
      })
    }
    expect(jobs["bundle-linux"]?.steps?.find(({ name }) => name === "Bundle one Linux format")?.run).toContain(
      'script/build.ts --bundle "$BUNDLE_KIND"',
    )
    expect(jobs["bundle-linux"]?.steps?.find(({ name }) => name === "Retain completed Linux format")?.with).toEqual({
      name: "gui-bundle-${{ inputs.platform }}-${{ matrix.kind }}",
      path: "gui-bundle-${{ matrix.kind }}.tar",
      "if-no-files-found": "error",
      "compression-level": 0,
      overwrite: true,
      "retention-days": "${{ inputs.retention-days }}",
    })
    expect(jobs["assemble-linux"]?.needs).toEqual(["build", "bundle-linux"])
    expect(
      jobs["assemble-linux"]?.steps?.find(({ name }) => name === "Assemble and validate complete installer row")?.run,
    ).toContain("package:gui-installer-matrix --skip-build")
    expect(jobs["assemble-linux"]?.steps?.find(({ uses }) => uses === "actions/upload-artifact@v7")?.with?.name).toBe(
      "overlay-${{ inputs.platform }}",
    )
    expect(jobs.build?.steps?.find(({ name }) => name === "Verify version alignment")?.run).toBe(
      'bun ./script/sync-version.ts ${VERSION:+"$VERSION"} --check',
    )
  })

  test("retains first-run evidence at the packaging runtime and stages the two package families", async () => {
    const release = await readWorkflow("build.yml")
    const build = await readWorkflow("test.yml")
    const overlay = await readWorkflow("package-overlay.yml")
    const evidence = [build.jobs?.verify, overlay.jobs?.build, release.jobs?.["package-cli"]].map((job) =>
      job?.steps?.find((step) => step.name === "Retain failed native first-run diagnostics"),
    )
    expect(evidence.map((step) => ({ if: step?.if, uses: step?.uses, with: step?.with }))).toEqual(
      [
        "failed-native-first-run",
        "first-run-diagnostics-overlay-${{ inputs.platform }}",
        "first-run-diagnostics-cli-${{ matrix.platform }}",
      ].map((name, index) => ({
        if: "failure() && steps.native-evidence.outputs.path != ''",
        uses: "actions/upload-artifact@v7",
        with: {
          name,
          path: "${{ steps.native-evidence.outputs.path }}",
          "compression-level": 0,
          "include-hidden-files": true,
          "if-no-files-found": "ignore",
          "retention-days": index === 1 ? "${{ inputs.retention-days }}" : 7,
          ...(index === 1 ? { overwrite: true } : {}),
        },
      })),
    )
    expect([build.jobs?.verify, overlay.jobs?.build, release.jobs?.["package-cli"]].map((job) =>
      job?.steps?.find((step) => step.id === "native-evidence")))
      .toEqual([false, false, true].map((workArtifacts) => ({
        name: "Archive failed native first-run diagnostics",
        if: "failure()",
        id: "native-evidence",
        run: "bun ./script/archive-runtime-evidence.ts .scratch/package-runtime/tmp opencorvus-first-run-" + (workArtifacts ? " work-artifact-" : ""),
      })))
    expect(
      release.jobs?.["publish-release-assets"]?.steps
        ?.filter((step) => step.uses === "actions/download-artifact@v8")
        .map((step) => step.with),
    ).toEqual([{ pattern: "{cli,overlay}-*", path: "/tmp/release-assets" }])
  })

  test("backend diagnostics select the physical temporary root and retain each failed platform attempt", async () => {
    const workflow = await readWorkflow("test.yml")
    const steps = workflow.jobs?.unit?.steps ?? []
    const selector = steps.find((step) => step.id === "test-evidence")
    const retention = steps.find((step) => step.name === "Retain failed backend evidence")
    const temporary = await fs.realpath(os.tmpdir())
    const root = await fs.realpath(await fs.mkdtemp(path.join(temporary, "opencorvus-workflow-evidence-")))
    try {
      const selectedTemporary = path.join(root, "selected-temporary")
      await fs.mkdir(selectedTemporary)
      const environment = { ...process.env, TEMP: selectedTemporary, TMP: selectedTemporary, TMPDIR: selectedTemporary }
      const bash = await gitBash()
      const result = await workflowCommand([bash, "-e", "-o", "pipefail", "-c", selector!.run!], {
        cwd: root,
        env: { ...environment, GITHUB_OUTPUT: "evidence.out" },
        stdout: "pipe",
        stderr: "pipe",
      })
      expect({ exit: result.exitCode, stderr: result.stderr.toString() }).toEqual({ exit: 0, stderr: "" })
      expect(await fs.readFile(path.join(root, "evidence.out"), "utf8")).toBe(
        `path=${selectedTemporary.split(path.sep).join("/")}\n`,
      )
      const repository = path.resolve(import.meta.dir, "..")
      const configuration = JSON.parse(await fs.readFile(path.join(repository, "turbo.json"), "utf8"))
      const { packageManager } = JSON.parse(await fs.readFile(path.join(repository, "package.json"), "utf8"))
      await fs.writeFile(path.join(root, "package.json"), JSON.stringify({
        name: "ci-evidence-root-probe", private: true, packageManager, scripts: { probe: "node probe.cjs" },
      }))
      await fs.writeFile(path.join(root, "turbo.json"), JSON.stringify({ ...configuration, tasks: { probe: { cache: false } } }))
      await fs.writeFile(path.join(root, "probe.cjs"),
        'const fs=require("node:fs"),os=require("node:os");fs.writeFileSync("observed.json",JSON.stringify({temporary:fs.realpathSync(os.tmpdir()),TEMP:process.env.TEMP,TMP:process.env.TMP,TMPDIR:process.env.TMPDIR}));')
      const task = await workflowCommand([process.execPath, Bun.resolveSync("turbo", repository), "run", "probe"], {
        cwd: root, env: environment, stdout: "pipe", stderr: "pipe",
      })
      expect({ exit: task.exitCode, stderr: task.stderr.toString() }).toMatchObject({ exit: 0 })
      expect(JSON.parse(await fs.readFile(path.join(root, "observed.json"), "utf8")))
        .toEqual({ temporary: selectedTemporary, TEMP: selectedTemporary, TMP: selectedTemporary, TMPDIR: selectedTemporary })
      expect({ if: retention?.if, uses: retention?.uses, with: retention?.with }).toEqual({
        if: "failure() && steps.backend-evidence.outputs.path != ''",
        uses: "actions/upload-artifact@v7",
        with: {
          name: "failed-backend-${{ matrix.settings.name }}-${{ strategy.job-index }}-${{ github.run_attempt }}",
          path: "${{ steps.backend-evidence.outputs.path }}",
          "compression-level": 0,
          "include-hidden-files": true,
          "if-no-files-found": "ignore",
          "retention-days": 7,
        },
      })
      expect(steps.find((step) => step.id === "backend-evidence")).toEqual({
        name: "Archive failed backend evidence",
        if: "failure() && steps.test-evidence.outcome == 'success'",
        id: "backend-evidence",
        env: { TEST_EVIDENCE_ROOT: "${{ steps.test-evidence.outputs.path }}" },
        run: 'bun ./script/archive-runtime-evidence.ts "$TEST_EVIDENCE_ROOT" opencorvus-test-run-',
      })
      expect(steps.find((step) => step.id === "evidence-contract")).toEqual({
        name: "Verify runtime evidence archives",
        id: "evidence-contract",
        env: { ARCHIVE_QUALIFICATION_PARENT: "${{ runner.temp }}" },
        run: "bun test ./script/archive-runtime-evidence.test.ts",
      })
      expect(steps.find((step) => step.name === "Retain runtime evidence archive qualification")).toEqual({
        name: "Retain runtime evidence archive qualification",
        if: "always() && steps.evidence-contract.outputs.path != ''",
        uses: "actions/upload-artifact@v7",
        with: {
          name: "ci-evidence-archive-${{ matrix.settings.name }}-${{ strategy.job-index }}-${{ github.run_attempt }}",
          path: "${{ steps.evidence-contract.outputs.path }}",
          "compression-level": 0,
          "if-no-files-found": "error",
          "retention-days": 7,
        },
      })
    } finally {
      if (path.dirname(root) !== temporary || !path.basename(root).startsWith("opencorvus-workflow-evidence-"))
        throw new Error("Unexpected workflow evidence fixture root")
      await fs.rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  test("uses the current checkout action across every active workflow", async () => {
    const workflowFiles = (await fs.readdir(workflowRoot)).filter((file) => file.endsWith(".yml")).sort()
    const checkoutReferences: Array<{ file: string; job: string; uses: string }> = []

    for (const file of workflowFiles) {
      const workflow = await readWorkflow(file)
      for (const [job, definition] of Object.entries(workflow.jobs ?? {})) {
        for (const step of definition.steps ?? []) {
          if (step.uses?.startsWith("actions/checkout@")) checkoutReferences.push({ file, job, uses: step.uses })
        }
      }
    }

    expect(checkoutReferences).toEqual([
      { file: "build-overlays.yml", job: "select-platforms", uses: "actions/checkout@v6" },
      { file: "build.yml", job: "deadline", uses: "actions/checkout@v6" },
      { file: "build.yml", job: "prepare", uses: "actions/checkout@v6" },
      { file: "build.yml", job: "package-cli", uses: "actions/checkout@v6" },
      { file: "build.yml", job: "publish-release-assets", uses: "actions/checkout@v6" },
      { file: "build.yml", job: "publish-release", uses: "actions/checkout@v6" },
      { file: "codeql.yml", job: "analyze", uses: "actions/checkout@v6" },
      { file: "deploy-opencorvus-com.yml", job: "deadline", uses: "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803" },
      { file: "deploy-opencorvus-com.yml", job: "resolve-source", uses: "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803" },
      {
        file: "deploy-opencorvus-com.yml",
        job: "archive-determinism",
        uses: "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803",
      },
      {
        file: "deploy-opencorvus-com.yml",
        job: "build",
        uses: "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803",
      },
      { file: "deploy-opencorvus-com.yml", job: "sign-and-deploy", uses: "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803" },
      { file: "package-overlay.yml", job: "build", uses: "actions/checkout@v6" },
      { file: "package-overlay.yml", job: "bundle-linux", uses: "actions/checkout@v6" },
      { file: "package-overlay.yml", job: "assemble-linux", uses: "actions/checkout@v6" },
      { file: "test.yml", job: "changes", uses: "actions/checkout@v6" },
      { file: "test.yml", job: "audit", uses: "actions/checkout@v6" },
      { file: "test.yml", job: "verify", uses: "actions/checkout@v6" },
      { file: "test.yml", job: "unit", uses: "actions/checkout@v6" },
      { file: "test.yml", job: "services", uses: "actions/checkout@v6" },
      { file: "test.yml", job: "dependency-review", uses: "actions/checkout@v6" },
    ])
  })

  test("resolves the release version to canonical SemVer before any job reads it", async () => {
    /*
     * Every packaging job exports this value as OPENCORVUS_VERSION, and packages/script accepts
     * canonical SemVer only. A `v0.0.48-beta` tag is already canonical once the `v` is stripped,
     * so the tag path never exercised the gap; the dispatch path documents compact input
     * ("0.0.1"-style, and README/RELEASE.md promise `0.0.48beta` works) and passed it through
     * untouched. `0.0.48beta` therefore reached all ten packaging legs and failed each one with
     * "Invalid OPENCORVUS_VERSION", after prepare had reported success.
     *
     * The guard is on the resolve step rather than on a job env, because that step is the single
     * place both trigger paths meet.
     */
    const workflow = await readWorkflow("build.yml")
    const resolve = (workflow.jobs?.prepare?.steps ?? []).find(
      (step: { name?: string }) => step.name === "Resolve release version",
    )

    if (!resolve?.run) throw new Error("build.yml must declare its release-version resolve command")
    expect(resolve.id).toBe("meta")
    expect(resolve.env?.INPUT_VERSION).toBe("${{ inputs.version }}")
    expect(resolve.run).toContain("normalizeReleaseVersion")
    expect(resolve.run).toContain('echo "version=$VERSION" >> "$GITHUB_OUTPUT"')

    const bash = await gitBash()
    for (const [event, ref, input, expected] of [
      ["push", "refs/tags/v1.2.3", "", "1.2.3"],
      ["workflow_dispatch", "refs/heads/main", "1.2.4", "1.2.4"],
      ["workflow_dispatch", "refs/tags/v1.2.3", "1.2.3", "1.2.3"],
      ["workflow_dispatch", "refs/tags/v1.2.3-beta", "1.2.3beta", "1.2.3-beta"],
      ["workflow_dispatch", "refs/tags/v1.2.3", "1.2.4", "mismatch"],
    ] as const) {
      const result = await workflowCommand([bash, "-e", "-c",
        `GITHUB_OUTPUT=$(mktemp)
         trap 'rm -f -- "$GITHUB_OUTPUT"' EXIT
         ${resolve.run}
         cat "$GITHUB_OUTPUT"`], {
        cwd: path.resolve(import.meta.dir, ".."),
        env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_REF_NAME: ref.split("/")[2]!,
          INPUT_VERSION: input },
      })
      if (expected === "mismatch") {
        expect(result.exitCode).toBe(1)
        expect(result.stderr.toString().trim()).toBe("Requested version 1.2.4 does not match selected tag v1.2.3")
      } else {
        expect(result.exitCode, result.stderr.toString()).toBe(0)
        expect(result.stdout.toString().split(/\r?\n/)).toContain("version=" + expected)
      }
    }
  }, 60_000)

  test("public probe selects rollback on inconsistent publication evidence", async () => {
    const workflow = await readWorkflow("deploy-opencorvus-com.yml")
    const deploy = workflow.jobs?.["sign-and-deploy"]?.steps?.find(step => step.run?.includes("probe_public_release()"))?.run
    const probe = deploy?.match(/probe_public_release\(\) \{[\s\S]*?\n\}(?=\ncase "\$DEPLOYMENT_MODE")/)?.[0]
    if (!probe) throw new Error("Missing deployment probe")
    const bash = await gitBash()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "oc-probe-"))
    const resources = { total: 1, embeddedAlreadyAvailable: 1, bundledMarketImportable: 0 }
    const artifact = async (name: string, data: string) => {
      await fs.writeFile(path.join(root, name), data)
      const sha256 = new Bun.CryptoHasher("sha256").update(data).digest("hex")
      return { sha256, bytes: Buffer.byteLength(data) }
    }
    try {
      await fs.writeFile(path.join(root, "probe.sh"), probe + "\n")
      const archive = await artifact("archive", "archive bytes")
      const bundleFile = await artifact("bundle", "bundle bytes")
      const bundle = { ...bundleFile, path: `/expert-squads/bundles/${bundleFile.sha256}/all-expert-squads.zip` }
      for (const scenario of ["valid", "catalog", "pointer"]) {
        const catalogFile = await artifact("catalog", JSON.stringify({
          protocol: "opencorvus/expert-squad-static-catalog@1", resources,
          packages: [{ namespace: "org", id: "tool", version: "1", packageDigest: "revision", archive,
            disposition: scenario === "catalog" ? "bundled_market_importable" : "embedded_already_available" }],
        }))
        const catalog = { ...catalogFile, path: `/expert-squads/catalogs/${catalogFile.sha256}.json` }
        const publication = { catalog, bundle, publicationVersion: 7, expiresAt: "2030-01-01" }
        const signatureFile = await artifact("signatures", JSON.stringify({
          protocol: "opencorvus/expert-squad-catalog-signatures@1", ...publication, threshold: 1, signatures: [{}],
        }))
        const signatures = { ...signatureFile, path: `/expert-squads/signatures/${signatureFile.sha256}.json` }
        await artifact("pointer", JSON.stringify({
          protocol: scenario === "pointer" ? "invalid" : "opencorvus/expert-squad-publication@1",
          ...publication, resources, signatures,
        }))
        await artifact("ready", JSON.stringify({ status: "ready", publication: { catalogSha256: catalog.sha256, ...resources } }))
        const result = await workflowCommand([bash, "-e", "-o", "pipefail", "-c", `
          ${process.platform === "win32" ? 'python3() { python "$@"; }' : ""}
          curl() {
            case "\${!#}" in
              */downloads/latest.json) echo '{"protocol":"opencorvus/website-downloads@1","version":"1.0.0","assets":[{"bytes":1,"url":"/releases/download/v1.0.0/x"}]}' ;;
              */catalog.json) cat pointer ;;
              */catalogs/*) cat catalog ;;
              */signatures/*) cat signatures ;;
              */bundles/*) cat bundle ;;
              */health/ready) cat ready ;;
              */archive) cat archive ;;
              *) echo ok ;;
            esac
          }
          jq() { echo 1.0.0; }
          bun() { test "$1" = script/check-release-notes.ts; }
          source ./probe.sh
          if ! probe_public_release; then echo rollback; else echo verified; fi
        `], { cwd: root, env: { ...process.env } })
        expect(result.exitCode, result.stderr.toString()).toBe(0)
        expect(result.stdout.toString().trim(), result.stderr.toString()).toBe(scenario === "valid" ? "verified" : "rollback")
        if (scenario !== "valid") expect(result.stderr.toString().trim()).toContain("invalid public " + scenario)
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  test("dispatches the canonical release workflow from the exact checked upstream source", async () => {
    const dispatcher = await Bun.file(path.join(import.meta.dir, "release")).text()
    const commands = dispatcher
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) =>
        [
          'git fetch --quiet "$REMOTE"',
          "HEAD_SHA=$(git rev-parse 'HEAD^{commit}')",
          "UPSTREAM_SHA=$(git rev-parse '@{upstream}^{commit}')",
          'bun ./script/sync-version.ts "$VERSION" --check',
          "gh workflow run build.yml \\",
          '--repo "$REPOSITORY" \\',
          '--ref "$REMOTE_BRANCH" \\',
          '-f "expected_source_sha=$HEAD_SHA"',
        ].includes(line),
      )
    expect(commands).toEqual([
      'git fetch --quiet "$REMOTE"',
      "HEAD_SHA=$(git rev-parse 'HEAD^{commit}')",
      "UPSTREAM_SHA=$(git rev-parse '@{upstream}^{commit}')",
      'bun ./script/sync-version.ts "$VERSION" --check',
      "gh workflow run build.yml \\",
      '--repo "$REPOSITORY" \\',
      '--ref "$REMOTE_BRANCH" \\',
      '-f "expected_source_sha=$HEAD_SHA"',
    ])
  })

  test("admits the exact Release tag and draft writer before native builds and verifies them before upload", async () => {
    /*
     * prepare freezes source-sha and reserves the tag/draft before native work.
     * A failed preparation never admits a matrix; the same run can resume its
     * draft and retain successful artifacts when a later platform build fails.
     *
     * Upload and public publication each verify both authorities again before mutation.
     */
    const workflow = await readWorkflow("build.yml")
    const prepareSteps = workflow.jobs?.prepare?.steps ?? []
    const assetSteps = workflow.jobs?.["publish-release-assets"]?.steps ?? []
    const claim = prepareSteps.find((step: { name?: string }) => step.name === "Claim immutable release identity")
    const claimPublication = prepareSteps.find(
      (step: { name?: string }) => step.name === "Claim draft publication owner",
    )
    const verifyUpload = assetSteps.find((step: { name?: string }) => step.name === "Verify upload release identity")
    const verifyUploadPublication = assetSteps.find(
      (step: { name?: string }) => step.name === "Verify draft publication owner",
    )
    const stage = assetSteps.find((step: { name?: string }) => step.name === "Upload release assets to GitHub Release")

    expect(claim?.env).toEqual({
      GH_TOKEN: "${{ secrets.GITHUB_TOKEN }}",
      VERSION: "${{ steps.meta.outputs.version }}",
      SOURCE_SHA: "${{ steps.meta.outputs.source-sha }}",
      EVENT_NAME: "${{ github.event_name }}",
      EXPECTED_SOURCE_SHA: "${{ inputs.expected_source_sha || '' }}",
      IDENTITY_MODE: "claim",
    })
    expect(claimPublication?.env).toEqual({
      GH_TOKEN: "${{ secrets.GITHUB_TOKEN }}",
      VERSION: "${{ steps.meta.outputs.version }}",
      SOURCE_SHA: "${{ steps.meta.outputs.source-sha }}",
      EVENT_NAME: "${{ github.event_name }}",
      EXPECTED_SOURCE_SHA: "${{ inputs.expected_source_sha || '' }}",
      RELEASE_RUN_ID: "${{ github.run_id }}",
      PRERELEASE: "${{ steps.meta.outputs.prerelease }}",
      IDENTITY_MODE: "claim-publication",
    })
    expect(verifyUpload?.env).toEqual({
      ...claim?.env,
      VERSION: "${{ needs.prepare.outputs.version }}",
      SOURCE_SHA: "${{ needs.prepare.outputs.source-sha }}",
      IDENTITY_MODE: "verify-owned",
    })
    expect(verifyUploadPublication?.env).toEqual({
      ...claimPublication?.env,
      VERSION: "${{ needs.prepare.outputs.version }}",
      SOURCE_SHA: "${{ needs.prepare.outputs.source-sha }}",
      PRERELEASE: "${{ needs.prepare.outputs.prerelease }}",
      IDENTITY_MODE: "verify-publication",
    })
    expect(prepareSteps.indexOf(claim!)).toBeLessThan(prepareSteps.indexOf(claimPublication!))
    expect(["package-overlay", "package-cli"].map((job) => workflow.jobs?.[job]?.needs)).toEqual(["prepare", "prepare"])
    expect(assetSteps.indexOf(verifyUpload!)).toBeLessThan(assetSteps.indexOf(verifyUploadPublication!))
    expect(assetSteps.indexOf(verifyUploadPublication!)).toBeLessThan(assetSteps.indexOf(stage!))
    if (!stage?.run) throw new Error("build.yml must declare its Release upload command")
    expect(stage.run).toContain('gh release upload "v${VERSION}" "${FILES[@]}" --clobber')

    const publicationSteps = workflow.jobs?.["publish-release"]?.steps ?? []
    const verifyPublic = publicationSteps.find(
      (step: { name?: string }) => step.name === "Verify public release identity",
    )
    const settlePublic = publicationSteps.find((step: { name?: string }) => step.name === "Settle public release")
    expect(verifyPublic?.env).toEqual({
      GH_TOKEN: "${{ secrets.GITHUB_TOKEN }}",
      VERSION: "${{ needs.prepare.outputs.version }}",
      SOURCE_SHA: "${{ needs.prepare.outputs.source-sha }}",
      EVENT_NAME: "${{ github.event_name }}",
      EXPECTED_SOURCE_SHA: "${{ inputs.expected_source_sha || '' }}",
      IDENTITY_MODE: "verify-owned",
    })
    expect(settlePublic?.env).toEqual({
      GH_TOKEN: "${{ secrets.GITHUB_TOKEN }}",
      VERSION: "${{ needs.prepare.outputs.version }}",
      SOURCE_SHA: "${{ needs.prepare.outputs.source-sha }}",
      EVENT_NAME: "${{ github.event_name }}",
      EXPECTED_SOURCE_SHA: "${{ inputs.expected_source_sha || '' }}",
      RELEASE_RUN_ID: "${{ github.run_id }}",
      PRERELEASE: "${{ needs.prepare.outputs.prerelease }}",
      IDENTITY_MODE: "settle-publication",
    })
    const immutableManifest = publicationSteps.find(
      (step: { name?: string }) => step.name === "Download immutable update manifest",
    )
    const settleChannel = publicationSteps.find(
      (step: { name?: string }) => step.name === "Settle desktop update channels",
    )
    expect(publicationSteps.indexOf(verifyPublic!)).toBeLessThan(publicationSteps.indexOf(settlePublic!))
    expect(publicationSteps.indexOf(settlePublic!)).toBeLessThan(publicationSteps.indexOf(immutableManifest!))
    expect(publicationSteps.indexOf(immutableManifest!)).toBeLessThan(publicationSteps.indexOf(settleChannel!))

    const dispatch = publicationSteps.find(
      (step: { name?: string }) => step.name === "Dispatch public download page deployment",
    )
    if (!dispatch) throw new Error("build.yml must declare its website deployment step")
    expect(dispatch.id).toBe("website")
    expect(dispatch.env?.SOURCE_SHA).toBe("${{ needs.prepare.outputs.source-sha }}")
    expect(dispatch.run).toBe("bun script/release-automation.ts dispatch-website")
    expect(publicationSteps.find((step) => step.name === "Await exact website deployment result")).toMatchObject({
      env: { WEBSITE_RUN_ID: "${{ steps.website.outputs.run-id }}" },
      run: "bun script/release-automation.ts wait-website",
    })
  })

  test("packages all five native GUI and CLI rows before publishing the release", async () => {
    const workflow = await readWorkflow("build.yml")
    const jobs = workflow.jobs ?? {}

    expect(workflow.on).toEqual({
      push: { tags: ["v*"] },
      workflow_dispatch: {
        inputs: {
          version: {
            description: "Release version (for example 0.0.1 or v0.0.1).",
            required: true,
          },
          expected_source_sha: {
            description: "Exact commit SHA already reviewed and pushed for this release.",
            required: true,
          },
        },
      },
    })
    expect(workflow.concurrency).toEqual({
      group: "opencorvus-release-publication",
      queue: "max",
      "cancel-in-progress": false,
    })

    const selection = jobs.prepare?.steps?.find(({ id }) => id === "native")
    expect(selection).toMatchObject({
      env: { OVERLAY_BUILD_PLATFORM: "all" },
      run: 'bun script/overlay-build-selection.ts >> "$GITHUB_OUTPUT"',
    })
    const result = await workflowCommand([process.execPath, path.join(import.meta.dir, "overlay-build-selection.ts")], {
      env: { ...process.env, ...selection!.env },
    })
    expect(result.exitCode).toBe(0)
    const include = nativeReleasePlatforms.map(({ nativePlatform, runner }) => ({ runner, platform: nativePlatform }))
    expect(new Set(include.map(({ platform }) => platform)).size).toBe(5)
    expect(result.stdout.toString().trim()).toBe(`matrix=${JSON.stringify({ include })}`)
    for (const name of ["package-overlay", "package-cli"]) {
      expect(jobs[name]?.needs).toBe("prepare")
      expect(jobs[name]?.strategy?.matrix).toBe("${{ fromJSON(needs.prepare.outputs.native-matrix) }}")
    }
    expect(jobs["package-cli"]?.steps?.find(({ uses }) => uses === "./.github/actions/setup-bun")?.with).toEqual({
      prepare_compile_runtimes: "true",
    })
    expect(jobs["package-cli"]?.steps?.map(({ run }) => run)).toContain("bun run package:binary-matrix")
    const workArtifactQualification = jobs["package-cli"]?.steps?.find(
      ({ name }) => name === "Verify packaged Work Artifact lifecycle",
    )
    expect(workArtifactQualification?.run).toContain("bun packages/opencorvus/script/check-work-artifact-profile.ts \\")
    expect(workArtifactQualification?.run).toContain(
      "for profile in office.presentation@1 office.document@1 office.spreadsheet@1; do",
    )
    expect(workArtifactQualification?.run).toContain('--profile "$profile" \\')
    expect(workArtifactQualification?.run).toContain('--package-root "$bundle" | tee "$evidence"')
    expect(workArtifactQualification?.run).toContain('test "$verified" -gt 0')
    for (const job of ["package-cli"]) {
      expect(jobs[job]?.steps?.find(({ name }) => name?.startsWith("Install Windows"))).toEqual({
        name: "Install Windows CLI runtime dependencies",
        if: "runner.os == 'Windows'",
        shell: "pwsh",
        run: "./script/install-windows-ripgrep.ps1",
      })
    }
    const overlayWorkflow = await readWorkflow("package-overlay.yml")
    const runtimeAction = Bun.YAML.parse(
      await Bun.file(path.join(workflowRoot, "../actions/setup-overlay-runtime/action.yml")).text(),
    ) as { runs: { steps: WorkflowStep[] } }
    expect(
      runtimeAction.runs.steps.find(({ name }) => name === "Install Windows overlay runtime dependencies"),
    ).toEqual({
      name: "Install Windows overlay runtime dependencies",
      if: "runner.os == 'Windows'",
      shell: "pwsh",
      run: "./script/install-windows-ripgrep.ps1",
    })
    expect(overlayWorkflow.jobs?.build?.steps?.find(({ name }) => name === "Package GUI installers")?.env).toEqual({
      OPENCORVUS_VERSION: "${{ inputs.version }}",
      OPENCORVUS_CHANNEL: "latest",
      TAURI_SIGNING_PRIVATE_KEY: "${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}",
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}",
    })
    expect(jobs["package-cli"]?.steps?.find(({ uses }) => uses === "actions/upload-artifact@v7")?.with).toEqual({
      name: "cli-${{ matrix.platform }}",
      path: "packages/opencorvus/dist/opencorvus-${{ matrix.platform }}.tar.gz\npackages/opencorvus/dist/opencorvus-${{ matrix.platform }}-baseline.tar.gz\npackages/opencorvus/dist/work-artifact-qualification-opencorvus-${{ matrix.platform }}*.json\n",
      "if-no-files-found": "error",
      "retention-days": 7,
    })
    expect(jobs["publish-release-assets"]?.needs).toEqual(["prepare", "package-overlay", "package-cli"])
    expect(jobs["publish-release"]?.needs).toEqual(["prepare", "publish-release-assets"])
    expect(jobs["publish-release"]?.if).toBe(
      "${{ !cancelled() && needs.publish-release-assets.result == 'success' && needs.publish-release-assets.outputs.complete == 'true' }}",
    )
    expect(jobs.prepare?.outputs).toEqual({
      version: "${{ steps.meta.outputs.version }}",
      prerelease: "${{ steps.meta.outputs.prerelease }}",
      "source-sha": "${{ steps.meta.outputs.source-sha }}",
      "native-matrix": "${{ steps.native.outputs.matrix }}",
    })
    expect(jobs.prepare?.steps?.find(({ name }) => name === "Resolve release version")?.run).toContain(
      "releaseVersionMetadata(Bun.argv.at(-1)).prerelease",
    )
    expect(jobs.prepare?.steps?.find(({ name }) => name === "Resolve release version")?.run).toContain(
      "git rev-parse 'HEAD^{commit}'",
    )
    const releaseIdentity = jobs.prepare?.steps?.find(({ name }) => name === "Verify immutable release identity")
    expect(releaseIdentity).toEqual({
      name: "Verify immutable release identity",
      shell: "bash",
      env: {
        GH_TOKEN: "${{ secrets.GITHUB_TOKEN }}",
        VERSION: "${{ steps.meta.outputs.version }}",
        SOURCE_SHA: "${{ steps.meta.outputs.source-sha }}",
        EVENT_NAME: "${{ github.event_name }}",
        EXPECTED_SOURCE_SHA: "${{ inputs.expected_source_sha || '' }}",
        IDENTITY_MODE: "probe",
      },
      run: "bun ./script/verify-release-identity.ts",
    })
    expect(jobs.prepare?.steps?.find(({ name }) => name === "Build generated Software Development Kit")).toEqual({
      name: "Build generated Software Development Kit",
      shell: "bash",
      run: "bun run --cwd packages/sdk/js build",
    })
    expect(jobs.prepare?.steps?.find(({ name }) => name === "Verify generated repository fixed point")).toEqual({
      name: "Verify generated repository fixed point",
      shell: "bash",
      run: "bun ./script/generate.ts\nbun ./script/generated-artifacts.ts --check-clean-worktree\n",
    })
    const websiteFactsStep = "Verify generated website facts before deployment projections"
    const website = await readWorkflow("deploy-opencorvus-com.yml")
    const websiteFacts = website.jobs?.build?.steps?.find(({ name }) => name === websiteFactsStep)
    expect(websiteFacts?.run).toContain("generate-public-market.ts --check")
    expect(jobs.prepare?.steps?.find(({ name }) => name === websiteFactsStep)).toEqual(websiteFacts)
    const prepareStepNames = jobs.prepare?.steps?.map(({ name }) => name) ?? []
    expect(jobs.prepare?.steps?.find(({ name }) => name === "Verify written release notes")).toEqual({
      name: "Verify written release notes",
      run: 'bun script/check-release-notes.ts "${{ steps.meta.outputs.version }}"',
    })
    expect(prepareStepNames.slice(prepareStepNames.indexOf("Verify version alignment"))).toEqual([
      "Verify version alignment",
      "Verify remaining release budget",
      "Verify written release notes",
      "Verify immutable release identity",
      "Build generated Software Development Kit",
      "Verify Ubuntu policy through sudo",
      "Verify generated repository fixed point",
      websiteFactsStep,
      "Verify publication budget before claiming identity",
      "Claim immutable release identity",
      "Claim draft publication owner",
    ])
    expect(
      ["prepare", "package-cli"].flatMap((job) =>
        (jobs[job]?.steps ?? [])
          .filter(({ name }) => name === "Verify version alignment")
          .map(({ name, run }) => ({ job, name, run })),
      ),
    ).toEqual([
      {
        job: "prepare",
        name: "Verify version alignment",
        run: 'bun ./script/sync-version.ts "${{ steps.meta.outputs.version }}" --check',
      },
      {
        job: "package-cli",
        name: "Verify version alignment",
        run: 'bun ./script/sync-version.ts "${{ needs.prepare.outputs.version }}" --check',
      },
    ])
    expect(jobs.prepare?.steps?.find(({ name }) => name === "Claim draft publication owner")?.env?.PRERELEASE).toBe(
      "${{ steps.meta.outputs.prerelease }}",
    )
    expect(jobs["package-overlay"]?.with).toEqual({
      platform: "${{ matrix.platform }}",
      runner: "${{ matrix.runner }}",
      version: "${{ needs.prepare.outputs.version }}",
      "retention-days": 7,
      "release-run-id": "${{ github.run_id }}",
    })
    expect(jobs["package-overlay"]?.secrets).toEqual({
      TAURI_SIGNING_PRIVATE_KEY: "${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}",
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}",
    })
    const upload = jobs["publish-release-assets"]?.steps?.find(
      ({ name }) => name === "Upload release assets to GitHub Release",
    )?.run
    expect(upload).toContain('check-release-notes.ts "$VERSION" --out "$NOTES_FILE"')
    expect(upload).toContain("generate-desktop-update-manifest.ts")
    expect(upload).toContain('--notes-file "$NOTES_FILE"')
    expect(
      jobs["publish-release"]?.steps?.find(({ name }) => name === "Settle desktop update channels"),
    ).toEqual({
      name: "Settle desktop update channels",
      env: {
        GH_TOKEN: "${{ secrets.GITHUB_TOKEN }}",
        VERSION: "${{ needs.prepare.outputs.version }}",
        CANDIDATE_MANIFEST: "/tmp/version-update-channel/latest.json",
      },
      run: "bun ./script/settle-desktop-update-channel.ts",
    })
    expect(
      jobs["publish-release"]?.steps?.find(({ name }) => name === "Dispatch public download page deployment"),
    ).toEqual({
      name: "Dispatch public download page deployment",
      id: "website",
      env: {
        GH_TOKEN: "${{ github.token }}",
        VERSION: "${{ needs.prepare.outputs.version }}",
        SOURCE_SHA: "${{ needs.prepare.outputs.source-sha }}",
      },
      run: "bun script/release-automation.ts dispatch-website",
    })
  })

  test("converges every production trigger on the current release download manifest", async () => {
    const workflow = await readWorkflow("deploy-opencorvus-com.yml")
    const jobs = workflow.jobs ?? {}
    expect(workflow.on?.push).toMatchObject({ paths: expect.arrayContaining([
      "examples/parcel-notes/**",
      "packages/util/src/markdown-preview.ts",
      "script/release-version.ts",
      "script/desktop-update-channel.ts",
      "script/release-automation.ts",
      "script/verify-release-identity.ts",
      "patches/@astrojs%2Fstarlight@0.41.7.patch",
      "script/generate-website-download-manifest.ts", "script/release-asset-contract.ts",
      "script/release-platform-contract.ts", "script/sync-version.ts",
      "packages/opencorvus/script/expert-squad-shipped-inventory.ts",
      "packages/opencorvus/script/expert-squad-package-file-bytes.ts",
      "packages/channel-runtime/src/registry.ts",
      "packages/overlay/src/opencorvus-logo-light.svg",
      "packages/overlay/src/opencorvus-logo-dark.svg",
      "assets/agent-teams-workflow.png",
      "packages/opencorvus/src/tool/tool-id-catalog.ts",
      "packages/opencorvus/src/engine/engine.sql.ts",
    ]) })
    expect(workflow.on?.workflow_dispatch).toMatchObject({ inputs: {
      release_version: { type: "string", default: "" },
      release_source_sha: { type: "string", default: "" },
      release_run_id: { type: "string", default: "" },
    } })
    expect(workflow.concurrency).toEqual({
      group: "opencorvus-com-production",
      queue: "max",
      "cancel-in-progress": false,
    })
    expect(jobs["resolve-source"]?.outputs).toEqual({
      "source-sha": "${{ steps.source.outputs.source-sha }}",
    })
    const sourceStep = jobs["resolve-source"]?.steps?.find(({ name }) => name === "Resolve and verify website source")
    expect(sourceStep?.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      EVENT_SHA: "${{ github.sha }}",
      VERSION: "${{ inputs.release_version || '' }}",
      SOURCE_SHA: "${{ inputs.release_source_sha || '' }}",
      RELEASE_RUN_ID: "${{ inputs.release_run_id || '' }}",
    })
    expect(sourceStep?.run).toBe("bun script/release-automation.ts website-source")
    for (const job of ["archive-determinism", "build"]) {
      expect(jobs[job]?.needs).toBe("resolve-source")
      expect(jobs[job]?.steps?.find(({ uses }) => uses?.startsWith("actions/checkout@"))?.with?.ref).toBe(
        "${{ needs.resolve-source.outputs.source-sha }}",
      )
    }
    expect(jobs["sign-and-deploy"]?.if).toBe(
      "${{ github.event_name == 'workflow_dispatch' || vars.OPENCORVUS_AUTOMATIC_DEPLOYMENT_ENABLED == 'true' }}",
    )
    expect(jobs["sign-and-deploy"]?.needs).toEqual(["resolve-source", "archive-determinism", "build"])
    expect(jobs.build?.steps?.find(({ name }) => name === "Upload frozen unsigned site")?.with?.name).toBe(
      "opencorvus-com-unsigned-${{ needs.resolve-source.outputs.source-sha }}",
    )
    expect(
      jobs["sign-and-deploy"]?.steps?.find(({ name }) => name === "Download frozen unsigned site")?.with?.name,
    ).toBe("opencorvus-com-unsigned-${{ needs.resolve-source.outputs.source-sha }}")
    const freezeStep = jobs["sign-and-deploy"]?.steps?.find(
      ({ name }) => name === "Freeze deploy archive and checksums",
    )
    expect(freezeStep?.env).toEqual({ WEBSITE_SOURCE_SHA: "${{ needs.resolve-source.outputs.source-sha }}" })
    expect(freezeStep?.run).toContain('RELEASE_ID="${WEBSITE_SOURCE_SHA}-')

    const buildSteps = jobs.build?.steps ?? []
    const setup = buildSteps.findIndex(step => step.uses === "actions/setup-node@v6")
    const caddy = buildSteps.findIndex(step => step.run?.includes("node --test deploy/racknerd/caddy-cache.test.mjs"))
    const install = buildSteps.findIndex(step => step.name === "Install frozen dependencies")
    expect(setup).toBeGreaterThanOrEqual(0)
    expect(install).toBeGreaterThan(setup)
    expect(caddy).toBeGreaterThan(install)
    const versionFile = buildSteps[setup]?.with?.["node-version-file"]
    expect(versionFile).toBe("package.json")
    const rootPackage = await Bun.file(path.join(import.meta.dir, "..", String(versionFile))).json()
    expect(rootPackage.engines.node).toBe("22")
    expect(
      buildSteps
        .map(({ name }) => name)
        .filter((name) =>
          ["Install frozen dependencies", "Build SDK dependency", "Verify generated repository fixed point"].includes(
            name ?? "",
          ),
        ),
    ).toEqual(["Install frozen dependencies", "Verify generated repository fixed point"])
    expect(buildSteps.find(({ name }) => name === "Verify generated repository fixed point")).toEqual({
      name: "Verify generated repository fixed point",
      shell: "bash",
      run: "bun ./script/generate.ts\nbun ./script/generated-artifacts.ts --check-clean-worktree\n",
    })
    expect(buildSteps.findIndex(({ name }) => name === "Verify generated repository fixed point")).toBeLessThan(
      buildSteps.findIndex(({ name }) => name === "Generate current public download manifest"),
    )
    const manifestStep = buildSteps.find(({ name }) => name === "Generate current public download manifest")
    expect(manifestStep?.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      DISPATCH_VERSION: "${{ inputs.release_version || '' }}",
    })
    expect(manifestStep?.run).toContain('gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100"')
    expect(manifestStep?.run).toContain("generate-website-download-manifest.ts")
    const deploy = jobs["sign-and-deploy"]?.steps?.find(
      ({ name }) => name === "Deploy immutable release and atomically switch current",
    )?.run
    expect(deploy).toContain("https://opencorvus.com/changelog/$release_version/")
    expect(deploy).toContain("https://opencorvus.com/zh-cn/changelog/$release_version/")
    expect(deploy).toContain('check-release-notes.ts "$release_version" --verify-pages "$probe"')
    expect(buildSteps.indexOf(manifestStep!)).toBeLessThan(buildSteps.findIndex(({ name }) => name === "Check website"))
  })

  test("consolidates ordinary CI while preserving native, release and website boundaries", async () => {
    const unitWorkflow = await readWorkflow("test.yml")
    const jobs = unitWorkflow.jobs ?? {}
    const releaseWorkflow = await readWorkflow("build.yml")
    const websiteWorkflow = await readWorkflow("deploy-opencorvus-com.yml")

    expect(Object.keys(jobs).sort()).toEqual([
      "audit",
      "changes",
      "dependency-review",
      "required",
      "services",
      "unit",
      "verify",
    ])
    expect(unitWorkflow.on).toEqual({
      push: { branches: ["main"] },
      pull_request: null,
      workflow_dispatch: {
        inputs: {
          test_files: {
            description:
              "Optional newline-separated paths relative to packages/opencorvus; empty runs the complete suite",
            type: "string",
            required: false,
            default: "",
          },
        },
      },
    })
    expect(jobs.unit?.name).toBe(
      "${{ inputs.test_files != '' && 'selected unit' || 'unit' }} (${{ matrix.settings.name }}, ${{ matrix.shard }})",
    )
    expect(jobs.required?.name).toBe("${{ inputs.test_files != '' && 'Selected CI passed' || 'CI passed' }}")
    expect(jobs.required?.needs).toEqual(["audit", "verify", "unit", "services", "dependency-review"])
    for (const job of ["audit", "verify"]) {
      expect(jobs[job]?.needs).toBe("changes")
      expect(jobs[job]?.concurrency).toEqual({
        group:
          `ci-${job}-` +
          "${{ needs.changes.outputs.scope }}-${{ github.event_name == 'workflow_dispatch' && github.run_id || github.ref }}",
        "cancel-in-progress": true,
      })
    }
    for (const [job, group] of [
      ["unit", "ci-unit-${{ matrix.settings.name }}-${{ matrix.shard }}"],
      ["services", "ci-services"],
    ]) {
      expect(jobs[job!]?.concurrency).toEqual({
        group: `${group}-` + "${{ github.event_name == 'workflow_dispatch' && github.run_id || github.ref }}",
        "cancel-in-progress": true,
      })
    }
    expect(jobs.unit?.needs).toBe("verify")
    expect(jobs.services?.needs).toBe("verify")
    expect(jobs.unit?.if).toBe("needs.verify.outputs.scope == 'code'")
    expect(jobs.unit?.strategy).toEqual({
      "fail-fast": false,
      matrix: {
        shard: "${{ fromJSON(inputs.test_files != '' && '[\"1/1\"]' || '[\"1/4\",\"2/4\",\"3/4\",\"4/4\"]') }}",
        settings: [
          { name: "linux", host: "ubuntu-24.04", timeoutMinutes: 180 },
          { name: "macos", host: "macos-latest", timeoutMinutes: 180 },
          { name: "windows", host: "windows-latest", timeoutMinutes: 240 },
        ],
      },
    })
    const selectedStep = jobs.unit?.steps?.find(({ name }) => name === "Run unit tests")
    expect(selectedStep?.env).toEqual({ TEST_SHARD: "${{ matrix.shard }}", SELECTED_TEST_FILES: "${{ inputs.test_files || '' }}" })
    expect(releaseWorkflow.on).toEqual({
      push: { tags: ["v*"] },
      workflow_dispatch: {
        inputs: {
          version: {
            description: "Release version (for example 0.0.1 or v0.0.1).",
            required: true,
          },
          expected_source_sha: {
            description: "Exact commit SHA already reviewed and pushed for this release.",
            required: true,
          },
        },
      },
    })
    expect(websiteWorkflow.on?.push).toEqual({
      branches: ["main"],
      paths: expect.any(Array),
    })

    for (const job of ["verify", "services"]) {
      expect(jobs[job]?.steps?.find(({ uses }) => uses === "./.github/actions/setup-bun")?.with).toEqual({
        prepare_sdk: "true",
      })
    }
    // Every apt install in CI is bounded. The v0.0.47-beta release build held
    // `Install Linux system dependencies` for over an hour, never reached the
    // compiler, and published nothing: `-y` stops neither a debconf prompt nor
    // the runner's own unattended-upgrades holding the lock.
    const boundedApt = (run: string) => ({ "timeout-minutes": 15, env: { DEBIAN_FRONTEND: "noninteractive" }, run })
    const aptRipgrep = "sudo --preserve-env=GITHUB_ACTIONS bash script/install-ubuntu-packages.sh ripgrep\n"
    expect(jobs.verify?.steps?.find(({ name }) => name === "Install critical build runtime dependencies")).toEqual({
      name: "Install critical build runtime dependencies",
      if: "needs.changes.outputs.scope == 'code'",
      ...boundedApt(aptRipgrep),
    })
    const unitSteps = jobs.unit?.steps ?? []
    const windowsPythonIndex = unitSteps.findIndex(({ name }) => name === "Setup Windows Python test runtime")
    const unitExecutionIndex = unitSteps.findIndex(({ name }) => name === "Run unit tests")
    expect({
      step: unitSteps[windowsPythonIndex],
      beforeUnitExecution: windowsPythonIndex >= 0 && windowsPythonIndex < unitExecutionIndex,
    }).toEqual({
      step: {
        name: "Setup Windows Python test runtime",
        if: "runner.os == 'Windows'",
        uses: "actions/setup-python@v7",
        with: { "python-version": "3.13" },
      },
      beforeUnitExecution: true,
    })
    expect(jobs.unit?.steps?.filter(({ name }) => name?.startsWith("Install "))).toEqual([
      {
        name: "Install Linux test runtime dependencies",
        if: "runner.os == 'Linux'",
        ...boundedApt(aptRipgrep),
      },
      {
        name: "Install macOS test runtime dependencies",
        if: "runner.os == 'macOS'",
        run: "bash script/install-macos-ripgrep.sh",
      },
      {
        name: "Install Windows test runtime dependencies",
        if: "runner.os == 'Windows'",
        shell: "pwsh",
        run: "./script/install-windows-ripgrep.ps1\nbun packages/opencorvus/script/prepare-test-process-supervisor.ts\n",
      },
      expect.objectContaining({
        name: "Install pinned Office rendering browser",
        "working-directory": "packages/opencorvus",
        "timeout-minutes": 10,
      }),
    ])
  })

  test("bootstraps every generator consumer and preserves the preload-owned unit process", async () => {
    for (const file of ["test.yml"]) {
      const workflow = await readWorkflow(file)
      const setup = (workflow.jobs?.verify?.steps ?? []).find(({ uses }) => uses === "./.github/actions/setup-bun")
      expect(setup?.with).toEqual({ prepare_sdk: "true" })
    }

    const packageDefinition = await Bun.file(
      path.join(import.meta.dir, "..", "packages", "opencorvus", "package.json"),
    ).json()
    expect(packageDefinition.scripts.test).toBe("bun script/run-tests.ts")
  })
})
