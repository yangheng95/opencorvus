use crate::{
    contracts::{NativeLocale, StartupProgress},
    paths::{ensure_private_dir, OverlayRuntimePaths},
};
mod unpack;
use unpack::unpack_embedded_payload;
mod leases;
pub(crate) use leases::{acquire_embedded_payload_lease, EmbeddedPayloadLease};
use leases::{acquire_embedded_payload_lifecycle_lock, collect_stale_embedded_payloads};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    fs,
    path::{Path, PathBuf},
};

include!(concat!(env!("OUT_DIR"), "/embedded_sidecar.rs"));
struct ExtractedByteAccumulator {
    completed_bytes: u64,
    total_bytes: u64,
}

impl ExtractedByteAccumulator {
    fn new(total_bytes: u64) -> Self {
        Self {
            completed_bytes: 0,
            total_bytes,
        }
    }

    fn record_persisted_file(&mut self, entry_size: u64) -> u64 {
        self.completed_bytes += entry_size;
        self.completed_bytes
    }

    fn completed_bytes(&self) -> u64 {
        self.completed_bytes
    }

    fn total_bytes(&self) -> u64 {
        self.total_bytes
    }
}

fn embedded_server_payload_dir_name() -> String {
    format!("sidecar-{}", EMBEDDED_SERVER_STAMP)
}

const EMBEDDED_PAYLOAD_COMPLETE_FILE: &str = ".opencorvus-embedded-complete";
pub(crate) struct ResolvedEmbeddedServer {
    pub(crate) executable: PathBuf,
    pub(crate) lease: EmbeddedPayloadLease,
}

#[cfg(any(unix, test))]
#[derive(Debug, PartialEq, Eq)]
enum PayloadMode {
    Complete,
    MissingExecute,
}

#[cfg(any(unix, test))]
fn embedded_payload_file_mode(executable: bool, mode: u32) -> PayloadMode {
    if executable && mode & 0o100 == 0 {
        PayloadMode::MissingExecute
    } else {
        PayloadMode::Complete
    }
}

fn payload_metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            #[cfg(windows)]
            let redirected = {
                use std::os::windows::fs::MetadataExt;
                metadata.file_attributes()
                    & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
                    != 0
            };
            #[cfg(not(windows))]
            let redirected = metadata.file_type().is_symlink();
            if redirected {
                return Err(format!(
                    "redirected embedded payload path: {}",
                    path.display()
                ));
            }
            Ok(Some(metadata))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!(
            "failed to inspect embedded payload path {}: {err}",
            path.display()
        )),
    }
}

fn embedded_payload_files_complete(root: &Path) -> Result<bool, String> {
    let mut checked_dirs = std::collections::HashSet::new();
    for file in EMBEDDED_SERVER_FILES {
        // symlink_metadata only checks the final component of a path.
        let mut path = root.to_owned();
        let mut components = Path::new(file.path).components().peekable();
        while let Some(component) = components.next() {
            let std::path::Component::Normal(name) = component else {
                return Err(format!("invalid embedded payload member: {}", file.path));
            };
            path.push(name);
            if components.peek().is_some() && !checked_dirs.contains(&path) {
                if !payload_metadata(&path)?.is_some_and(|meta| meta.is_dir()) {
                    return Ok(false);
                }
                checked_dirs.insert(path.clone());
            }
        }
        let Some(metadata) = payload_metadata(&path)? else {
            return Ok(false);
        };
        if !metadata.is_file() || metadata.len() != file.size {
            return Ok(false);
        }
        #[cfg(unix)]
        if embedded_payload_file_mode(file.executable, metadata.permissions().mode())
            == PayloadMode::MissingExecute
        {
            return Ok(false);
        }
    }
    Ok(true)
}

fn embedded_payload_complete(root: &Path) -> Result<bool, String> {
    if !payload_metadata(root)?.is_some_and(|metadata| metadata.is_dir()) {
        return Ok(false);
    }
    let marker_path = root.join(EMBEDDED_PAYLOAD_COMPLETE_FILE);
    if !payload_metadata(&marker_path)?.is_some_and(|metadata| metadata.is_file()) {
        return Ok(false);
    }
    let marker = match fs::read_to_string(&marker_path) {
        Ok(marker) => marker,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => {
            return Err(format!(
                "failed to read embedded payload completion marker {}: {err}",
                marker_path.to_string_lossy()
            ))
        }
    };
    if marker.trim() != EMBEDDED_SERVER_STAMP {
        return Ok(false);
    }
    embedded_payload_files_complete(root)
}

