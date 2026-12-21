import fs from "node:fs/promises"
import path from "node:path"

export const mailboxWriterModes = [
  "mailbox-record",
  "mailbox-read",
  "mailbox-readall",
  "mailbox-archive",
  "mailbox-restore",
  "mailbox-delete",
] as const

export const writerReadyMs = 30_000

export type WriterReadiness = {
  label: string
  child: ReturnType<typeof Bun.spawn>
  stdout: Promise<string>
  stderr: Promise<string>
}

export async function waitForTaskWriters(directory: string, mode: string, workers: WriterReadiness[]) {
  const deadline = Date.now() + writerReadyMs
  for (;;) {
    for (const worker of workers) {
      if (worker.child.exitCode === null) continue
      const [stdout, stderr] = await Promise.all([worker.stdout, worker.stderr])
      throw new Error(
        `Task ${mode} writer ${worker.label} exited before start (exit=${worker.child.exitCode}); STDERR=${stderr.slice(-1200)}; STDOUT=${stdout.slice(-1200)}`,
      )
    }
    const ready = await Promise.all(
      workers.map((worker) =>
        fs.stat(path.join(directory, `${mode}-${worker.label}.ready`)).then(
          () => true,
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return false
            throw error
          },
        ),
      ),
    )
    if (ready.every(Boolean)) return
    if (Date.now() > deadline) {
      const pending = workers.filter((_, index) => !ready[index]).map((worker) => worker.label)
      throw new Error(`Task ${mode} writers did not initialize within ${writerReadyMs}ms; pending=${pending.join(",")}`)
    }
    await Bun.sleep(10)
  }
}
