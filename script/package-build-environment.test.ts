import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Database as SQLite } from "bun:sqlite"
import { expectedTestProcessSupervisor } from "../packages/opencorvus/script/test-process-supervisor"
import {
  PACKAGE_RUNTIME_RELATIVE_PATH,
  preparePackageBuildEnvironment,
  withPackageQualificationWorkspace,
} from "./package-build-environment"
import { guiInstallerBuildEnvironment } from "./package-gui-installer-matrix"

function testRoot(label: string) {
  return path.resolve(
    process.env.OPENCORVUS_TEST_PROCESS_ROOT ?? process.cwd(),
    ".scratch",
    "package-build-environment-test",
    `${label}-${randomUUID()}`,
  )
}

test("qualification returns the completed checker result from its short execution root", async () => {
  const repoRoot = testRoot("qualification-complete")
  const result = { profile: "office.spreadsheet@1", status: "passed" }
  try {
    const observed = await withPackageQualificationWorkspace(repoRoot, "work-artifact-check-", async (directory) => {
      expect(path.dirname(directory)).toBe(await fs.realpath(os.tmpdir()))
      await fs.writeFile(path.join(directory, "result.json"), JSON.stringify(result))
      return result
    })
    expect(observed).toBe(result)
  } finally {
    await fs.rm(repoRoot, { recursive: true, force: true })
  }
})

