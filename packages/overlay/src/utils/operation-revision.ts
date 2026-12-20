/** A later edit or request invalidates earlier observations, even for identical values. */
export function createRevision() {
  let revision = 0
  return {
    advance: () => ++revision,
    snapshot: <T extends object>(fields: T) => Object.freeze({ ...fields, revision }),
    current: (observed: number) => revision === observed,
  }
}
