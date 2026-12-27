import { describe, expect, test } from "bun:test"
import path from "node:path"
import {
  OpenCorvusRuntimeRootError,
  OpenCorvusTestRuntimeIsolationError,
  resolveOpenCorvusRuntimePaths,
} from "../src/runtime-paths"

describe("explicit runtime root", () => {
  function resolve(root: string, platform: NodeJS.Platform = "win32") {
    return resolveOpenCorvusRuntimePaths({ env: { OPENCORVUS_HOME: root }, platform, home: "" })
  }

  test("trims and normalizes fully qualified drive, network and Unix roots", () => {
    expect(resolve(" \tC:/work/../My Home/ \n").root).toBe("C:\\My Home")
    expect(resolve("  \\\\server\\share\\app  ").overlayEmbedded).toBe("\\\\server\\share\\app\\overlay\\embedded")
    expect(resolve("\\\\?\\C:\\work\\app").root).toBe("\\\\?\\C:\\work\\app")
    expect(resolve("\uFEFF /work/../My Home/ \n", "linux").root).toBe("/My Home")
  })

  for (const share of ["\\\\server\\share", "\\\\?\\UNC\\server\\share"]) {
    test("normalization anchors parent segments at " + share, () => {
      expect(resolve(share + "\\..\\app").root).toBe(share + "\\app")
      expect(resolve(share + "\\dir\\..\\..\\app").data).toBe(share + "\\app\\data")
      expect(resolveOpenCorvusRuntimePaths({
        env: { LOCALAPPDATA: share + "\\..\\app" }, platform: "win32", home: "C:\\home",
      }).root).toBe(share + "\\app\\opencorvus")
    })
  }

  test("blank and drive-dependent roots report configuration errors", () => {
    expect(() => resolve("\uFEFF \t\n")).toThrow("OPENCORVUS_HOME must not be blank")
    for (const root of ["\\app", "/app", "C:app", "\\\\server", "\\\\.\\pipe\\app"]) {
      expect(() => resolve(root)).toThrow(OpenCorvusRuntimeRootError)
    }
  })
})

describe("OpenCorvus test runtime paths", () => {
  test("Windows process isolation requires an explicit drive or share", () => {
    const resolve = (processRoot: string, root = processRoot + "\\runtime") => resolveOpenCorvusRuntimePaths({
      platform: "win32", home: "D:\\home",
      env: { OPENCORVUS_TEST_HOME: "D:\\home", OPENCORVUS_HOME: root, OPENCORVUS_TEST_PROCESS_ROOT: processRoot },
    })
    for (const base of ["D:\\test", "\\\\server\\share\\test", "\\\\?\\UNC\\server\\share\\test"]) {
      expect(resolve(base).root).toBe(base + "\\runtime")
    }
    for (const base of ["\\test", "/test", "D:test"]) {
      expect(() => resolve(base, "D:\\test\\runtime")).toThrow(
        "OPENCORVUS_TEST_HOME requires an absolute OPENCORVUS_TEST_PROCESS_ROOT from the test-runtime preload",
      )
    }
  })

  test("resolves a test runtime only inside its preload-owned process root", () => {
    const processRoot = path.resolve("test-runtime-process")
    const runtimeRoot = path.join(processRoot, "runtime")
    expect(
      resolveOpenCorvusRuntimePaths({
        env: {
          OPENCORVUS_HOME: runtimeRoot,
          OPENCORVUS_TEST_HOME: path.join(processRoot, "home"),
          OPENCORVUS_TEST_PROCESS_ROOT: processRoot,
        },
        platform: process.platform,
        home: path.join(processRoot, "home"),
      }).root,
    ).toBe(runtimeRoot)
  })

  test("returns a typed isolation error for a test home without preload authority", () => {
    expect(() =>
      resolveOpenCorvusRuntimePaths({
        env: { OPENCORVUS_TEST_HOME: path.resolve("test-home") },
        platform: process.platform,
        home: path.resolve("test-home"),
      }),
    ).toThrow(OpenCorvusTestRuntimeIsolationError)
  })

  test("returns a typed isolation error for a production runtime outside the test process root", () => {
    const processRoot = path.resolve("test-runtime-process")
    expect(() =>
      resolveOpenCorvusRuntimePaths({
        env: {
          OPENCORVUS_HOME: path.resolve("production-runtime"),
          OPENCORVUS_TEST_HOME: path.join(processRoot, "home"),
          OPENCORVUS_TEST_PROCESS_ROOT: processRoot,
        },
        platform: process.platform,
        home: path.join(processRoot, "home"),
      }),
    ).toThrow(OpenCorvusTestRuntimeIsolationError)
  })

  test("permits a child directory whose basename starts with double dots inside the test process root", () => {
    const processRoot = path.resolve("test-runtime-process")
    const dottedChild = path.join(processRoot, "..runtime")
    expect(
      resolveOpenCorvusRuntimePaths({
        env: {
          OPENCORVUS_HOME: dottedChild,
          OPENCORVUS_TEST_HOME: path.join(processRoot, "home"),
          OPENCORVUS_TEST_PROCESS_ROOT: processRoot,
        },
        platform: process.platform,
        home: path.join(processRoot, "home"),
      }).root,
    ).toBe(dottedChild)
  })
})