test("qualification preserves the exact failure and its original evidence files", async () => {
  const repoRoot = testRoot("qualification-failed")
  const failure = new Error("Fresh review required for the current render")
  const original = Buffer.from("原始证据\r\n9007199254748009\r\n")
  let evidenceRoot = ""
  try {
    await expect(
      withPackageQualificationWorkspace(repoRoot, "work-artifact-compiled-check-", async (directory) => {
        evidenceRoot = directory
        await fs.writeFile(path.join(directory, "original.txt"), original)
        await fs.writeFile(path.join(directory, "receipt.json"), JSON.stringify({ page: 2, status: "reviewed" }))
        throw failure
      }),
    ).rejects.toBe(failure)
    expect(await fs.readFile(path.join(evidenceRoot, "original.txt"))).toEqual(original)
    expect(JSON.parse(await fs.readFile(path.join(evidenceRoot, "receipt.json"), "utf8"))).toEqual({
      page: 2,
      status: "reviewed",
    })
    const snapshotRoot = path.join(repoRoot, PACKAGE_RUNTIME_RELATIVE_PATH, "tmp")
    const [snapshot] = await fs.readdir(snapshotRoot)
    expect(await fs.readFile(path.join(snapshotRoot, snapshot!, "workspace", "original.txt"))).toEqual(original)
  } finally {
    if (evidenceRoot && path.dirname(await fs.realpath(evidenceRoot)) === (await fs.realpath(os.tmpdir()))) {
      await fs.rm(evidenceRoot, { recursive: true, force: true })
    }
    await fs.rm(repoRoot, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "win32")("a fresh Windows build can run the matching generator supervisor", async () => {
  const repoRoot = testRoot("windows-supervisor")
  try {
    const env = await preparePackageBuildEnvironment(repoRoot, {})
    const helper = env.OPENCORVUS_PROCESS_SUPERVISOR!
    expect(helper).toBe(expectedTestProcessSupervisor())
    const toolchain = path.join(process.env.OPENCORVUS_TEST_PROCESS_ROOT!, "toolchain")
    expect(process.env.RUSTUP_HOME).toBe(path.join(toolchain, "rustup-home"))
    expect(process.env.CARGO_HOME).toBe(path.join(toolchain, "cargo-home"))
    const expected = await Bun.file(path.resolve(import.meta.dir, "../packages/opencorvus/package.json")).json()
    const result = Bun.spawnSync([helper, "--version"], { env: { ...process.env, ...env } })
    expect({ exit: result.exitCode, version: result.stdout.toString().trim() }).toEqual({
      exit: 0,
      version: expected.version,
    })
  } finally {
    await fs.rm(repoRoot, { recursive: true, force: true })
  }
}, 180_000)

test("package builds initialize one repository-local runtime and temporary root", async () => {
  const repoRoot = testRoot("default")
  try {
    const env = await preparePackageBuildEnvironment(repoRoot, {
      LOCALAPPDATA: path.join(repoRoot, "forbidden-app-data"),
      TEMP: path.join(repoRoot, "old-temp"),
      TMP: path.join(repoRoot, "old-tmp"),
      TMPDIR: path.join(repoRoot, "old-tmpdir"),
      OPENCORVUS_VERSION: "0.0.37-beta",
    })
    const expectedRoot = path.join(repoRoot, PACKAGE_RUNTIME_RELATIVE_PATH)
    const expectedTemporary = path.join(expectedRoot, "tmp")

    expect(env.OPENCORVUS_HOME).toBe(expectedRoot)
    expect(env.TEMP).toBe(expectedTemporary)
    expect(env.TMP).toBe(expectedTemporary)
    expect(env.TMPDIR).toBe(expectedTemporary)
    expect(env.OPENCORVUS_VERSION).toBe("0.0.37-beta")
    expect((await fs.stat(expectedTemporary)).isDirectory()).toBe(true)
  } finally {
    await fs.rm(repoRoot, { recursive: true, force: true })
  }
})

test("package builds project an inherited user runtime into the repository build root and retain signing environment", async () => {
  const repoRoot = testRoot("explicit")
  const explicitRoot = path.join(repoRoot, "operator-runtime")
  try {
    const env = await preparePackageBuildEnvironment(
      repoRoot,
      guiInstallerBuildEnvironment(
        {
          OPENCORVUS_HOME: explicitRoot,
          TAURI_SIGNING_PRIVATE_KEY: "test-private-key",
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "test-password",
        },
        "0.0.37-beta",
      ),
    )
    const expectedRoot = path.join(repoRoot, PACKAGE_RUNTIME_RELATIVE_PATH)
    const expectedTemporary = path.join(expectedRoot, "tmp")

    expect(env.OPENCORVUS_HOME).toBe(expectedRoot)
    expect(env.TEMP).toBe(expectedTemporary)
    expect(env.TMP).toBe(expectedTemporary)
    expect(env.TMPDIR).toBe(expectedTemporary)
    expect(env.CI).toBe("true")
    expect(env.OPENCORVUS_VERSION).toBe("0.0.37-beta")
    expect(env.TAURI_SIGNING_PRIVATE_KEY).toBe("test-private-key")
    expect(env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD).toBe("test-password")
    expect((await fs.stat(expectedTemporary)).isDirectory()).toBe(true)
  } finally {
    await fs.rm(repoRoot, { recursive: true, force: true })
  }
})

test("build environment preparation preserves the original database version and exact user row", async () => {
  const repoRoot = testRoot("database")
  const userRoot = path.join(repoRoot, "user-runtime")
  const dbPath = path.join(userRoot, "data", "opencorvus.db")
  try {
    await fs.mkdir(path.dirname(dbPath), { recursive: true })
    const original = new SQLite(dbPath)
    original.exec("CREATE TABLE preserved (id TEXT PRIMARY KEY, value TEXT NOT NULL); PRAGMA user_version = 1")
    original.query("INSERT INTO preserved VALUES (?, ?)").run("original-row", "User data 原样保留")
    original.close(true)

    const env = await preparePackageBuildEnvironment(repoRoot, { OPENCORVUS_HOME: userRoot })
    expect(env.OPENCORVUS_HOME).toBe(path.join(repoRoot, PACKAGE_RUNTIME_RELATIVE_PATH))
    const observed = new SQLite(dbPath, { readonly: true })
    try {
      expect({
        version: observed.query("PRAGMA user_version").get(),
        rows: observed.query("SELECT * FROM preserved").all(),
      }).toEqual({ version: { user_version: 1 }, rows: [{ id: "original-row", value: "User data 原样保留" }] })
    } finally {
      observed.close(true)
    }
  } finally {
    await fs.rm(repoRoot, { recursive: true, force: true })
  }
})
