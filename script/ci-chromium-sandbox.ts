import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"

// Ubuntu restricts unprivileged user namespaces for binaries outside the
// distribution profiles. Bind the Chromium exception to one job-owned file.
export function chromiumProfile(browser: string, runnerTemp: string) {
  const root = path.posix.join(runnerTemp, "opencorvus-office-browsers")
  const relative = path.posix.relative(root, browser)
  if (
    !path.posix.isAbsolute(runnerTemp) ||
    !/^\/[a-zA-Z0-9_./-]+$/.test(browser) ||
    browser !== path.posix.normalize(browser) ||
    !/^chromium-\d+\/chrome-linux[\w-]*\/chrome$/.test(relative)
  ) throw new Error("Expected the pinned Chromium executable in the CI browser directory")
  return `abi <abi/4.0>,
include <tunables/global>

profile opencorvus-ci-chromium "${browser}" flags=(unconfined) {
  userns,
}
`
}

if (import.meta.main) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.platform !== "linux" || !process.env.RUNNER_TEMP) {
    throw new Error("Expected a Linux GitHub Actions runner")
  }
  const browser = realpathSync(process.argv[2]!)
  if (!statSync(browser).isFile()) throw new Error("Expected a Chromium executable")
  const setting = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns"
  if (existsSync(setting) && readFileSync(setting, "utf8").trim() === "1") {
    const input = chromiumProfile(browser, realpathSync(process.env.RUNNER_TEMP))
    execFileSync("sudo", ["-n", "apparmor_parser", "--replace"], { input, stdio: ["pipe", "inherit", "inherit"] })
    console.log("Prepared Chromium sandbox for", browser)
  }
}
