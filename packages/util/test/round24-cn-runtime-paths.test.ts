import { expect, test } from "bun:test"
import { OpenCorvusRuntimeRootError, resolveOpenCorvusRuntimePaths } from "../src/runtime-paths"

test("Windows defaults require the same fully qualified bases as OPENCORVUS_HOME", () => {
  const resolve = (env: NodeJS.ProcessEnv, home = "C:\\Users\\tester") =>
    resolveOpenCorvusRuntimePaths({ platform: "win32", home, env }).root
  for (const value of ["\\Data", "/Data", "C:Data"]) {
    expect(() => resolve({ LOCALAPPDATA: value })).toThrow(OpenCorvusRuntimeRootError)
    expect(() => resolve({ OPENCORVUS_HOME: value })).toThrow(OpenCorvusRuntimeRootError)
    expect(() => resolve({}, value)).toThrow(OpenCorvusRuntimeRootError)
  }
  expect(resolve({})).toBe("C:\\Users\\tester\\AppData\\Local\\opencorvus")
  expect(resolve({ LOCALAPPDATA: "D:\\Data" })).toBe("D:\\Data\\opencorvus")
  expect(resolve({ LOCALAPPDATA: "\\\\server\\share" })).toBe("\\\\server\\share\\opencorvus")
})
