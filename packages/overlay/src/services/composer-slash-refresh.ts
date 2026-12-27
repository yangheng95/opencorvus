import { createSignal } from "solid-js"

const [slashCatalogRevision, setSlashCatalogRevision] = createSignal(0)

export function composerSlashCatalogRevision(): number {
  return slashCatalogRevision()
}

export function invalidateComposerSlashCatalog(): void {
  setSlashCatalogRevision((revision) => revision + 1)
}
