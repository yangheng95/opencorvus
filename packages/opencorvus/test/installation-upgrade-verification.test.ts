import { nativeInstallBundle } from "../../../script/fixture/native-install-bundle"
import { describe, expect, test } from "bun:test"
import { Installation } from "@/installation"
import { Global } from "@/global"
import { resolveOpenCorvusRuntimePaths } from "@opencorvus-ai/util/runtime-paths"
import path from "node:path"
import fs from "node:fs/promises"
import { Shell } from "@/shell/shell"
import { memoryDirectory } from "./fixture/memory"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"

test("native upgrades follow each runtime bin directory and recognize existing legacy installations", () => {
  const windows = resolveOpenCorvusRuntimePaths({
    platform: "win32", home: "C:\\Users\\dev", env: { LOCALAPPDATA: "D:\\User Data\\Local" },
  })
  const mac = resolveOpenCorvusRuntimePaths({ platform: "darwin", home: "/Users/dev", env: {} })
  const linux = resolveOpenCorvusRuntimePaths({ platform: "linux", home: "/home/dev", env: { XDG_DATA_HOME: "/data" } })
  expect(Installation.methodForExecutable("d:/user data/LOCAL/OpenCorvus/bin/opencorvus.exe", windows.bin)).toBe("native")
  expect(Installation.methodForExecutable("/Users/dev/Library/Application Support/opencorvus/bin/opencorvus", mac.bin)).toBe("native")
  expect(Installation.methodForExecutable("/data/opencorvus/bin/opencorvus", linux.bin)).toBe("native")
  expect(Installation.methodForExecutable("/home/dev/.opencorvus/bin/opencorvus")).toBe("native")
  expect(Installation.methodForExecutable("/home/dev/.opencorvus/binary/opencorvus")).toBe("unknown")
  const root = path.join(process.env.OPENCORVUS_TEST_PROCESS_ROOT!, "custom runtime")
  const previous = process.env.OPENCORVUS_HOME
  try {
    process.env.OPENCORVUS_HOME = root
    expect(Global.Path.bin).toBe(path.join(root, "bin"))
    expect(Installation.methodForExecutable(path.join(root, "bin", "opencorvus"))).toBe("native")
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_HOME
    else process.env.OPENCORVUS_HOME = previous
  }
})

