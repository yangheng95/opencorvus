import { ProjectRuntimePaths } from "@/project/runtime-paths"
import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import type { Stats } from "node:fs"
import type {
  EngineGitRepository, EngineGitIdentity, EngineGitFileFingerprint, EngineGitRawBlobSource, EngineGitIndexEntry,
  RepositoryNode, RepositoryCheckpoint,
} from "./git-checkpoint-types"

const AUTHOR = {
  name: "OpenCorvus",
  email: "opencorvus@local",
}

function clean(input: string) {
  return input.replace(/\s+/g, " ").trim()
}

export function clip(input: string, limit = 72) {
  const value = clean(input)
  if (value.length <= limit) return value
  return `${value.slice(0, limit - 1).trimEnd()}…`
}

function body(task: { request: string }) {
  return `Task request: ${clean(task.request)}`
}

export function message(task: { title: string | null; request: string }, mode: "baseline" | "result") {
  const base = clip(task.title || task.request, mode === "baseline" ? 54 : 72)
  return {
    subject: mode === "baseline" ? clip(`Checkpoint before ${base}`) : base,
    body: body(task),
  }
}

export type PreparedRepositoryCheckpoint = {
  checkpoint: RepositoryCheckpoint
  temporaryRoot: string
  projectedGitlinks: Array<{ path: string; commit: string }>
}

function fingerprint(stat: Stats): EngineGitFileFingerprint {
  return {
    device: stat.dev,
    inode: stat.ino,
    mode: stat.mode,
    size: stat.size,
    modifiedMilliseconds: stat.mtimeMs,
    changedMilliseconds: stat.ctimeMs,
  }
}

function sameFingerprint(left: EngineGitFileFingerprint, right: EngineGitFileFingerprint) {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.modifiedMilliseconds === right.modifiedMilliseconds &&
    left.changedMilliseconds === right.changedMilliseconds
  )
}

export function repositoryCommitMessage(subjectLine: string, bodyText: string, repositoryPath: string) {
  if (repositoryPath === ".") return { subject: subjectLine, body: bodyText }
  return {
    subject: clip(`${subjectLine} [${repositoryPath}]`),
    body: `${bodyText}\n\nRepository: ${repositoryPath}`,
  }
}

function filesOwnedByRepository(files: string[], repository: RepositoryNode, repositories: RepositoryNode[]) {
  if (files.length === 0) return []
  return files.flatMap((file) => {
    const owner = repositories
      .filter(
        (candidate) => candidate.path !== "." && (file === candidate.path || file.startsWith(`${candidate.path}/`)),
      )
      .toSorted((a, b) => b.path.length - a.path.length)[0]
    if ((owner?.path ?? ".") !== repository.path || file === repository.path) return []
    return [repository.path === "." ? file : file.slice(repository.path.length + 1)]
  })
}

