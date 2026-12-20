export function directoryScopedPath(path: string, directory: string, label = "directoryScopedPath"): string {
  const cleanDirectory = String(directory || "").trim()
  if (!cleanDirectory) throw new Error(`${label}: directory is required`)
  return directoryOwnedPath(path, { directory: cleanDirectory })
}

export function directoryOwnedPath(path: string, options: { directory?: string } = {}): string {
  const cleanPath = path.replace(/^\/+/, "")
  const cleanDirectory = options.directory?.trim()
  const queryIndex = cleanPath.indexOf("?")
  const pathOnly = queryIndex >= 0 ? cleanPath.slice(0, queryIndex) : cleanPath
  const query = new URLSearchParams(queryIndex >= 0 ? cleanPath.slice(queryIndex + 1) : "")
  if (cleanDirectory) query.set("directory", cleanDirectory)
  else query.delete("directory")
  return query.size ? `${pathOnly}?${query.toString()}` : pathOnly
}

export function taskScopedPath(taskID: string, directory: string, suffix = ""): string {
  const base = `task/${encodeURIComponent(taskID)}${suffix}`
  return directoryScopedPath(base, directory, "taskScopedPath")
}
