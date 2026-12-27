use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DatabaseArchiveReceipt {
    pub(crate) archive_dir: String,
    pub(crate) moved_files: Vec<String>,
}

fn recovery_root(data_dir: &Path) -> Result<PathBuf, String> {
    let root = data_dir.join("recovery-backups");
    match fs::create_dir(&root) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let actual = root.canonicalize().map_err(|error| error.to_string())?;
            if actual
                != data_dir
                    .canonicalize()
                    .map_err(|error| error.to_string())?
                    .join("recovery-backups")
            {
                return Err("Recovery directory must be inside the data directory".into());
            }
        }
        Err(error) => return Err(format!("Cannot create recovery directory: {error}")),
    }
    crate::paths::ensure_private_dir(&root).map_err(|error| error.to_string())?;
    Ok(root)
}

fn create_archive_dir(root: &Path) -> Result<PathBuf, String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    let name = format!("opencorvus.db.archived.{timestamp}");
    let mut dir = root.join(&name);
    for suffix in 1.. {
        match fs::create_dir(&dir) {
            Ok(()) => break,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                dir = root.join(format!("{name}.{suffix}"));
            }
            Err(error) => return Err(format!("Cannot create database archive: {error}")),
        }
    }
    crate::paths::ensure_private_dir(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

const DATABASE_FILES: [&str; 4] = [
    "opencorvus.db",
    "opencorvus.db-wal",
    "opencorvus.db-shm",
    "opencorvus.db-journal",
];

#[derive(Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ArchiveProgress {
    attempt_id: u64,
    directory: String,
    files: Vec<String>,
    identities: Vec<ArchiveFileIdentity>,
    moved_files: Vec<String>,
}

#[derive(Serialize, serde::Deserialize, PartialEq)]
struct ArchiveFileIdentity {
    volume: u64,
    file: u64,
    length: u64,
    modified: SystemTime,
}

impl ArchiveFileIdentity {
    fn read(file: &fs::File) -> std::io::Result<Self> {
        let metadata = file.metadata()?;
        #[cfg(windows)]
        let (volume, id) = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            };
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
                return Err(std::io::Error::last_os_error());
            }
            (
                info.dwVolumeSerialNumber as u64,
                ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64,
            )
        };
        #[cfg(unix)]
        let (volume, id) = {
            use std::os::unix::fs::MetadataExt;
            (metadata.dev(), metadata.ino())
        };
        Ok(Self {
            volume,
            file: id,
            length: metadata.len(),
            modified: metadata.modified()?,
        })
    }
}

impl ArchiveProgress {
    fn persist(&self, root: &Path) -> std::io::Result<()> {
        let mut temp = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(&mut temp, self)?;
        temp.as_file().sync_all()?;
        temp.persist(root.join("pending.json"))?;
        sync_directory(root)
    }
}

fn sync_directory(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    #[cfg(windows)]
    let _ = dir;
    Ok(())
}

// Migration uses SQLite's physical database lock, not the desktop mutex.
// Pin every member before moving anything. On Windows deny read/write opens
// but allow rename. On Unix lockf covers SQLite's byte-range locks, including
// its high shared-lock region beyond EOF.
fn pin_database_file(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_DELETE);
    }
    let file = options.open(path)?;
    #[cfg(unix)]
    lock_sqlite_ranges(&file)?;
    Ok(file)
}

#[cfg(unix)]
fn lock_sqlite_ranges(file: &fs::File) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    extern "C" {
        fn lockf(fd: i32, cmd: i32, len: i64) -> i32;
    }
    const F_TLOCK: i32 = 2;
    // Both callers pass a freshly opened descriptor at offset zero.
    if unsafe { lockf(file.as_raw_fd(), F_TLOCK, 0) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

fn acquire_maintenance_lock(root: &Path) -> Result<fs::File, String> {
    let path = root.join("opencorvus.db.maintenance.lock");
    regular_member(&path)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("database_ownership_conflict: {e}"))?;
    // Windows locks the entire byte range. On Unix flock serializes archives,
    // but only a POSIX record lock also excludes db-lifecycle's SQLite guard.
    lock.try_lock()
        .map_err(|e| format!("database_ownership_conflict: {e}"))?;
    #[cfg(unix)]
    lock_sqlite_ranges(&lock).map_err(|e| format!("database_ownership_conflict: {e}"))?;
    Ok(lock)
}

