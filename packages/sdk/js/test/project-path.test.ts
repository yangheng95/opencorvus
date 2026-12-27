import { expect, test } from "bun:test"
import { PROJECT_RELATIVE_PATH_CONTRACT, ProjectRelativePathSchema } from "../src/project-path.js"

test.each(["COM¹.txt", "lpt².xlsx", "COM³", "LPT9.csv"])("reports the project path error for %s", (name) => {
  const result = ProjectRelativePathSchema.safeParse(`reports/${name}`)
  if (result.success) throw new Error("Expected a reserved Windows device name")
  expect(result.error.issues).toEqual([{ code: "custom", path: [], message: PROJECT_RELATIVE_PATH_CONTRACT }])
})

test("retains ordinary names containing superscript digits", () => {
  expect(ProjectRelativePathSchema.parse("reports/area².txt")).toBe("reports/area².txt")
})
