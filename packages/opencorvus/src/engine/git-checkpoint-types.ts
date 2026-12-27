export type EngineGitRepository = Readonly<{
  workTree: string
  gitDir: string
}>

export type EngineGitIdentity = Readonly<{
  name: string
  email: string
}>

export type EngineGitObjectFormat = "sha1" | "sha256"

export type EngineGitFileFingerprint = Readonly<{
  device: number
  inode: number
  mode: number
  size: number
  modifiedMilliseconds: number
  changedMilliseconds: number
}>

export type EngineGitRawBlobSource = Readonly<{
  mark: number
  content:
    | Readonly<{
        kind: "file"
        absolutePath: string
        fingerprint: EngineGitFileFingerprint
      }>
    | Readonly<{
        kind: "bytes"
        bytes: Uint8Array
      }>
}>

export type EngineGitIndexEntry = Readonly<{
  mode: "100644" | "100755" | "120000" | "160000"
  objectID: string
  relativePath: string
}>

export type RepositoryNode = {
  path: string
  directory: string
  depth: number
  authority?: RepositoryAuthority
}

export type RepositoryCheckpoint = {
  path: string
  depth: number
  ref: string
  checkpoint_ref?: string
  mode: "created_commit" | "recorded_head" | "uninitialized"
  commit?: string
  tree?: string
  message?: string
  head_before?: string
  dirty: boolean
  authority?: RepositoryAuthority
  receipt?: RepositoryCheckpointReceipt
}

type RepositoryCheckpointReceipt = {
  snapshot_path_count: number
  index_entry_count: number
  regular_file_count: number
  symlink_count: number
  gitlink_count: number
  missing_path_count: number
  directory_path_count: number
  raw_blob_count: number
  raw_byte_count: number
  blob_import_process_count: 1
  index_import_process_count: 1
  phase_ms: {
    enumeration: number
    inspection: number
    blob_import: number
    index_projection: number
    tree_and_commit: number
    apply: number
  }
}

export type RepositoryAuthority = {
  workspace: string
  git_marker_kind: "directory" | "file"
  git_marker_realpath: string
  git_marker_sha256?: string
  git_dir: string
  common_dir: string
  index_path: string
  object_format: "sha1" | "sha256"
  ref: string
}

export type FrozenRepositoryRecord = Readonly<{
  path: string
  depth: number
  authority: RepositoryAuthority
}>