test("the local installer persists a usable PATH through spaces and single quotes", async () => {
  await using directory = await memoryDirectory()
  const bash = process.platform === "win32" ? Shell.acceptable() : Bun.which("bash")
  if (!bash || !/^bash(?:\.exe)?$/i.test(path.basename(bash))) {
    throw new Error(`Installer verification requires Bash, resolved ${bash}`)
  }
  await fs.copyFile(path.resolve(import.meta.dir, "../../../install"), path.join(directory.path, "install"))
  const { artifact } = await nativeInstallBundle(directory.path)
  await fs.rename(artifact.bundleDir, path.join(directory.path, "bundle"))
  const child = Bun.spawn([bash, "--noprofile", "--norc", "-ec", `
    test -n "$BASH_VERSION"
    export HOME="$PWD/test home" SHELL=/bin/bash GITHUB_ACTIONS=false
    export OPENCORVUS_HOME="$HOME/Library/Application Support/dev's opencorvus"
    mkdir -p "$HOME"
    touch "$HOME/.bashrc"
    suffix=""
    case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) suffix=.exe ;; esac
    bash ./install --bundle ./bundle >/dev/null
    source "$HOME/.bashrc"
    command -v "opencorvus$suffix"
  `], {
    cwd: directory.path,
    env: currentTestChildEnvironment(),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  expect(exit, stderr).toBe(0)
  expect(stdout.trim()).toEndWith("/test home/Library/Application Support/dev's opencorvus/bin/opencorvus" +
    (process.platform === "win32" ? ".exe" : ""))
})

type Runner = Parameters<typeof Installation.upgradeWithRunnerForTest>[2]

const success = (stdout = "1.2.3\n"): Awaited<ReturnType<Runner>> => ({
  exitCode: 0,
  stdout,
  stderr: "",
})

function runner(observations: Array<Awaited<ReturnType<Runner>> | Error>): Runner {
  return async () => {
    const next = observations.shift()
    if (!next) throw new Error("unexpected upgrade command")
    if (next instanceof Error) throw next
    return next
  }
}

async function failure(
  target: string,
  observations: Array<Awaited<ReturnType<Runner>> | Error>,
): Promise<InstanceType<typeof Installation.UpgradeFailedError>> {
  try {
    await Installation.upgradeWithRunnerForTest("native", target, runner(observations))
    throw new Error("upgrade unexpectedly succeeded")
  } catch (error) {
    expect(error).toBeInstanceOf(Installation.UpgradeFailedError)
    return error as InstanceType<typeof Installation.UpgradeFailedError>
  }
}

describe("native installation upgrade verification", () => {
  test("returns an observed exact-version receipt after installer and executable probe succeed", async () => {
    const calls: Array<{ stage: string; target: string; executable: string; stdin?: string }> = []
    const command: Runner = async (input) => {
      calls.push(input)
      if (input.stage === "installer_download") return success("#!/usr/bin/env bash\n")
      return input.stage === "installer" ? success("installer output") : success("v1.2.3\n")
    }

    const receipt = await Installation.upgradeWithRunnerForTest("native", "v1.2.3", command)

    expect(receipt).toEqual({
      method: "native",
      requestedVersion: "1.2.3",
      observedVersion: "1.2.3",
      executable: process.execPath,
    })
    expect(calls).toEqual([
      { stage: "installer_download", target: "1.2.3", executable: process.execPath },
      {
        stage: "installer",
        target: "1.2.3",
        executable: process.execPath,
        stdin: "#!/usr/bin/env bash\n",
      },
      { stage: "executable_probe", target: "1.2.3", executable: process.execPath },
    ])
  })

  test("returns the downloader observation without executing a successful installer or matching old probe", async () => {
    const error = await failure("1.2.3", [{ exitCode: 23, stdout: "partial", stderr: "install failed" }])

    expect(error.data).toMatchObject({
      stage: "installer",
      target: "1.2.3",
      exitCode: 23,
      stdout: "partial",
      stderr: "install failed",
    })
  })

  test("returns the installer observation when downloaded installation exits unsuccessfully", async () => {
    const error = await failure("1.2.3", [success("script"), { exitCode: 19, stdout: "", stderr: "bash failed" }])
    expect(error.data).toMatchObject({
      stage: "installer",
      target: "1.2.3",
      exitCode: 19,
      stderr: "bash failed",
    })
  })

  test("returns executable-probe failure for spawn, exit, and malformed-output observations", async () => {
    const spawn = await failure("1.2.3", [success("script"), success("installer"), new Error("executable missing")])
    expect(spawn.data).toMatchObject({
      stage: "executable_probe",
      target: "1.2.3",
      executable: process.execPath,
      exitCode: null,
    })

    const exit = await failure("1.2.3", [
      success("script"),
      success("installer"),
      { exitCode: 126, stdout: "", stderr: "denied" },
    ])
    expect(exit.data).toMatchObject({
      stage: "executable_probe",
      exitCode: 126,
      stderr: "denied",
    })

    for (const output of ["", "opencorvus 1.2.3", "1.2.3\nextra", "not-a-version"]) {
      const malformed = await failure("1.2.3", [success("script"), success("installer"), success(output)])
      expect(malformed.data).toMatchObject({
        stage: "executable_probe",
        target: "1.2.3",
        stdout: output,
      })
    }
  })

  test("returns a typed mismatch with both requested and observed exact versions", async () => {
    const error = await failure("1.2.3", [success("script"), success("installer"), success("1.2.2\n")])

    expect(error.data).toMatchObject({
      stage: "version_mismatch",
      target: "1.2.3",
      observedVersion: "1.2.2",
      executable: process.execPath,
      exitCode: 0,
    })
  })

  test("accepts repository release prereleases only by complete normalized equality", async () => {
    const receipt = await Installation.upgradeWithRunnerForTest(
      "native",
      "v1.2.3-beta.1",
      runner([success("script"), success("installer"), success("1.2.3-beta.1\n")]),
    )
    expect(receipt.observedVersion).toBe("1.2.3-beta.1")

    const invalid = await failure("release-1.2.3", [])
    expect(invalid.data).toMatchObject({
      stage: "version_mismatch",
      target: "release-1.2.3",
      exitCode: null,
    })

    for (const malformed of ["1.2.3..", "1.2.3-alpha..beta", "01.2.3", "1.2.3-."]) {
      const error = await failure(malformed, [])
      expect(error.data).toMatchObject({ stage: "version_mismatch", target: malformed })
    }
  })
})
