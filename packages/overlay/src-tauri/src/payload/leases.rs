use crate::paths::ensure_private_dir;
use fs4::{FileExt, TryLockError};
use std::{
    fs,
    path::{Path, PathBuf},
};

const EMBEDDED_PAYLOAD_LIFECYCLE_LOCK_FILE: &str = ".opencorvus-sidecar-lifecycle.lock";
const EMBEDDED_PAYLOAD_LEASE_DIR: &str = ".opencorvus-sidecar-leases";
const EMBEDDED_PAYLOAD_LEASE_SUFFIX: &str = ".lock";

pub(crate) struct EmbeddedPayloadLease {
    file: fs::File,
}

impl Drop for EmbeddedPayloadLease {
    fn drop(&mut self) {
        // Closing a handle alone can leave a lock held by a transient duplicate
        // during process creation. Independent leases use separately opened handles.
        if let Err(error) = FileExt::unlock(&self.file) {
            eprintln!("overlay: [payload_unlock_failed] {error}");
        }
    }
}

// Only direct children created under the lifecycle lock have this name.
pub(super) fn staging_name(stamp: &str, pid: u32, nanos: u128) -> String {
    format!(".sidecar-{stamp}-extract-{pid}-{nanos}")
}

fn is_staging_name(name: &str) -> bool {
    let Some((stamp, suffix)) = name
        .strip_prefix(".sidecar-")
        .and_then(|s| s.split_once("-extract-"))
    else {
        return false;
    };
    let Some((pid, nanos)) = suffix.split_once('-') else {
        return false;
    };
    let (Ok(pid), Ok(nanos)) = (pid.parse::<u32>(), nanos.parse::<u128>()) else {
        return false;
    };
    stamp.len() == 64
        && stamp
            .bytes()
            .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
        && pid > 0
        && name == staging_name(stamp, pid, nanos)
}

pub(super) fn remove_staging_dir(parent: &Path, path: &Path) -> std::io::Result<()> {
    if path.parent() != Some(parent)
        || !path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(is_staging_name)
        || !fs::symlink_metadata(path)?.file_type().is_dir()
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid payload staging directory",
        ));
    }
    fs::remove_dir_all(path)
}

fn embedded_payload_lease_path(parent: &Path, payload_dir_name: &str) -> PathBuf {
    parent
        .join(EMBEDDED_PAYLOAD_LEASE_DIR)
        .join(format!("{payload_dir_name}{EMBEDDED_PAYLOAD_LEASE_SUFFIX}"))
}

fn open_embedded_payload_lock(path: &Path) -> Result<fs::File, String> {
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|err| {
            format!(
                "failed to open embedded payload lock {}: {err}",
                path.to_string_lossy()
            )
        })
}

pub(super) fn acquire_embedded_payload_lifecycle_lock(
    parent: &Path,
) -> Result<EmbeddedPayloadLease, String> {
    let path = parent.join(EMBEDDED_PAYLOAD_LIFECYCLE_LOCK_FILE);
    let file = open_embedded_payload_lock(&path)?;
    FileExt::lock(&file).map_err(|err| {
        format!(
            "failed to acquire embedded payload lifecycle lock {}: {err}",
            path.to_string_lossy()
        )
    })?;
    Ok(EmbeddedPayloadLease { file })
}

pub(crate) fn acquire_embedded_payload_lease(
    parent: &Path,
    payload_dir_name: &str,
) -> Result<EmbeddedPayloadLease, String> {
    let lease_dir = parent.join(EMBEDDED_PAYLOAD_LEASE_DIR);
    ensure_private_dir(&lease_dir).map_err(|err| {
        format!(
            "failed to create embedded payload lease directory {}: {err}",
            lease_dir.to_string_lossy()
        )
    })?;
    let path = embedded_payload_lease_path(parent, payload_dir_name);
    let file = open_embedded_payload_lock(&path)?;
    FileExt::lock_shared(&file).map_err(|err| {
        format!(
            "failed to acquire embedded payload lease {}: {err}",
            path.to_string_lossy()
        )
    })?;
    Ok(EmbeddedPayloadLease { file })
}

