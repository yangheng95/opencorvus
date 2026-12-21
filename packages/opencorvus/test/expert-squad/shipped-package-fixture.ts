import path from "node:path"
import { shippedPackageInventory, shippedSource } from "../../script/expert-squad-shipped-inventory"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"

// Compare installed revisions with the authored shipment bytes, including on CRLF checkouts.
const packages = shippedPackageInventory(path.resolve(import.meta.dir, "../../../.."))

export function shippedPackage(id: string) {
  const pkg = packages.find(entry => entry.id === id)
  if (!pkg) throw new Error(`Missing shipped package ${id}`)
  return ExpertSquadRegistry.loadEmbeddedPackage(shippedSource(pkg))
}
