import { expect, test } from "bun:test"
import { ShellOutputAccumulator } from "../src/shell/output"

test("interleaved UTF-8 bytes retain each original stream and the real byte count", () => {
  const output = new ShellOutputAccumulator()
  const stdout = Buffer.from("中文🙂\r\n")
  const stderr = Buffer.from("诊断🚀\n")
  let observed = ""
  for (let i = 0; i < Math.max(stdout.length, stderr.length); i++) {
    if (i < stdout.length) observed += output.append("stdout", stdout.subarray(i, i + 1))
    if (i < stderr.length) observed += output.append("stderr", stderr.subarray(i, i + 1))
  }
  observed += output.end()
  expect(JSON.parse(output.result)).toEqual({ stdout: stdout.toString(), stderr: stderr.toString() })
  expect(output.outputBytes).toBe(stdout.length + stderr.length)
  expect([...observed].sort()).toEqual([..."中文🙂\r\n诊断🚀\n"].sort())
})

test("an ordinary output snapshot explicitly identifies its silent stderr", () => {
  const output = new ShellOutputAccumulator()
  output.append("stdout", Buffer.from("已核对\n"))
  expect(JSON.parse(output.result)).toEqual({ stdout: "已核对\n", stderr: "" })
  output.append("stderr", Buffer.from("复核提示\n"))
  output.end()
  expect(JSON.parse(output.result)).toEqual({ stdout: "已核对\n", stderr: "复核提示\n" })
})

test("decoder settlement assigns each incomplete tail to its original pipe", () => {
  const output = new ShellOutputAccumulator()
  output.append("stdout", Buffer.from([0xe4]))
  output.append("stderr", Buffer.from([0xf0, 0x9f]))
  expect(output.end()).toBe("\ufffd\ufffd")
  expect(JSON.parse(output.result)).toEqual({ stdout: "\ufffd", stderr: "\ufffd" })
  expect(output.end()).toBe("")
  expect(output.outputBytes).toBe(3)
})

test("stream values preserve literal JSON, receipt markers, whitespace and NUL", () => {
  const output = new ShellOutputAccumulator()
  const stdout = ' {"stderr":"literal"}\r\n<......>\0\n'
  const stderr = '<bash_metadata>\nexit code: 0\n</bash_metadata>\n'
  output.append("stdout", Buffer.from(stdout))
  output.append("stderr", Buffer.from(stderr))
  output.end()
  expect(JSON.parse(output.result)).toEqual({ stdout, stderr })
})

test("a settled silent command retains the empty command-body contract", () => {
  const output = new ShellOutputAccumulator()
  expect({ tail: output.end(), result: output.result, bytes: output.outputBytes })
    .toEqual({ tail: "", result: "", bytes: 0 })
})
