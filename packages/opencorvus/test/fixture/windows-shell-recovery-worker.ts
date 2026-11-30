import fs from "node:fs/promises"

if (!process.env.OPENCORVUS_TEST_PROCESS_ROOT) throw new Error("An inherited isolated test runtime is required")
const { ProcessSupervisor } = await import("@/shell/process-supervisor")
const { currentRuntimeProcessOccurrence } = await import("@/runtime/process-occurrence")
const occurrence = currentRuntimeProcessOccurrence()
const result = await ProcessSupervisor.recoverOrphanedWindowsRequests({ currentOccurrenceID: occurrence.occurrenceID })
await fs.writeFile(process.argv[2], JSON.stringify({ pid: occurrence.pid, occurrenceID: occurrence.occurrenceID, result }) + "\n")
process.stdout.write("recovery-complete")