export function checkpointPreparation<Result extends { exitCode: number; stdout: Buffer; text(): string }>({
  EngineGitProcess, repositoryHead, repositoryTarget, repositorySubject, gitOutputError, zeroSeparated,
}: {
  repositoryHead(node: RepositoryNode): Promise<string | undefined>
  repositoryTarget(node: RepositoryNode): EngineGitRepository
  repositorySubject(node: RepositoryNode, ref: string | undefined): Promise<string | undefined>
  gitOutputError(result: Result, message: string): string
  zeroSeparated(input: Buffer, label: string): string[]
  EngineGitProcess: {
    symbolicHead(repo: EngineGitRepository): Promise<Result>
    unmerged(repo: EngineGitRepository): Promise<Result>
    snapshotPaths(repo: EngineGitRepository): Promise<string[]>
    stageEntries(repo: EngineGitRepository): Promise<Result>
    initializeEmptyIndex(repo: EngineGitRepository, index: string): Promise<Result>
    importRawBlobs(repo: EngineGitRepository, sources: EngineGitRawBlobSource[], marks: string, format: "sha1" | "sha256"):
      Promise<{ result: Result; objectIDs: Map<number, string> }>
    replaceIndexEntries(repo: EngineGitRepository, index: string, entries: EngineGitIndexEntry[]): Promise<Result>
    writeTree(repo: EngineGitRepository, index: string): Promise<Result>
    resolveTree(repo: EngineGitRepository, commit: string): Promise<Result>
    commitTree(repo: EngineGitRepository, input: {
      tree: string; parent?: string; subject: string; body: string; identity: EngineGitIdentity
    }): Promise<Result>
  }
}) {
  async function repositoryStatus(repository: RepositoryNode) {
    const [headBefore, ref, conflicts] = await Promise.all([
      repositoryHead(repository),
      EngineGitProcess.symbolicHead(repositoryTarget(repository)),
      EngineGitProcess.unmerged(repositoryTarget(repository)),
    ])
    if (ref.exitCode !== 0 && ref.exitCode !== 1) {
      throw new Error(
        `Git HEAD inspection failed for repository ${repository.path}: ${gitOutputError(ref, "git symbolic-ref failed")}`,
      )
    }
    if (conflicts.exitCode !== 0) {
      throw new Error(
        `Git conflict inspection failed for repository ${repository.path}: ${gitOutputError(conflicts, "git ls-files failed")}`,
      )
    }
    const conflictPaths = new Set(
      zeroSeparated(conflicts.stdout, `conflicts in ${repository.path}`).flatMap((entry) => {
        const match = /^\d{6} [0-9a-f]+ [123]\t([\s\S]+)$/i.exec(entry)
        return match?.[1] ? [match[1]] : []
      }),
    )
    return {
      headBefore,
      ref: ref.exitCode === 0 ? ref.text().trim() : "HEAD",
      dirty: false,
      conflicts: [...conflictPaths].toSorted(),
    }
  }

  async function prepareRepository(input: {
    repository: RepositoryNode
    repositories: RepositoryNode[]
    checkpointRef: string
    status: Awaited<ReturnType<typeof repositoryStatus>>
    subject: string
    body: string
    allowEmpty: boolean
    declaredFiles: string[]
    preparedCommits: ReadonlyMap<string, string>
  }): Promise<PreparedRepositoryCheckpoint | { error: string }> {
    const temporary = await Global.createTemporaryDirectory("engine-git-index-")
    const temporaryIndex = path.join(temporary, "index")
    const marksFile = path.join(temporary, "blob-marks")
    const target = repositoryTarget(input.repository)
    let retained = false
    try {
      const phase = {
        enumeration: 0,
        inspection: 0,
        blob_import: 0,
        index_projection: 0,
        tree_and_commit: 0,
        apply: 0,
      }
      const enumerationStarted = performance.now()
      const unmerged = await EngineGitProcess.unmerged(target)
      if (unmerged.exitCode !== 0) {
        return { error: gitOutputError(unmerged, `Git unmerged-index inspection failed for ${input.repository.path}`) }
      }
      if (unmerged.stdout.length > 0) {
        return { error: `Repository ${input.repository.path} has unresolved index stages.` }
      }
      const listed = await EngineGitProcess.snapshotPaths(target)
      const existing = await EngineGitProcess.stageEntries(target)
      if (existing.exitCode !== 0) {
        return { error: gitOutputError(existing, `Git index mode inspection failed for ${input.repository.path}`) }
      }
      const existingEntries = new Map(
        zeroSeparated(existing.stdout, `index modes in ${input.repository.path}`).flatMap((entry) => {
          const match = /^(\d{6}) ([0-9a-f]+) 0\t([\s\S]+)$/i.exec(entry)
          return match?.[1] && match[2] && match[3] ? [[match[3], { mode: match[1], objectID: match[2] }] as const] : []
        }),
      )
      const initialized = await EngineGitProcess.initializeEmptyIndex(target, temporaryIndex)
      if (initialized.exitCode !== 0) {
        return {
          error: gitOutputError(initialized, `Git temporary index initialization failed for ${input.repository.path}`),
        }
      }
      const declared = new Set(filesOwnedByRepository(input.declaredFiles, input.repository, input.repositories))
      const paths = new Set(listed)
      for (const value of declared) paths.add(value)
      phase.enumeration = performance.now() - enumerationStarted

      const inspectionStarted = performance.now()
      const entries: Array<EngineGitIndexEntry | (Omit<EngineGitIndexEntry, "objectID"> & { mark: number })> = []
      const sources: EngineGitRawBlobSource[] = []
      let regularFileCount = 0
      let symlinkCount = 0
      let gitlinkCount = 0
      let missingPathCount = 0
      let directoryPathCount = 0
      let rawByteCount = 0
      let snapshotPathCount = 0
      const projectedGitlinks: Array<{ path: string; commit: string }> = []
      for (const relativePath of [...paths].toSorted()) {
        if (!ProjectRuntimePaths.isSourceEnumerationAllowed(relativePath)) continue
        snapshotPathCount += 1
        const child = input.repositories.find(
          (candidate) =>
            candidate.path !== "." &&
            (input.repository.path === "."
              ? candidate.path === relativePath
              : candidate.path === `${input.repository.path}/${relativePath}`),
        )
        if (child) {
          const childCommit = input.preparedCommits.get(child.path)
          if (!childCommit) return { error: `Initialized gitlink ${child.path} has no prepared commit to record.` }
          gitlinkCount += 1
          projectedGitlinks.push({ path: child.path, commit: childCommit })
          entries.push({ mode: "160000", objectID: childCommit, relativePath })
          continue
        }

        const absolute = path.join(input.repository.directory, relativePath)
        let stat: Awaited<ReturnType<typeof fs.lstat>>
        try {
          stat = await fs.lstat(absolute)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            missingPathCount += 1
            continue
          }
          throw error
        }
        if (stat.isDirectory()) {
          directoryPathCount += 1
          const existing = existingEntries.get(relativePath)
          if (existing?.mode === "160000") {
            gitlinkCount += 1
            projectedGitlinks.push({
              path: input.repository.path === "." ? relativePath : `${input.repository.path}/${relativePath}`,
              commit: existing.objectID,
            })
            entries.push({ mode: "160000", objectID: existing.objectID, relativePath })
          }
          continue
        }

        const mark = sources.length + 1
        if (stat.isSymbolicLink()) {
          const before = fingerprint(stat)
          const bytes = await fs.readlink(absolute, { encoding: "buffer" })
          const after = fingerprint(await fs.lstat(absolute))
          if (!sameFingerprint(before, after)) {
            return { error: `Symbolic link changed during checkpoint inspection: ${relativePath}` }
          }
          symlinkCount += 1
          rawByteCount += bytes.byteLength
          sources.push({ mark, content: { kind: "bytes", bytes } })
          entries.push({ mode: "120000", mark, relativePath })
          continue
        }
        if (!stat.isFile()) {
          return { error: `Repository ${input.repository.path} snapshot path ${relativePath} has unsupported file type.` }
        }
        const sourceFingerprint = fingerprint(stat)
        const mode =
          existingEntries.get(relativePath)?.mode === "100755" ||
          (process.platform !== "win32" && (stat.mode & 0o111) !== 0)
            ? "100755"
            : "100644"
        regularFileCount += 1
        rawByteCount += stat.size
        sources.push({ mark, content: { kind: "file", absolutePath: absolute, fingerprint: sourceFingerprint } })
        entries.push({ mode, mark, relativePath })
      }
      phase.inspection = performance.now() - inspectionStarted

      const blobImportStarted = performance.now()
      const imported = await EngineGitProcess.importRawBlobs(
        target,
        sources,
        marksFile,
        input.repository.authority!.object_format,
      )
      if (imported.result.exitCode !== 0) {
        return { error: gitOutputError(imported.result, `Git raw blob import failed for ${input.repository.path}`) }
      }
      phase.blob_import = performance.now() - blobImportStarted

      const projectedEntries = entries.map(
        (entry): EngineGitIndexEntry =>
          "mark" in entry
            ? {
                mode: entry.mode,
                objectID: imported.objectIDs.get(entry.mark)!,
                relativePath: entry.relativePath,
              }
            : entry,
      )
      const indexProjectionStarted = performance.now()
      const indexed = await EngineGitProcess.replaceIndexEntries(target, temporaryIndex, projectedEntries)
      if (indexed.exitCode !== 0) {
        return { error: gitOutputError(indexed, `Git temporary index projection failed for ${input.repository.path}`) }
      }
      phase.index_projection = performance.now() - indexProjectionStarted

      const treeAndCommitStarted = performance.now()
      const written = await EngineGitProcess.writeTree(target, temporaryIndex)
      if (written.exitCode !== 0) {
        return { error: gitOutputError(written, `Git tree assembly failed for ${input.repository.path}`) }
      }
      const treeID = written.text().trim()
      let priorTree: string | undefined
      if (input.status.headBefore) {
        const resolved = await EngineGitProcess.resolveTree(target, input.status.headBefore)
        if (resolved.exitCode !== 0) {
          return { error: gitOutputError(resolved, `Git parent tree resolution failed for ${input.repository.path}`) }
        }
        priorTree = resolved.text().trim()
      }
      if (treeID === priorTree && !input.allowEmpty) {
        phase.tree_and_commit = performance.now() - treeAndCommitStarted
        const checkpoint: RepositoryCheckpoint = {
          path: input.repository.path,
          depth: input.repository.depth,
          ref: input.status.ref,
          checkpoint_ref: input.checkpointRef,
          mode: "recorded_head",
          commit: input.status.headBefore,
          tree: treeID,
          message: await repositorySubject(input.repository, input.status.headBefore),
          head_before: input.status.headBefore,
          dirty: false,
          authority: input.repository.authority,
          receipt: {
            snapshot_path_count: snapshotPathCount,
            index_entry_count: projectedEntries.length,
            regular_file_count: regularFileCount,
            symlink_count: symlinkCount,
            gitlink_count: gitlinkCount,
            missing_path_count: missingPathCount,
            directory_path_count: directoryPathCount,
            raw_blob_count: sources.length,
            raw_byte_count: rawByteCount,
            blob_import_process_count: 1,
            index_import_process_count: 1,
            phase_ms: phase,
          },
        }
        retained = true
        return {
          checkpoint,
          temporaryRoot: temporary,
          projectedGitlinks,
        }
      }
      const msg = repositoryCommitMessage(input.subject, input.body, input.repository.path)
      const committed = await EngineGitProcess.commitTree(target, {
        tree: treeID,
        parent: input.status.headBefore,
        subject: msg.subject,
        body: msg.body,
        identity: AUTHOR,
      })
      if (committed.exitCode !== 0) {
        return { error: gitOutputError(committed, `Git commit object creation failed for ${input.repository.path}`) }
      }
      const commitID = committed.text().trim()
      phase.tree_and_commit = performance.now() - treeAndCommitStarted
      const checkpoint: RepositoryCheckpoint = {
        path: input.repository.path,
        depth: input.repository.depth,
        ref: input.status.ref,
        checkpoint_ref: input.checkpointRef,
        mode: "created_commit",
        commit: commitID,
        tree: treeID,
        message: msg.subject,
        head_before: input.status.headBefore,
        dirty: treeID !== priorTree,
        authority: input.repository.authority,
        receipt: {
          snapshot_path_count: snapshotPathCount,
          index_entry_count: projectedEntries.length,
          regular_file_count: regularFileCount,
          symlink_count: symlinkCount,
          gitlink_count: gitlinkCount,
          missing_path_count: missingPathCount,
          directory_path_count: directoryPathCount,
          raw_blob_count: sources.length,
          raw_byte_count: rawByteCount,
          blob_import_process_count: 1,
          index_import_process_count: 1,
          phase_ms: phase,
        },
      }
      retained = true
      return {
        checkpoint,
        temporaryRoot: temporary,
        projectedGitlinks,
      }
    } finally {
      if (!retained) await fs.rm(temporary, { recursive: true, force: true })
    }
  }

  return { repositoryStatus, prepareRepository }
}
