import { expect, test } from "bun:test"
import { projectWebResource } from "../src/utils/server-path"

test.each(["D:\\演示\\shift", "/work/shift", "\\\\host\\share\\shift"])("web resources resolve from the declaring file in %s", (directory) => {
  const entry = { directory, path: "board/index.html" }
  const css = projectWebResource("./css/theme%20A.css?v=3", entry)!
  expect(css).toEqual({ path: "board/css/theme A.css", fragment: "" })
  expect(projectWebResource("../icons/%E7%AE%B1%23.svg?v=2#pin", { directory, path: css.path }))
    .toEqual({ path: "board/icons/箱#.svg", fragment: "#pin" })
  expect(projectWebResource("../assets/100%25%2520.jpg", entry)).toEqual({ path: "assets/100%%20.jpg", fragment: "" })
  expect(() => projectWebResource("../%2e%2e/outside.css", entry)).toThrow("Expected a resource within the project")
  expect(() => projectWebResource("icons%2Fcard.svg", entry)).toThrow("Invalid web resource path segment")
})