pub(super) fn collect_stale_embedded_payloads(
    parent: &Path,
    current_payload_dir_name: &str,
) -> Result<Vec<PathBuf>, String> {
    let mut entries = fs::read_dir(parent)
        .map_err(|err| {
            format!(
                "failed to enumerate embedded payload parent {}: {err}",
                parent.to_string_lossy()
            )
        })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| {
            format!(
                "failed to inspect entry in embedded payload parent {}: {err}",
                parent.to_string_lossy()
            )
        })?;
    entries.sort_by_key(|entry| entry.file_name());

    let mut removable_payloads = Vec::new();
    let mut unpublished_payloads = Vec::new();
    for entry in entries {
        let file_type = entry.file_type().map_err(|err| {
            format!(
                "failed to inspect embedded payload entry {}: {err}",
                entry.path().to_string_lossy()
            )
        })?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if is_staging_name(&name) {
            if !file_type.is_dir() {
                return Err(format!(
                    "unpublished embedded payload path is not a directory: {}",
                    entry.path().to_string_lossy()
                ));
            }
            unpublished_payloads.push(entry.path());
            continue;
        }
        if name == current_payload_dir_name || !name.starts_with("sidecar-") {
            continue;
        }
        if !file_type.is_dir() {
            return Err(format!(
                "old embedded payload path is not a directory: {}",
                entry.path().to_string_lossy()
            ));
        }

        let lease_path = embedded_payload_lease_path(parent, &name);
        let lease_metadata = match fs::symlink_metadata(&lease_path) {
            Ok(metadata) => metadata,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => {
                return Err(format!(
                    "failed to inspect embedded payload lease {}: {err}",
                    lease_path.to_string_lossy()
                ));
            }
        };
        if !lease_metadata.is_file() {
            return Err(format!(
                "embedded payload lease is not a file: {}",
                lease_path.to_string_lossy()
            ));
        }

        let lease_file = open_embedded_payload_lock(&lease_path)?;
        match FileExt::try_lock(&lease_file) {
            Ok(()) => removable_payloads.push((
                entry.path(),
                lease_path,
                EmbeddedPayloadLease { file: lease_file },
            )),
            Err(TryLockError::WouldBlock) => continue,
            Err(TryLockError::Error(err)) => {
                return Err(format!(
                    "failed to inspect embedded payload ownership {}: {err}",
                    lease_path.to_string_lossy()
                ));
            }
        }
    }

    let mut removed = Vec::new();
    for path in unpublished_payloads {
        remove_staging_dir(parent, &path).map_err(|err| {
            format!(
                "failed to remove unpublished embedded payload {}: {err}",
                path.to_string_lossy()
            )
        })?;
        removed.push(path);
    }
    for (payload_path, lease_path, _lease_file) in removable_payloads {
        fs::remove_dir_all(&payload_path).map_err(|err| {
            format!(
                "failed to remove unowned embedded payload {}: {err}",
                payload_path.to_string_lossy()
            )
        })?;
        fs::remove_file(&lease_path).map_err(|err| {
            format!(
                "failed to remove embedded payload lease {}: {err}",
                lease_path.to_string_lossy()
            )
        })?;
        removed.push(payload_path);
    }
    Ok(removed)
}

#[test]
fn published_directory_is_collectible_after_the_publisher_exits() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path();
    let name = "sidecar-published";
    let published = parent.join(name);
    {
        let _lock = acquire_embedded_payload_lifecycle_lock(parent).unwrap();
        let lease = acquire_embedded_payload_lease(parent, name).unwrap();
        let staging = parent.join(staging_name(&"a".repeat(64), 20, 1));
        fs::create_dir(&staging).unwrap();
        fs::rename(staging, &published).unwrap();
        collect_stale_embedded_payloads(parent, "next").unwrap();
        assert!(published.is_dir());
        drop(lease);
    }
    let _lock = acquire_embedded_payload_lifecycle_lock(parent).unwrap();
    assert_eq!(
        collect_stale_embedded_payloads(parent, "next").unwrap(),
        vec![published]
    );
}

#[cfg(test)]
mod tests;
