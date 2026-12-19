/** A workspace file uses relative, non-empty path segments on every host. */
export function isWorkspaceRelativeFile(value: string) {
  return (
    value.trim().length > 0 &&
    !value.includes("\0") &&
    !/^[a-z]:/i.test(value) &&
    value.split(/[\\/]/).every((segment) => segment !== "" && segment !== "." && segment !== "..")
  )
}
