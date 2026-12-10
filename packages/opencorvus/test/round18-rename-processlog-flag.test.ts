import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Flag } from "../src/flag/flag"
import { decodeRawBase64Payload } from "../src/util/base64"
import { normalizeExecutableArgv, unwrapCommandQuotes } from "../src/util/command"
import {
  renameNoReplace,
  renameNoReplaceWriteThrough,
  renameReplace,
  renameReplaceWriteThrough,
} from "../src/util/rename-no-replace"

describe("Round 18: util/rename-no-replace NUL-byte path safety contract", () => {
  test("rejects embedded NUL bytes in source or target with EINVAL across all four atomic rename entry points", async () => {
    const ops = [
      ["renameReplace", renameReplace],
      ["renameReplaceWriteThrough", renameReplaceWriteThrough],
      ["renameNoReplace", renameNoReplace],
      ["renameNoReplaceWriteThrough", renameNoReplaceWriteThrough],
    ] as const

    for (const [, op] of ops) {
      await expect(op("src\0evil", "dest")).rejects.toMatchObject({
        code: "EINVAL",
        message: "Invalid rename path",
      })
      await expect(op("src", "dest\0evil")).rejects.toMatchObject({
        code: "EINVAL",
        message: "Invalid rename path",
      })
    }
  })

  test("renames across long paths exceeding 260 characters without replacing existing targets", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-long-rename-"))
    try {
      const deep = path.join(root, "segment-".repeat(12), "nested-".repeat(12), "leaf-".repeat(10))
      await fs.mkdir(deep, { recursive: true })
      const source = path.join(deep, "source-payload.txt")
      const target = path.join(deep, "target-payload.txt")
      const second = path.join(deep, "second-payload.txt")
      expect(target.length).toBeGreaterThan(260)
      await fs.writeFile(source, "atomic-long-path", "utf8")
      await renameNoReplace(source, target)
      expect(await fs.readFile(target, "utf8")).toBe("atomic-long-path")

      await fs.writeFile(second, "collision", "utf8")
      await expect(renameNoReplace(second, target)).rejects.toMatchObject({ code: "EEXIST" })
      expect(await fs.readFile(target, "utf8")).toBe("atomic-long-path")
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe("Round 29: util/base64 strict padding contract", () => {
  test("decodes canonical padded and unpadded base64 and rejects malformed partial padding", () => {
    expect({
      paddedOne: Array.from(decodeRawBase64Payload("AQ==", "test")),
      unpaddedOne: Array.from(decodeRawBase64Payload("AQ", "test")),
      paddedTwo: Array.from(decodeRawBase64Payload("AQI=", "test")),
      unpaddedTwo: Array.from(decodeRawBase64Payload("AQI", "test")),
    }).toEqual({
      paddedOne: [1],
      unpaddedOne: [1],
      paddedTwo: [1, 2],
      unpaddedTwo: [1, 2],
    })

    for (const invalid of ["AA=", "A=", "A==", "AQ=A", "AR"]) {
      expect(() => decodeRawBase64Payload(invalid, "test")).toThrow("test: invalid base64 payload")
    }
  })
})

describe("Round 30: util/command quote unwrapping contract", () => {
  test("unwraps single and nested alternating outer quotes while keeping multi-quoted strings intact", () => {
    expect({
      doubleQuoted: unwrapCommandQuotes('  "C:\\Program Files\\tool\\bin.exe"  '),
      singleQuoted: unwrapCommandQuotes("'/opt/my tool/bin'"),
      nestedAlternating: unwrapCommandQuotes('"\'/opt/my tool/bin\'"'),
      emptyQuoted: unwrapCommandQuotes('""'),
      multiSingleQuoted: unwrapCommandQuotes("'foo' 'bar'"),
      multiDoubleQuoted: unwrapCommandQuotes('"C:\\bin\\a.exe" "arg"'),
      argv: normalizeExecutableArgv(['"C:\\Program Files\\node.exe"', "--version"]),
    }).toEqual({
      doubleQuoted: "C:\\Program Files\\tool\\bin.exe",
      singleQuoted: "/opt/my tool/bin",
      nestedAlternating: "/opt/my tool/bin",
      emptyQuoted: "",
      multiSingleQuoted: "'foo' 'bar'",
      multiDoubleQuoted: '"C:\\bin\\a.exe" "arg"',
      argv: ["C:\\Program Files\\node.exe", "--version"],
    })
  })
})

describe("Round 18: util/process-error-logging idempotency and fault isolation contract", () => {
  test("installs process error handlers idempotently and preserves the original fatal error even if logging throws", () => {
    const logMod = path.resolve(import.meta.dir, "../src/util/log.ts")
    const errMod = path.resolve(import.meta.dir, "../src/util/process-error-logging.ts")

    const idempotencyRun = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `
          import { installProcessErrorLogging } from ${JSON.stringify(errMod)};
          const beforeRej = process.listenerCount("unhandledRejection");
          const beforeExc = process.listenerCount("uncaughtException");
          installProcessErrorLogging();
          installProcessErrorLogging();
          installProcessErrorLogging();
          console.log(JSON.stringify({
            addedRej: process.listenerCount("unhandledRejection") - beforeRej,
            addedExc: process.listenerCount("uncaughtException") - beforeExc,
          }));
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    )

    expect(idempotencyRun.exitCode).toBe(0)
    expect(JSON.parse(idempotencyRun.stdout.toString("utf8").trim())).toEqual({
      addedRej: 1,
      addedExc: 1,
    })

    const faultIsolationRun = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `
          import { Log } from ${JSON.stringify(logMod)};
          import { installProcessErrorLogging } from ${JSON.stringify(errMod)};
          Log.Default.error = () => { throw new Error("BROKEN_LOG_SINK"); };
          installProcessErrorLogging();
          setTimeout(() => { throw new Error("ORIGINAL_FATAL_BOOM"); }, 0);
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    )

    const stderr = faultIsolationRun.stderr.toString("utf8")
    expect(faultIsolationRun.exitCode).not.toBe(0)
    expect(stderr).toContain("ORIGINAL_FATAL_BOOM")
  })
})

describe("Round 18: flag/flag safe-integer env parsing contract", () => {
  test("accepts positive safe integers and falls back to default for unsafe, zero, negative, or non-integer values", () => {
    const key = "OPENCORVUS_PROJECT_RUNTIME_CACHE_LIMIT"
    const previous = process.env[key]
    const read = (raw: string | undefined) => {
      if (raw === undefined) delete process.env[key]
      else process.env[key] = raw
      return Flag.OPENCORVUS_PROJECT_RUNTIME_CACHE_LIMIT
    }

    try {
      expect({
        unset: read(undefined),
        valid: read("12"),
        maxSafe: read(String(Number.MAX_SAFE_INTEGER)),
        unsafeNext: read("9007199254740993"),
        unsafeScientific: read("1e20"),
        zero: read("0"),
        negative: read("-5"),
        float: read("2.5"),
        garbage: read("abc"),
      }).toEqual({
        unset: 4,
        valid: 12,
        maxSafe: Number.MAX_SAFE_INTEGER,
        unsafeNext: 4,
        unsafeScientific: 4,
        zero: 4,
        negative: 4,
        float: 4,
        garbage: 4,
      })
    } finally {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    }
  })
})
