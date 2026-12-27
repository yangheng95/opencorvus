#[cfg(unix)]
use super::EMBEDDED_SERVER_FILES;
use super::{
    embedded_payload_files_complete, ExtractedByteAccumulator, EMBEDDED_PAYLOAD_COMPLETE_FILE,
    EMBEDDED_SERVER_ARCHIVE_GZ, EMBEDDED_SERVER_STAMP,
};
use crate::contracts::{NativeLocale, StartupProgress};
use flate2::read::GzDecoder;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    fs,
    io::{Cursor, Write},
    path::Path,
};
use tar::Archive;

pub(super) fn unpack_embedded_payload(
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
