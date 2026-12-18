import { readFileEntry } from "../../src/util/file-entry"
import { Filesystem } from "../../src/util/filesystem"

const entry = await readFileEntry(process.argv[2]!)
process.stdout.write(JSON.stringify({
  address: entry.address,
  physical: await Filesystem.realpath(entry.address),
  content: await Filesystem.readText(entry.address),
}))
