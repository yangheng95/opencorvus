use crate::{
    contracts::{NativeLocale, StartupProgress},
    paths::{ensure_private_dir, OverlayRuntimePaths},
};
use flate2::read::GzDecoder;
mod leases;
pub(crate) use leases::{acquire_embedded_payload_lease, EmbeddedPayloadLease};
use leases::{acquire_embedded_payload_lifecycle_lock, collect_stale_embedded_payloads};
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
    if executable && mode & 0o111 == 0 {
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

fn unpack_embedded_payload(
    root: &Path,
    total_bytes: u64,
    locale: NativeLocale,
    report_progress: &mut dyn FnMut(StartupProgress),
) -> Result<(), String> {
    if EMBEDDED_SERVER_ARCHIVE_GZ.is_empty() {
        return Err("embedded opencorvus sidecar archive is empty".to_string());
    }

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
    }

    #[test]
    fn embedded_payload_completion_requires_manifest_files() {
        let root = tempfile::tempdir().unwrap();
        fs::write(
            root.path().join(EMBEDDED_PAYLOAD_COMPLETE_FILE),
            EMBEDDED_SERVER_STAMP,
        )
        .unwrap();
        assert_eq!(embedded_payload_complete(root.path()), Ok(false));
    }

    #[cfg(windows)]
    #[test]
    fn payload_reuse_reports_directory_junctions() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join("root");
        let alias = parent.path().join("alias");
        fs::create_dir(&root).unwrap();
        let status = std::process::Command::new("bun")
            .args([
                "-e",
                "require('node:fs').symlinkSync(process.argv[1],process.argv[2],'junction')",
            ])
            .arg(&root)
            .arg(&alias)
            .status()
            .unwrap();
        assert!(status.success());
        assert_eq!(
            embedded_payload_complete(&alias),
            Err(format!(
                "redirected embedded payload path: {}",
                alias.display()
            ))
        );
    }

    #[test]
    fn embedded_payload_mode_classifies_executable_requirements() {
        for (executable, mode, expected) in [
            (true, 0o755, PayloadMode::Complete),
            (true, 0o644, PayloadMode::MissingExecute),
            (false, 0o644, PayloadMode::Complete),
        ] {
            assert_eq!(embedded_payload_file_mode(executable, mode), expected);
        }
    }

    #[cfg(unix)]
    #[test]
    fn payload_reuse_reports_redirected_roots_markers_and_members() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let alias = dir.path().join("alias");
        fs::create_dir(&root).unwrap();
        symlink(&root, &alias).unwrap();
        let rejected = |path: &Path| {
            Err(format!(
                "redirected embedded payload path: {}",
                path.display()
            ))
        };
        assert_eq!(embedded_payload_complete(&alias), rejected(&alias));
        let marker = root.join(EMBEDDED_PAYLOAD_COMPLETE_FILE);
        symlink(&alias, &marker).unwrap();
        assert_eq!(embedded_payload_complete(&root), rejected(&marker));
        fs::remove_file(&marker).unwrap();
        fs::write(&marker, EMBEDDED_SERVER_STAMP).unwrap();
        let member = root.join(EMBEDDED_SERVER_FILES[0].path);
        fs::create_dir_all(member.parent().unwrap()).unwrap();
        symlink(&marker, &member).unwrap();
        assert_eq!(embedded_payload_complete(&root), rejected(&member));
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