pub(super) fn regular_member(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err(format!(
            "Expected a regular database file: {}",
            path.display()
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn archive_database_files(
    data_dir: &Path,
    attempt_id: u64,
) -> Result<DatabaseArchiveReceipt, String> {
    let root = recovery_root(data_dir)?;
    let _maintenance = acquire_maintenance_lock(&root)?;
    let pending = root.join("pending.json");
    let existing = if regular_member(&pending)? {
        let progress: ArchiveProgress =
            serde_json::from_reader(fs::File::open(&pending).map_err(|e| e.to_string())?)
                .map_err(|e| format!("archive_receipt_invalid: {e}"))?;
        let dir = root.join(&progress.directory);
        if !progress
            .directory
            .strip_prefix("opencorvus.db.archived.")
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit() || b == b'.'))
            || dir.canonicalize().map_err(|e| e.to_string())?
                != root
                    .canonicalize()
                    .map_err(|e| e.to_string())?
                    .join(&progress.directory)
        {
            return Err("archive_receipt_invalid: destination".into());
        }
        Some(progress)
    } else {
        None
    };
    let mut files = Vec::new();
    let mut pins = Vec::new();
    let mut moved = Vec::new();
    for name in DATABASE_FILES {
        let path = data_dir.join(name);
        let archived = existing
            .as_ref()
            .map(|p| root.join(&p.directory).join(name));
        let at_target = archived
            .as_ref()
            .map(|path| regular_member(path))
            .transpose()?
            .unwrap_or(false);
        let at_source = regular_member(&path)?;
        if at_source && at_target {
            return Err(format!("archive_conflict: {name} exists on both sides"));
        }
        if at_source || at_target {
            let target = if at_target {
                moved.push(name.to_owned());
                archived.unwrap()
            } else {
                path
            };
            pins.push(
                pin_database_file(&target)
                    .map_err(|e| format!("database_ownership_conflict: {name}: {e}"))?,
            );
            files.push(name.to_owned());
        }
    }
    if files.is_empty() {
        return Err("No database file found to archive".into());
    }
    let identities = pins
        .iter()
        .map(ArchiveFileIdentity::read)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut progress = if let Some(progress) = existing {
        if progress.files != files
            || progress.identities != identities
            || !moved.ends_with(&progress.moved_files)
            || !files.ends_with(&moved)
        {
            return Err("archive_conflict: database inventory changed".into());
        }
        ArchiveProgress {
            moved_files: moved,
            ..progress
        }
    } else {
        let dir = create_archive_dir(&root)?;
        ArchiveProgress {
            attempt_id,
            directory: dir.file_name().unwrap().to_string_lossy().into_owned(),
            files,
            identities,
            moved_files: Vec::new(),
        }
    };
    let dir = root.join(&progress.directory);
    progress.persist(&root).map_err(|e| e.to_string())?;
    // Move the main file last so new SQLite users cannot create a replacement
    // database midway through the transfer. A crash between rename and receipt
    // is resolved from the unique source/destination inventory on next entry.
    for name in progress.files.iter().rev() {
        if progress.moved_files.contains(name) {
            continue;
        }
        let target = dir.join(name);
        if regular_member(&target)? {
            return Err(format!("archive_conflict: {name}"));
        }
        fs::rename(data_dir.join(name), &target)
            .map_err(|e| format!("Cannot archive {name}: {e}"))?;
        sync_directory(&dir)
            .and_then(|_| sync_directory(data_dir))
            .map_err(|e| e.to_string())?;
        progress.moved_files.insert(0, name.clone());
        progress.persist(&root).map_err(|e| e.to_string())?;
    }
    fs::rename(pending, dir.join("receipt.json")).map_err(|e| e.to_string())?;
    sync_directory(&dir)
        .and_then(|_| sync_directory(&root))
        .map_err(|e| e.to_string())?;
    Ok(DatabaseArchiveReceipt {
        archive_dir: dir.to_string_lossy().into_owned(),
        moved_files: progress.moved_files,
    })
}

#[cfg(test)]
mod tests;

#[test]
fn archive_contends_on_the_shared_database_maintenance_file() {
    use std::{
        io::{BufRead, BufReader},
        process::{Command, Stdio},
    };

    let data = tempfile::tempdir().unwrap();
    let root = recovery_root(data.path()).unwrap();
    let db = data.path().join("opencorvus.db");
    fs::write(&db, b"original").unwrap();
    let mut client = Command::new("bun")
        .current_dir(root)
        .args([
            "-e",
            r#"
            import { Database } from "bun:sqlite"
            const guard = new Database("opencorvus.db.maintenance.lock")
            guard.exec("BEGIN EXCLUSIVE")
            console.log("locked")
            await Bun.stdin.text()
            guard.close()
            "#,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut ready = String::new();
    BufReader::new(client.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    let conflict = archive_database_files(data.path(), 1);
    drop(client.stdin.take());
    assert!(client.wait().unwrap().success());
    assert_eq!(ready.trim(), "locked");
    assert!(conflict
        .unwrap_err()
        .starts_with("database_ownership_conflict:"));
    assert_eq!(fs::read(&db).unwrap(), b"original");
    let archived = archive_database_files(data.path(), 2).unwrap();
    assert_eq!(archived.moved_files, ["opencorvus.db"]);
}
