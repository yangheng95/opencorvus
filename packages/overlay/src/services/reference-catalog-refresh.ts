import { createSignal } from "solid-js"

// Skills, Mission Skills and squads share one composer reference snapshot.
const [revision, setRevision] = createSignal(0)
export { revision as referenceCatalogRevision }

export function invalidateReferenceCatalog(): void {
  setRevision((current) => current + 1)
}
