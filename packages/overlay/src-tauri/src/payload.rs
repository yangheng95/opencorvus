use crate::{
    contracts::{NativeLocale, StartupProgress},
    paths::{ensure_private_dir, OverlayRuntimePaths},
};
use flate2::read::GzDecoder;
use fs4::{FileExt, TryLockError};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    fs,
    io::{Cursor, Write},
    path::{Path, PathBuf},
};
use tar::Archive;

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

pub(crate) struct ResolvedEmbeddedServer {
    pub(crate) executable: PathBuf,
    pub(crate) lease: EmbeddedPayloadLease,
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
        .open(path)
        .map_err(|err| {
            format!(
                "failed to open embedded payload lock {}: {err}",
                path.to_string_lossy()
            )
        })
}

fn acquire_embedded_payload_lifecycle_lock(parent: &Path) -> Result<EmbeddedPayloadLease, String> {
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

fn collect_stale_embedded_payloads(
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
        let is_unpublished = name.starts_with(".sidecar-") && name.contains("-extract-");
        if is_unpublished {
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
        fs::remove_dir_all(&path).map_err(|err| {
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

#[cfg(unix)]
fn embedded_payload_file_mode_complete(executable: bool, mode: u32) -> bool {
    !executable || mode & 0o111 != 0
}

fn embedded_payload_files_complete(root: &Path) -> Result<bool, String> {
    for file in EMBEDDED_SERVER_FILES {
        let path = root.join(file.path);
        let metadata = match fs::metadata(&path) {
            Ok(metadata) => metadata,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(err) => {
                return Err(format!(
                    "failed to inspect embedded payload file {}: {err}",
                    path.to_string_lossy()
                ))
            }
        };
        if !metadata.is_file() || metadata.len() != file.size {
            return Ok(false);
        }
        #[cfg(unix)]
        if !embedded_payload_file_mode_complete(file.executable, metadata.permissions().mode()) {
            return Ok(false);
        }
    }
    Ok(true)
}

fn embedded_payload_complete(root: &Path) -> Result<bool, String> {
    let marker_path = root.join(EMBEDDED_PAYLOAD_COMPLETE_FILE);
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
    Ok(parent.join(format!(
        ".sidecar-{}-extract-{}-{nanos}",
        EMBEDDED_SERVER_STAMP,
        std::process::id()
    )))
}

fn remove_unpublished_payload(path: &Path, primary_error: String) -> String {
    match fs::remove_dir_all(path) {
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

fn unpack_embedded_payload(
    root: &Path,
    total_bytes: u64,
    locale: NativeLocale,
    report_progress: &mut dyn FnMut(StartupProgress),
) -> Result<(), String> {
    if EMBEDDED_SERVER_ARCHIVE_GZ.is_empty() {
        return Err("embedded opencorvus sidecar archive is empty".to_string());
    }

    fs::create_dir(root).map_err(|err| {
        format!(
            "failed to create unpublished embedded payload directory {}: {err}",
            root.to_string_lossy()
        )
    })?;

    let decoder = GzDecoder::new(Cursor::new(EMBEDDED_SERVER_ARCHIVE_GZ));
    let mut archive = Archive::new(decoder);
    let entries = archive.entries().map_err(|err| err.to_string())?;
    let mut extracted_bytes = ExtractedByteAccumulator::new(total_bytes);
    for entry in entries {
        let mut entry = entry.map_err(|err| err.to_string())?;
        let relative_path = entry.path().map_err(|err| err.to_string())?.into_owned();
        let is_file = entry.header().entry_type().is_file();
        let entry_size = entry.header().size().map_err(|err| err.to_string())?;
        let persisted = entry.unpack_in(root).map_err(|err| {
            format!(
                "failed to extract embedded payload entry {}: {err}",
                relative_path.to_string_lossy()
            )
        })?;
        if !persisted {
            return Err(format!(
                "embedded payload entry escapes extraction root: {}",
                relative_path.to_string_lossy()
            ));
        }
        if is_file {
            let completed_bytes = extracted_bytes.record_persisted_file(entry_size);
            report_progress(StartupProgress::extraction_progress(
                completed_bytes,
                extracted_bytes.total_bytes(),
                locale,
            ));
        }
    }
    if extracted_bytes.completed_bytes() != total_bytes {
        return Err(format!(
            "embedded payload archive contains {} file bytes but manifest declares {total_bytes}",
            extracted_bytes.completed_bytes()
        ));
    }

    #[cfg(unix)]
    for file in EMBEDDED_SERVER_FILES {
        if file.executable {
            let path = root.join(file.path);
            let perms = fs::Permissions::from_mode(0o755);
            fs::set_permissions(path, perms).map_err(|err| err.to_string())?;
        }
    }

    if !embedded_payload_files_complete(root)? {
        return Err(format!(
            "embedded opencorvus sidecar extraction incomplete at {}",
            root.to_string_lossy()
        ));
    }

    let marker_path = root.join(EMBEDDED_PAYLOAD_COMPLETE_FILE);
    let mut marker = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&marker_path)
        .map_err(|err| {
            format!(
                "failed to create embedded payload completion marker {}: {err}",
                marker_path.to_string_lossy()
            )
        })?;
    marker
        .write_all(format!("{EMBEDDED_SERVER_STAMP}\n").as_bytes())
        .map_err(|err| {
            format!(
                "failed to write embedded payload completion marker {}: {err}",
                marker_path.to_string_lossy()
            )
        })?;
    marker.sync_all().map_err(|err| {
        format!(
            "failed to sync embedded payload completion marker {}: {err}",
            marker_path.to_string_lossy()
        )
    })?;

    Ok(())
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
    match fs::symlink_metadata(&root) {
        Ok(_) => {
            if !embedded_payload_complete(&root)? {
                return Err(format!(
                    "immutable embedded payload directory is incomplete at {}",
                    root.to_string_lossy()
                ));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let unpublished = embedded_payload_temp_dir(parent)?;
            let total_bytes = embedded_payload_total_bytes();
            report_progress(StartupProgress::extracting(total_bytes, locale));
            if let Err(error) =
                unpack_embedded_payload(&unpublished, total_bytes, locale, report_progress)
            {
                return Err(remove_unpublished_payload(&unpublished, error));
            }
            if let Err(rename_error) = fs::rename(&unpublished, &root) {
                let concurrent_publish = embedded_payload_complete(&root);
                let error = remove_unpublished_payload(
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
        }
        Err(err) => {
            return Err(format!(
                "failed to inspect immutable embedded payload directory {}: {err}",
                root.to_string_lossy()
            ))
        }
    }

    let lease = acquire_embedded_payload_lease(parent, &payload_dir_name)?;
    collect_stale_embedded_payloads(parent, &payload_dir_name)?;
    Ok(ResolvedEmbeddedServer {
        executable: root.join(EMBEDDED_SERVER_NAME),
        lease,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::tests::unique_sidecar_test_dir;

    #[test]
    fn extracted_byte_accumulator_reports_each_persisted_archive_entry() {
        let mut accumulator = ExtractedByteAccumulator::new(704);

        let completed = [128, 512, 64]
            .into_iter()
            .map(|entry_size| accumulator.record_persisted_file(entry_size))
            .collect::<Vec<_>>();

        assert_eq!(completed, vec![128, 640, 704]);
        assert_eq!(accumulator.completed_bytes(), 704);
        assert_eq!(accumulator.total_bytes(), 704);
    }

    #[test]
    fn embedded_payload_temp_directory_is_an_unpublished_sibling() {
        let parent = unique_sidecar_test_dir("oc-embedded-parent");
        let unpublished = embedded_payload_temp_dir(&parent)
            .expect("unpublished payload directory should resolve");

        assert_eq!(unpublished.parent(), Some(parent.as_path()));
        assert!(unpublished
            .file_name()
            .expect("unpublished directory should have a name")
            .to_string_lossy()
            .starts_with(&format!(".sidecar-{EMBEDDED_SERVER_STAMP}-extract-")));
        assert_ne!(unpublished, parent.join(embedded_server_payload_dir_name()));
    }

    #[test]
    fn embedded_payload_completion_requires_manifest_files() {
        let root = unique_sidecar_test_dir("oc-embedded-completion");
        fs::create_dir_all(&root).expect("test payload directory should be created");
        fs::write(
            root.join(EMBEDDED_PAYLOAD_COMPLETE_FILE),
            format!("{EMBEDDED_SERVER_STAMP}\n"),
        )
        .expect("completion marker should be written");

        let complete = embedded_payload_complete(&root)
            .expect("completion inspection should not fail for readable files");

        assert!(
            !complete,
            "a marker without payload files must be incomplete"
        );
        fs::remove_dir_all(&root).expect("test payload directory should be removed");
    }

    #[test]
    fn embedded_payload_collection_removes_only_unowned_protocol_and_unpublished_payloads() {
        let parent = unique_sidecar_test_dir("oc-embedded-collection");
        fs::create_dir_all(&parent).expect("test payload parent should be created");
        let current_name = "sidecar-current";
        let active_name = "sidecar-active";
        let removable_name = "sidecar-removable";
        let unproven_name = "sidecar-unproven";
        let unpublished_name = ".sidecar-interrupted-extract-100";
        let unrelated_name = "unrelated-directory";
        for name in [
            current_name,
            active_name,
            removable_name,
            unproven_name,
            unpublished_name,
            unrelated_name,
        ] {
            fs::create_dir(parent.join(name)).expect("test directory should be created");
        }

        let _lifecycle_lock = acquire_embedded_payload_lifecycle_lock(&parent)
            .expect("test lifecycle lock should be acquired");
        let _current_lease = acquire_embedded_payload_lease(&parent, current_name)
            .expect("current payload lease should be acquired");
        let active_lease = acquire_embedded_payload_lease(&parent, active_name)
            .expect("active payload lease should be acquired");
        let peer = acquire_embedded_payload_lease(&parent, active_name)
            .expect("second server should hold its own lease");
        let duplicate = peer.file.try_clone().expect("duplicate file handle");
        drop(
            acquire_embedded_payload_lease(&parent, removable_name)
                .expect("removable payload should participate in the lease protocol"),
        );

        let removed = collect_stale_embedded_payloads(&parent, current_name)
            .expect("ownership-proven collection should succeed");

        assert_eq!(
            removed,
            vec![parent.join(unpublished_name), parent.join(removable_name)]
        );
        assert!(parent.join(current_name).is_dir());
        assert!(parent.join(active_name).is_dir());
        assert!(parent.join(unproven_name).is_dir());
        assert!(parent.join(unrelated_name).is_dir());
        let children = |directory: &Path| {
            let mut names = fs::read_dir(directory)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect::<Vec<_>>();
            names.sort();
            names
        };
        let lease_dir = parent.join(EMBEDDED_PAYLOAD_LEASE_DIR);
        assert_eq!(
            children(&lease_dir),
            ["sidecar-active.lock", "sidecar-current.lock"]
        );

        drop(active_lease);
        let probe = open_embedded_payload_lock(&embedded_payload_lease_path(&parent, active_name))
            .expect("open the peer's lease");
        assert!(matches!(
            FileExt::try_lock(&probe),
            Err(TryLockError::WouldBlock)
        ));
        drop(probe);
        drop(peer);
        let removed = collect_stale_embedded_payloads(&parent, current_name)
            .expect("released protocol payload should be collectible");
        assert_eq!(removed, vec![parent.join(active_name)]);
        drop(duplicate);
        assert_eq!(children(&lease_dir), ["sidecar-current.lock"]);
        assert_eq!(
            children(&parent),
            [
                EMBEDDED_PAYLOAD_LEASE_DIR,
                EMBEDDED_PAYLOAD_LIFECYCLE_LOCK_FILE,
                current_name,
                unproven_name,
                unrelated_name,
            ]
        );
        assert!(parent.join(unproven_name).is_dir());
        assert!(parent.join(current_name).is_dir());

        fs::remove_dir_all(&parent).expect("test payload parent should be removed");
    }

    #[cfg(unix)]
    #[test]
    fn embedded_payload_completion_rejects_missing_executable_mode() {
        assert!(embedded_payload_file_mode_complete(true, 0o755));
        assert!(!embedded_payload_file_mode_complete(true, 0o644));
        assert!(embedded_payload_file_mode_complete(false, 0o644));
    }

    #[test]
    fn embedded_payload_contains_server_file() {
        assert!(!EMBEDDED_SERVER_FILES.is_empty());
        assert!(
            EMBEDDED_SERVER_FILES
                .iter()
                .any(|file| file.path == EMBEDDED_SERVER_NAME),
            "embedded sidecar payload must include {}",
            EMBEDDED_SERVER_NAME
        );
    }

    #[test]
    fn embedded_payload_contains_browser_runtime() {
        assert!(!EMBEDDED_SERVER_FILES.is_empty());
        let node = if cfg!(windows) {
            "browser-runtime-node/node.exe"
        } else {
            "browser-runtime-node/node"
        };
        assert!(
            EMBEDDED_SERVER_FILES
                .iter()
                .any(|file| file.path == "browser-runtime-node/worker.mjs"),
            "embedded sidecar payload must include browser-runtime-node/worker.mjs"
        );
        assert!(
            EMBEDDED_SERVER_FILES
                .iter()
                .any(|file| file.path == "browser-runtime-node/package.json"),
            "embedded sidecar payload must include browser-runtime-node/package.json"
        );
        let node_entry = EMBEDDED_SERVER_FILES
            .iter()
            .find(|file| file.path == node)
            .unwrap_or_else(|| panic!("embedded sidecar payload must include {node}"));
        assert!(
            node_entry.size > 0,
            "{node} must not be embedded as an empty file"
        );
        #[cfg(unix)]
        assert!(
            node_entry.executable,
            "{node} must be executable after extraction"
        );
    }

    #[test]
    fn embedded_payload_marks_ripgrep_runtime_executable() {
        let ripgrep = if cfg!(windows) {
            "bin/rg.exe"
        } else {
            "bin/rg"
        };
        let entry = EMBEDDED_SERVER_FILES
            .iter()
            .find(|file| file.path == ripgrep)
            .unwrap_or_else(|| panic!("embedded sidecar payload must include {ripgrep}"));
        assert!(
            entry.size > 0,
            "{ripgrep} must not be embedded as an empty file"
        );
        #[cfg(unix)]
        assert!(
            entry.executable,
            "{ripgrep} must be executable after extraction"
        );
    }

    #[test]
    fn embedded_payload_archive_is_present_and_compressed_when_payload_is_large() {
        assert!(!EMBEDDED_SERVER_FILES.is_empty());
        let total_size: u64 = EMBEDDED_SERVER_FILES.iter().map(|file| file.size).sum();
        assert!(
            !EMBEDDED_SERVER_ARCHIVE_GZ.is_empty(),
            "embedded sidecar payload must be stored in a compressed archive"
        );
        if total_size > 1024 * 1024 {
            assert!(
                (EMBEDDED_SERVER_ARCHIVE_GZ.len() as u64) < total_size,
                "embedded archive should be smaller than raw payload bytes"
            );
        }
    }

    #[test]
    fn embedded_payload_contains_browser_runtime_node_modules() {
        assert!(!EMBEDDED_SERVER_FILES.is_empty());
        for package_json in [
            "node_modules/playwright/package.json",
            "node_modules/playwright-core/package.json",
            "browser-runtime-node/node_modules/playwright/package.json",
            "browser-runtime-node/node_modules/playwright-core/package.json",
        ] {
            assert!(
                EMBEDDED_SERVER_FILES
                    .iter()
                    .any(|file| file.path == package_json),
                "embedded sidecar payload must include {package_json}"
            );
        }
    }

    #[test]
    fn embedded_payload_contains_manifest_listed_plugin_resources_when_present() {
        for path in EMBEDDED_PLUGIN_RESOURCE_FILES {
            assert!(
                EMBEDDED_SERVER_FILES.iter().any(|file| file.path == *path),
                "embedded sidecar payload must include manifest-listed plugin resource {path}"
            );
        }
    }

    #[test]
    fn embedded_payload_marks_manifest_worker_resource_executable_when_present() {
        let Some(worker) = EMBEDDED_PLUGIN_RESOURCE_FILES
            .iter()
            .find(|path| path.contains("worker"))
        else {
            return;
        };
        let entry = EMBEDDED_SERVER_FILES
            .iter()
            .find(|file| file.path == *worker)
            .unwrap_or_else(|| {
                panic!("embedded sidecar payload must include plugin worker resource {worker}")
            });
        assert!(
            entry.executable,
            "embedded plugin worker resource {worker} must be executable after extraction"
        );
    }

    #[test]
    fn embedded_payload_contains_parcel_watcher_runtime() {
        assert!(!EMBEDDED_SERVER_FILES.is_empty());
        let native_package = if cfg!(windows) {
            "node_modules/@parcel/watcher-win32-x64/package.json"
        } else if cfg!(target_os = "macos") && cfg!(target_arch = "x86_64") {
            "node_modules/@parcel/watcher-darwin-x64/package.json"
        } else if cfg!(target_os = "macos") && cfg!(target_arch = "aarch64") {
            "node_modules/@parcel/watcher-darwin-arm64/package.json"
        } else if cfg!(target_os = "linux") && cfg!(target_arch = "x86_64") {
            "node_modules/@parcel/watcher-linux-x64-glibc/package.json"
        } else if cfg!(target_os = "linux") && cfg!(target_arch = "aarch64") {
            "node_modules/@parcel/watcher-linux-arm64-glibc/package.json"
        } else {
            return;
        };

        for path in ["node_modules/@parcel/watcher/wrapper.js", native_package] {
            assert!(
                EMBEDDED_SERVER_FILES.iter().any(|file| file.path == path),
                "embedded sidecar payload must include {path}"
            );
        }
    }

    #[test]
    fn embedded_payload_contains_koffi_runtime() {
        assert!(!EMBEDDED_SERVER_FILES.is_empty());
        let native_package = if cfg!(windows) && cfg!(target_arch = "x86_64") {
            "node_modules/@koromix/koffi-win32-x64/package.json"
        } else if cfg!(windows) && cfg!(target_arch = "aarch64") {
            "node_modules/@koromix/koffi-win32-arm64/package.json"
        } else if cfg!(target_os = "macos") && cfg!(target_arch = "x86_64") {
            "node_modules/@koromix/koffi-darwin-x64/package.json"
        } else if cfg!(target_os = "macos") && cfg!(target_arch = "aarch64") {
            "node_modules/@koromix/koffi-darwin-arm64/package.json"
        } else if cfg!(target_os = "linux") && cfg!(target_arch = "x86_64") {
            "node_modules/@koromix/koffi-linux-x64/package.json"
        } else if cfg!(target_os = "linux") && cfg!(target_arch = "aarch64") {
            "node_modules/@koromix/koffi-linux-arm64/package.json"
        } else {
            return;
        };

        for path in ["node_modules/koffi/package.json", native_package] {
            assert!(
                EMBEDDED_SERVER_FILES.iter().any(|file| file.path == path),
                "embedded sidecar payload must include {path}"
            );
        }
    }
}