fn embedded_payload_temp_dir(parent: &Path) -> Result<PathBuf, String> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|err| format!("system clock is before Unix epoch: {err}"))?
        .as_nanos();
    Ok(parent.join(leases::staging_name(
        EMBEDDED_SERVER_STAMP,
        std::process::id(),
        nanos,
    )))
}

fn remove_unpublished_payload(parent: &Path, path: &Path, primary_error: String) -> String {
    match leases::remove_staging_dir(parent, path) {
        Ok(()) => primary_error,
        Err(cleanup_error) if cleanup_error.kind() == std::io::ErrorKind::NotFound => primary_error,
        Err(cleanup_error) => format!(
            "{primary_error}; failed to remove unpublished payload {}: {cleanup_error}",
            path.to_string_lossy()
        ),
    }
}

pub(crate) fn embedded_payload_total_bytes() -> u64 {
    EMBEDDED_SERVER_FILES.iter().map(|file| file.size).sum()
}

pub(crate) fn ensure_embedded_server_path(
    paths: &OverlayRuntimePaths,
    locale: NativeLocale,
    report_progress: &mut dyn FnMut(StartupProgress),
) -> Result<ResolvedEmbeddedServer, String> {
    if EMBEDDED_SERVER_FILES.is_empty() {
        return Err("embedded opencorvus sidecar payload is empty".to_string());
    }

    let parent = &paths.embedded_dir;
    ensure_private_dir(parent).map_err(|err| {
        format!(
            "failed to create embedded payload parent {}: {err}",
            parent.to_string_lossy()
        )
    })?;
    let _lifecycle_lock = acquire_embedded_payload_lifecycle_lock(parent)?;
    let payload_dir_name = embedded_server_payload_dir_name();
    let root = parent.join(&payload_dir_name);
    let lease = match payload_metadata(&root)? {
        Some(_) => {
            if !embedded_payload_complete(&root)? {
                return Err(format!(
                    "immutable embedded payload directory is incomplete at {}",
                    root.to_string_lossy()
                ));
            }
            acquire_embedded_payload_lease(parent, &payload_dir_name)?
        }
        None => {
            // Publish ownership evidence before the atomic directory rename.
            // The lifecycle lock excludes collection until this lease is live.
            let lease = acquire_embedded_payload_lease(parent, &payload_dir_name)?;
            let unpublished = embedded_payload_temp_dir(parent)?;
            // Only a successful exclusive creation grants cleanup ownership.
            fs::create_dir(&unpublished).map_err(|err| {
                format!(
                    "failed to create unpublished embedded payload directory {}: {err}",
                    unpublished.display()
                )
            })?;
            let total_bytes = embedded_payload_total_bytes();
            report_progress(StartupProgress::extracting(total_bytes, locale));
            if let Err(error) =
                unpack_embedded_payload(&unpublished, total_bytes, locale, report_progress)
            {
                return Err(remove_unpublished_payload(parent, &unpublished, error));
            }
            if let Err(rename_error) = fs::rename(&unpublished, &root) {
                let concurrent_publish = embedded_payload_complete(&root);
                let error = remove_unpublished_payload(
                    parent,
                    &unpublished,
                    format!(
                        "failed to publish embedded payload {} to {}: {rename_error}",
                        unpublished.to_string_lossy(),
                        root.to_string_lossy()
                    ),
                );
                match concurrent_publish {
                    Ok(true) => {}
                    Ok(false) => return Err(error),
                    Err(validation_error) => {
                        return Err(format!(
                            "{error}; failed to validate concurrent payload publication: {validation_error}"
                        ))
                    }
                }
            }
            if !embedded_payload_complete(&root)? {
                return Err(format!(
                    "published embedded payload is incomplete at {}",
                    root.to_string_lossy()
                ));
            }
            lease
        }
    };
    collect_stale_embedded_payloads(parent, &payload_dir_name)?;
    Ok(ResolvedEmbeddedServer {
        executable: root.join(EMBEDDED_SERVER_NAME),
        lease,
    })
}

#[cfg(test)]
mod tests;
