import { expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { nativeInstallBundle } from "./fixture/native-install-bundle"

const bash =
  process.platform === "win32"
    ? path.resolve(
        execFileSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true }).trim(),
        "../../../bin/bash.exe",
      )
    : "bash"
const shell = (filename: string) => filename.replaceAll("\\", "/")
async function isolated(
  check: (
    root: string,
    run: (args: string[], env?: NodeJS.ProcessEnv) => ReturnType<typeof execute>,
    bundle: string,
    exe: string,
  ) => Promise<void>,
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave40 install "))
  try {
    const { artifact } = await nativeInstallBundle(root)
    const run = (args: string[], env: NodeJS.ProcessEnv = {}) => execute(root, args, env)
    await check(root, run, artifact.bundleDir, artifact.executable)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}
function execute(root: string, args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync(bash, ["./install", ...args], {
    cwd: path.resolve(import.meta.dir, ".."),
    env: {
      ...process.env,
      HOME: shell(root),
      OPENCORVUS_HOME: shell(path.join(root, "app")),
      BASH_ENV: "",
      GITHUB_ACTIONS: "true",
      GITHUB_PATH: shell(path.join(root, "github-path")),
      VERSION: "",
      SHELL: undefined,
      ...env,
    },
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  })
}

test("published probe failure restores the previous generation and Fish writes only to the selected user root", async () => {
  await isolated(async (root, run, bundle, exe) => {
    const config = path.join(root, "config", "fish", "config.fish")
    await fs.mkdir(path.dirname(config), { recursive: true })
    await fs.writeFile(config, "")
    const args = ["--bundle", shell(bundle)]
    const installed = run(args, { SHELL: "/usr/bin/fish", XDG_CONFIG_HOME: shell(path.join(root, "config")) })
    expect(installed.status, installed.stderr).toBe(0)
    expect(await fs.readFile(config, "utf8")).toContain("fish_add_path")
    const published = path.join(root, "app", "bin", path.basename(exe))
    await fs.writeFile(exe, '#!/usr/bin/env bash\ncase "$0" in *.next.*/*) echo 1.2.3 ;; *) echo 9.9.9 ;; esac\n')
    const failure = run([...args, "--no-modify-path"])
    expect(failure.stderr).toContain("published version 9.9.9 differs from 1.2.3")
    expect(await fs.readFile(published, "utf8")).toContain("echo 1.2.3")
    expect((await fs.readFile(path.join(root, "github-path"), "utf8")).trim().split(/\r?\n/)).toEqual([
      shell(path.join(root, "app", "bin")),
    ])
    await fs.rm(path.join(bundle, "licenses", "OfficeCLI-NOTICE"))
    expect(run([...args, "--no-modify-path"]).stderr).toContain("OfficeCLI-NOTICE")
  })
}, 60000)

test("latest download pins both files, checks archive integrity and probes only the selected destination", async () => {
  await isolated(async (root, run, bundle, exe) => {
    const tools = path.join(root, "tools")
    await fs.mkdir(tools)
    await fs.copyFile(exe, path.join(tools, path.basename(exe)))
    const archive = path.join(root, "archive.tar.gz")
    execFileSync("tar", ["-czf", archive, "."], { cwd: bundle, windowsHide: true })
    const sum = createHash("sha256")
      .update(await fs.readFile(archive))
      .digest("hex")
    await fs.writeFile(
      path.join(tools, "curl"),
      `#!/usr/bin/env bash
set -eu
[ "$1" = -fsSL ]
shift
if [ "$1" = "https://api.github.com/repos/yangheng95/opencorvus/releases/latest" ]; then
  echo '{"tag_name":"v1.2.3"}'
  exit 0
fi
[ "$1" = -o ]
case "$3" in
  https://github.com/yangheng95/opencorvus/releases/download/v1.2.3/SHA256SUMS)
    for name in linux-x64 linux-x64-baseline linux-arm64 darwin-x64 darwin-x64-baseline darwin-arm64 windows-x64 windows-x64-baseline; do echo "${sum}  opencorvus-$name.tar.gz"; done > "$2" ;;
  https://github.com/yangheng95/opencorvus/releases/download/v1.2.3/opencorvus-*.tar.gz) cp "$HOME/archive.tar.gz" "$2" ;;
  *) exit 22 ;;
esac
`,
      { mode: 0o755 },
    )
    await fs.chmod(path.join(tools, path.basename(exe)), 0o755)
    const envFile = path.join(root, "commands.sh")
    await fs.writeFile(envFile, 'export PATH="$HOME/tools:$PATH"\nfunction curl() { "$HOME/tools/curl" "$@"; }\n')
    const env = { BASH_ENV: shell(envFile) }
    const installed = run(["--no-modify-path"], env)
    expect(installed.status, installed.stderr).toBe(0)
    const target = path.join(root, "app", "bin", path.basename(exe))
    expect(await fs.readFile(target, "utf8")).toEqual(await fs.readFile(exe, "utf8"))
    await fs.appendFile(archive, "corrupt")
    const rejected = run(["--no-modify-path"], { ...env, OPENCORVUS_HOME: shell(path.join(root, "other")) })
    expect(rejected.stderr).toContain("SHA-256 mismatch")
  })
}, 60000)

test("the next owner recovers an interrupted rename before staging a new generation", async () => {
  await isolated(async (root, run, bundle, exe) => {
    const bin = path.join(root, "app", "bin")
    const previous = bin + ".prev.2147483646"
    await fs.mkdir(previous, { recursive: true })
    await fs.writeFile(path.join(previous, "generation"), "previous")
    await fs.mkdir(bin + ".install")
    await fs.writeFile(path.join(bin + ".install", "owner"), "2147483646")
    await fs.writeFile(exe, "#!/usr/bin/env bash\necho 9.9.9\n")
    const rejected = run(["--bundle", shell(bundle), "--no-modify-path"])
    expect(rejected.stderr).toContain("staged version 9.9.9 differs from 1.2.3")
    expect(await fs.readFile(path.join(bin, "generation"), "utf8")).toBe("previous")
  })
}, 30000)
