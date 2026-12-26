import fs from "node:fs"
import path from "node:path"
import { Memory } from "../../src/memory"
import { ProjectMemory } from "../../src/memory/project-memory"
import { Database } from "../../src/storage/db"

const [root, dbPath, projectId, writer] = process.argv.slice(2)
if (!root || !dbPath || !projectId || !writer || Database.Path() !== dbPath || root !== process.env.OPENCORVUS_TEST_PROCESS_ROOT)
  throw new Error("Memory writer requires the parent's isolated database")

try {
  Memory.listFiles({ projectId })
  fs.writeFileSync(path.join(root, `memory-writer-${writer}.ready`), "ready")
  const deadline = Date.now() + 30_000
  while (!fs.existsSync(path.join(root, "memory-writers.start"))) {
    if (Date.now() > deadline) throw new Error("Memory writers did not start")
    await Bun.sleep(5)
  }
  const created = ProjectMemory.readForOrganization(projectId).snapshot.timeCreated
  const receipts: { id: string; title: string; projectId: string }[] = []
  for (let i = 1; i <= 16; i++) {
    const title = `handoff ${writer} revision ${i}`
    const file = Memory.writeFile({
      projectId, source: "agent", kind: "fact", key: "warehouse-handoff", title,
      content: `## Dispatch\n\n${title}\n\n## Receipt\n\nConfirmed ${writer} / ${i}`,
    })
    receipts.push({ id: file.id, title: file.title, projectId: file.projectId })
  }
  process.stdout.write(JSON.stringify({ created, receipts }))
} finally {
  Database.close()
}
