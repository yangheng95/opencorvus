import { cp, mkdir } from "node:fs/promises"
import path from "node:path"
import { distributionOutputRoot } from "./generate-expert-squad-distribution"

const distributionDestination = path.resolve(import.meta.dir, "../dist/client/expert-squads")
await mkdir(path.dirname(distributionDestination), { recursive: true })
await cp(distributionOutputRoot, distributionDestination, { recursive: true, force: true })
console.log("Copied the canonical Expert Squad static distribution")
