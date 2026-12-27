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
    let unpublished =
        embedded_payload_temp_dir(&parent).expect("unpublished payload directory should resolve");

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
        (true, 0o700, PayloadMode::Complete),
        (true, 0o641, PayloadMode::MissingExecute),
        (true, 0o650, PayloadMode::MissingExecute),
        (true, 0o644, PayloadMode::MissingExecute),
        (false, 0o644, PayloadMode::Complete),
    ] {
        #[cfg(unix)]
        let mode = {
            let member = tempfile::NamedTempFile::new().unwrap();
            member
                .as_file()
                .set_permissions(fs::Permissions::from_mode(mode))
                .unwrap();
            member.as_file().metadata().unwrap().permissions().mode()
        };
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
