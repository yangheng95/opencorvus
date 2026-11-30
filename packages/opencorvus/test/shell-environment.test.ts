import { expect, test } from "bun:test"
import { sanitizeShellEnvironment } from "@/shell/environment"

test("product text shells project a UTF-8 standard-stream default", () => {
  expect(sanitizeShellEnvironment({ PATH: "original-path" }, { PROJECT_VALUE: "current-project" })).toEqual({
    PATH: "original-path",
    PROJECT_VALUE: "current-project",
    PYTHONIOENCODING: "utf-8",
    WSL_UTF8: "1",
  })
})

test("explicit host and project standard-stream encodings retain their precedence", () => {
  expect([
    sanitizeShellEnvironment({ PYTHONIOENCODING: "latin-1" }, {}),
    sanitizeShellEnvironment({ PYTHONIOENCODING: "latin-1" }, { PYTHONIOENCODING: "ascii" }),
  ]).toEqual([
    { PYTHONIOENCODING: "latin-1", WSL_UTF8: "1" },
    { PYTHONIOENCODING: "ascii", WSL_UTF8: "1" },
  ])
})

test("environment-name identity follows the native platform while project values win", () => {
  const base = { PYTHONIOENCODING: "latin-1", Path: "host-path" }
  const override = { pythonioencoding: "ascii", PATH: "project-path" }
  expect(sanitizeShellEnvironment(base, override)).toEqual(
    process.platform === "win32"
      ? { pythonioencoding: "ascii", PATH: "project-path", WSL_UTF8: "1" }
      : { ...base, ...override, WSL_UTF8: "1" },
  )
  expect({ base, override }).toEqual({
    base: { PYTHONIOENCODING: "latin-1", Path: "host-path" },
    override: { pythonioencoding: "ascii", PATH: "project-path" },
  })
})

test.skipIf(process.platform !== "win32")("the final execution-guard layer owns its native environment name", () => {
  const plugin = { BASH_ENV: "plugin-first", bash_env: "plugin-second" }
  const guard = { BASH_ENV: "execution-guard" }
  expect(sanitizeShellEnvironment({}, plugin, guard)).toEqual({
    BASH_ENV: "execution-guard",
    PYTHONIOENCODING: "utf-8",
    WSL_UTF8: "1",
  })
})

test("explicit WSL stream encoding follows host, project and guard precedence", () => {
  const base = { WSL_UTF8: "0" }
  const project = { wsl_utf8: "1" }
  const guard = { WSL_UTF8: "0" }
  expect(sanitizeShellEnvironment(base)).toEqual({ WSL_UTF8: "0", PYTHONIOENCODING: "utf-8" })
  expect(sanitizeShellEnvironment(base, project)).toEqual(
    process.platform === "win32"
      ? { wsl_utf8: "1", PYTHONIOENCODING: "utf-8" }
      : { ...base, ...project, PYTHONIOENCODING: "utf-8" },
  )
  expect(sanitizeShellEnvironment(base, project, guard)).toEqual(
    process.platform === "win32"
      ? { WSL_UTF8: "0", PYTHONIOENCODING: "utf-8" }
      : { WSL_UTF8: "0", wsl_utf8: "1", PYTHONIOENCODING: "utf-8" },
  )
  expect({ base, project, guard }).toEqual({
    base: { WSL_UTF8: "0" },
    project: { wsl_utf8: "1" },
    guard: { WSL_UTF8: "0" },
  })
})
