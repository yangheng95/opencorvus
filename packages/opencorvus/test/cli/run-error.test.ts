import { expect, test } from "bun:test"
import yargs from "yargs"
import { NamedError } from "@opencorvus-ai/util/error"
import { isJsonRun, runErrorObject } from "../../src/cli/run-error"
import { local,t } from "../../src/cli/interactive/i18n"
import { resolveRunAgent, RunCommand } from "../../src/cli/cmd/run"

function parseRun(...args: string[]) {
  return yargs().exitProcess(false).strict()
    .command({ ...RunCommand, handler() {} })
    .fail((message, error) => { throw error ?? new Error(message) })
    .parseSync(["run", "Review.", ...args])
}

test("run validates explicit execution options before selecting a project or a command", () => {
  for (const name of ["attach", "dir", "model", "agent", "variant", "command"]) {
    const flag = `--${name}`
    const invalidValue = flag + local(" requires one non-empty value", " 需要一个非空值")
    expect(() => parseRun(flag)).toThrow(name === "command" ? invalidValue : "Not enough arguments following: " + name)
    for (const args of [[flag + "="], [flag, "  "], [flag, "first", flag, "second"]]) {
      expect(() => parseRun(...args)).toThrow(invalidValue)
    }
  }
  expect(() => parseRun("--file", "public.txt", "--file")).toThrow("Not enough arguments following: file")
  expect(() => parseRun("-f", "public.txt","-f", "")).toThrow(local("--file requires a path", "--file 需要路径"))
  expect(() => parseRun("--title", "West", "--title", "East")).toThrow(local("--title accepts one value", "--title 仅接受一个值"))
})

test("run retains literal paths, multiple files and automatic title selection", () => {
  expect(parseRun("--dir", "Case files", "-f", "a b", "-f", "c", "--file", " d ", "--title")).toMatchObject({
    dir: "Case files", file: ["a b", "c", " d "], title: "",
  })
})

test("run JSON mode recognizes both supported option spellings before startup", () => {
  expect(isJsonRun(["run", "--format", "json", "hello"])).toBe(true)
  expect(isJsonRun(["--log-level", "ERROR", "run", "--format=json", "hello"])).toBe(true)
})

test("run errors preserve the server named error contract", () => {
  const error = { name: "APIError", data: { message: "Provider returned HTTP 401", statusCode: 401 } }
  expect(runErrorObject(error)).toEqual(error)
  expect(runErrorObject(new NamedError.Unknown({ message: "Missing model" }))).toEqual({
    name: "UnknownError",
    data: { message: "Missing model" },
  })
  expect(runErrorObject(new Error("Connection closed"))).toEqual({
    name: "Error",
    data: { message: "Connection closed" },
  })
})

test("explicit chat resolves its public ID outside a project Instance", async () => {
  expect(await resolveRunAgent("chat")).toBe("chat")
  expect(await resolveRunAgent("coding")).toBe("coding")
  expect(await resolveRunAgent("work")).toBe("work")
  for (const id of ["unknown-agent", "control", "mission"]) {
    await expect(resolveRunAgent(id)).rejects.toThrow(t("invalidAgent", { id }))
  }
})
