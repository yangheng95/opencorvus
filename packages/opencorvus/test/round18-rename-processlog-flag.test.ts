import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Flag } from "../src/flag/flag"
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
